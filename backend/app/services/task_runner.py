"""单进程、有界并发的持久化任务调度器。"""

from __future__ import annotations

import logging
import shutil
import sqlite3
import weakref
from datetime import UTC, datetime
from time import monotonic
import threading
import os
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from contextlib import contextmanager

from fastapi import HTTPException

from app.paths import DATA_DIR, DATABASE_PATH
from app.schemas import TranscribeContextSettings
from app.services.asr_service import (
    PreparedTranscriptionMedia,
    RecognizedTranscription,
    AsrTranscriptionResult,
    finalize_transcription,
    prepare_transcription_media,
    recognize_transcription_media,
)
from app.services.processing_service import (
    has_complete_summary,
    has_full_transcript,
    parse_and_persist,
    persist_transcription,
    resolve_transcription_media,
    summarize_and_persist,
    task_identity,
)
from app.services.processing_resources import (
    AI_WORK_SLOTS,
    DOWNLOAD_SLOTS,
    RECOGNITION_SLOT,
)
from app.services.task_store import TaskStore
from app.services import task_media
from app.services.deepseek_client import AiResultUncertain
from app.services.processing_metrics import count, measure
from app.services.transcript_correction_service import CorrectionProgress
from app.services.library_service import backfill_library, get_library_detail_by_source_url, lookup_content_key
from app.services.xiaohongshu_service import is_xiaohongshu_url
from app.services.execution_lock import ExecutionLock
from app.services.rate_limit_service import check_and_increment_rate_limit

logger = logging.getLogger(__name__)


class TaskRunner:
    def __init__(
        self,
        store: TaskStore,
        *,
        worker_count: int = 4,
        poll_seconds: float = 15.0,
        task_root: Path | None = None,
    ):
        self.store = store
        self.worker_count = worker_count
        self.poll_seconds = poll_seconds
        self.task_root = task_root or (DATA_DIR / "tasks")
        self.parse_slots = threading.BoundedSemaphore(2)
        self.download_slots = DOWNLOAD_SLOTS
        self.recognition_slot = RECOGNITION_SLOT
        self.ai_slots = AI_WORK_SLOTS
        self._executor = ThreadPoolExecutor(max_workers=worker_count, thread_name_prefix="processing-task")
        self._futures: set[Future[None]] = set()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._migration: threading.Thread | None = None
        self.health = "starting"
        self._worker_failed = False
        self._release_guard = threading.Lock()
        self._content_locks: weakref.WeakValueDictionary[str, threading.Lock] = weakref.WeakValueDictionary()
        self._content_locks_guard = threading.Lock()
        self._execution_lock = ExecutionLock(
            DATA_DIR / "processing-runner.lock"
        )

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._execution_lock.acquire()
        try:
            self.store.recover_interrupted()
        except Exception:
            self._execution_lock.release()
            raise
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="task-scheduler", daemon=True)
        self._thread.start()
        if self.store.database_path == DATABASE_PATH:
            self._migration = threading.Thread(target=backfill_library, args=(self._stop,), daemon=True)
            self._migration.start()

    def stop(self) -> None:
        self._stop.set()
        self.store.wakeup.set()
        if self._migration:
            self._migration.join()
        if self._thread:
            self._thread.join()
        self._executor.shutdown(wait=False, cancel_futures=False)
        self._release_if_drained()

    def _release_if_drained(self) -> None:
        with self._release_guard:
            if self._stop.is_set() and not (self._thread and self._thread.is_alive()):
                if all(future.done() for future in self._futures):
                    self._execution_lock.release()

    def _loop(self) -> None:
        backoff = 0.05
        next_cleanup = 0.0
        while not self._stop.is_set():
            # 先清信号再查已提交的事实，检查与休眠之间的通知仍有效。
            self.store.wakeup.clear()
            try:
                self.store.promote_due_retries()
                self._futures = {future for future in self._futures if not future.done()}
                while len(self._futures) < self.worker_count and not self._stop.is_set():
                    task = self.store.claim_next()
                    if task is None:
                        break
                    future = self._executor.submit(self._execute, task)
                    self._futures.add(future)
                    future.add_done_callback(self._on_future_done)
                if not self._futures and monotonic() >= next_cleanup:
                    next_cleanup = monotonic() + 60
                    self._cleanup_media()
                delay = self.store.retry_delay()
                self.health = "worker_error" if self._worker_failed else "ok"
                backoff = 0.05
                self.store.wakeup.wait(
                    self.poll_seconds if delay is None else min(self.poll_seconds, max(0.005, delay))
                )
            except Exception as error:
                code = getattr(error, "sqlite_errorcode", 0) & 0xff
                busy = code in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}
                self.health = "database_busy" if busy else "scheduler_error"
                if not busy:
                    logger.error("scheduler failure: %s", type(error).__name__)
                self._stop.wait(backoff if busy else 5)
                backoff = min(1.0, backoff * 2)

    def _cleanup_media(self) -> None:
        try:
            task_media.sweep(self.store, self.task_root, preview=False)
        except (OSError, sqlite3.Error, ValueError) as error:
            logger.warning("media cleanup deferred: %s", type(error).__name__)

    @measure("worker")
    def _execute(self, task: dict) -> None:
        task_id = str(task["id"])
        token = str(task["execution_token"])
        try:
            if not self.store.update_running(task_id, token, stage="parse"):
                return
            # 排队可能跨进程，单独记录墙钟差，不能混入单调时钟区间。
            try:
                queued_at = datetime.fromisoformat(task["updated_at"])
                count("queue.elapsed_ms", max(0, int((datetime.now(UTC) - queued_at).total_seconds() * 1000)))
                count("queue.claims")
            except (KeyError, TypeError, ValueError):
                count("queue.unknown")
            settings = task.get("settings") or {}
            url = str(task["source_url"])
            cached_key = lookup_content_key(url)
            if cached_key and not is_xiaohongshu_url(url):
                with self._content_lock(cached_key):
                    detail = get_library_detail_by_source_url(url)
                    if detail is not None and task_identity(detail)["content_key"] == cached_key:
                        count("cache.complete" if has_complete_summary(detail) else "cache.incomplete")
                        if self.store.update_running(task_id, token, **task_identity(detail)):
                            self._execute_analysis(task, task_id, token, detail)
                        return
            count("cache.refresh" if cached_key else "cache.miss")
            if not cached_key and not self._consume_rate_limit(task_id, token, settings, "parse"):
                return
            with measure("parse_with_wait"), self.parse_slots, measure("parse"):
                detail = parse_and_persist(url)
            identity = task_identity(detail)
            if not self.store.update_running(task_id, token, **identity):
                return
            with self._content_lock(identity["content_key"]):
                canonical = get_library_detail_by_source_url(detail.source_url)
                if canonical is None or task_identity(canonical)["content_key"] != identity["content_key"]:
                    raise RuntimeError("解析结果未能匹配当前档案")
                self._execute_analysis(task, task_id, token, canonical)
        except AiResultUncertain:
            self.store.fail(task_id, token, "AI_RESULT_UNCERTAIN", "请求中断，无法确认是否已计费。请确认后再手动重试。")
        except HTTPException as error:
            detail = error.detail if isinstance(error.detail, dict) else {}
            self.store.fail(
                task_id,
                token,
                str(detail.get("error_code") or "PROCESSING_FAILED"),
                str(detail.get("message") or error.detail or "处理失败。"),
            )
        except Exception as error:
            logger.error("processing task failed: %s", type(error).__name__)
            self.store.fail(task_id, token, "PROCESSING_FAILED", _safe_error_message(error))

    def _on_future_done(self, future: Future[None]) -> None:
        if future.cancelled() or future.exception() is not None:
            self._worker_failed = True
            self.health = "worker_error"
            logger.error("worker exited without a confirmed terminal state")
        self.store.wakeup.set()
        self._release_if_drained()

    def _execute_analysis(self, task: dict, task_id: str, token: str, detail) -> None:

        settings = task.get("settings") or {}
        checkpoint = dict(task.get("checkpoint") or {})

        def save_correction(inflight: bool) -> None:
            if inflight:
                checkpoint["ai_inflight"] = "correct"
            else:
                checkpoint.pop("ai_inflight", None)
            if not self.store.update_running(task_id, token, stage="correct", checkpoint_json=checkpoint):
                raise RuntimeError("任务已失去执行权")

        if not has_full_transcript(detail):
            if not self._consume_rate_limit(task_id, token, settings, "transcribe"):
                return
            context_payload = settings.get("context_settings")
            context_settings = TranscribeContextSettings.model_validate(context_payload) if context_payload else None
            task_dir = task_media.safe_directory(self.task_root, task_id)
            recognition_payload = checkpoint.get("recognition")
            if recognition_payload:
                recognized = _deserialize_recognized(recognition_payload)
                prepared = PreparedTranscriptionMedia(
                    path=task_dir / "recovered-media",
                    audio_download_seconds=float(checkpoint.get("audio_download_seconds", 0)),
                )
            else:
                self.store.update_running(task_id, token, stage="download")
                task_dir = task_media.safe_directory(task_dir, token)
                task_dir.mkdir(parents=True, exist_ok=False)
                free_bytes = shutil.disk_usage(task_dir.parent).free
                if free_bytes < 512 * 1024 * 1024:
                    raise RuntimeError("磁盘可用空间不足 512 MB，无法准备转写媒体。")
                with measure("resolve_media"):
                    transcription_url, headers, factory = resolve_transcription_media(detail.source_url)
                with measure("download_with_wait"), self.download_slots:
                    prepared = prepare_transcription_media(
                        transcription_url,
                        task_dir,
                        http_headers=headers,
                        audio_downloader_factory=factory,
                    )
                checkpoint["audio_download_seconds"] = prepared.audio_download_seconds
                if not self.store.update_running(task_id, token, stage="waiting_recognition", checkpoint_json=checkpoint):
                    return
                with measure("recognize_with_wait"), self.recognition_slot:
                    if not self.store.update_running(task_id, token, stage="recognize"):
                        return
                    recognized = recognize_transcription_media(prepared)
                checkpoint["recognition"] = _serialize_recognized(recognized)
                if not self.store.update_running(task_id, token, stage="correct", checkpoint_json=checkpoint):
                    return
                try:
                    task_media.register_files(self.store, task_id, token, task_dir, prepared.path)
                except (sqlite3.Error, OSError) as error:
                    logger.warning("media registration skipped: %s", type(error).__name__)
            with measure("finalize_with_wait"), self.ai_slots:
                response = finalize_transcription(
                    recognized,
                    prepared,
                    source_url=detail.source_url,
                    video_id=detail.video.video_id,
                    media_title=detail.video.title,
                    media_author=detail.video.author,
                    media_platform=detail.video.platform,
                    media_type=detail.video.media_type,
                    context_settings=context_settings,
                    shownotes_plain_text=detail.shownotes_plain_text,
                    progress=CorrectionProgress(checkpoint.setdefault("processing", {}), save_correction),
                )
            meta = response.transcript.asr_meta
            if meta and meta.correction_status in {"partial", "failed"}:
                uncertain = meta.correction_reason == "uncertain"
                reason = "请求结果未知，可能已计费。" if uncertain else "校对暂停。"
                self.store.fail(
                    task_id, token, "AI_RESULT_UNCERTAIN" if uncertain else "CORRECTION_PAUSED",
                    f"{reason}已确认 {meta.correction_covered or 0}/{len(response.transcript.segments)} 段，"
                    "原稿和成功段已保留。确认后手动重试可继续。",
                )
                return
            with measure("save_transcript"):
                detail = persist_transcription(detail, response)
            checkpoint.pop("ai_inflight", None)
            self.store.update_running(task_id, token, stage="summarize", checkpoint_json=checkpoint)

        warning = ("AI 总结不可用，已保存本地降级结果。"
                   if detail.library_summary_status == "local_fallback" else None)
        if not has_complete_summary(detail):
            if not self._consume_rate_limit(task_id, token, settings, "summarize"):
                return
            checkpoint["ai_inflight"] = "summarize"
            if not self.store.update_running(task_id, token, stage="summarize", checkpoint_json=checkpoint):
                return
            length = len(detail.transcript.plain_text)
            count("summary.short" if length <= 2000 else "summary.medium" if length <= 20000 else "summary.long")
            with measure("summary_with_wait"), self.ai_slots, measure("summary_work"):
                detail, summary_response = summarize_and_persist(detail)
            if not summary_response.is_ai_generated:
                warning = "AI 总结不可用，已保存本地降级结果。"
        if self.store.finish(task_id, token, warning=warning):
            count("worker.degraded" if warning else "worker.succeeded")
            if checkpoint.get("recognition"):
                self._cleanup_media()

    @contextmanager
    def _content_lock(self, content_key: str):
        with self._content_locks_guard:
            lock = self._content_locks.setdefault(content_key, threading.Lock())
        with measure("content_lock_wait"):
            lock.acquire()
        try:
            yield
        finally:
            lock.release()

    def _consume_rate_limit(self, task_id: str, token: str, settings: dict, action: str) -> bool:
        limit = int(os.getenv(f"{action.upper()}_RATE_LIMIT_PER_HOUR", "50"))
        result = check_and_increment_rate_limit(
            client_key=str(settings.get("client_key") or "local"),
            action=action,
            limit=max(1, limit),
        )
        if result.allowed:
            return True
        self.store.defer_until(
            task_id,
            token,
            result.item.reset_at,
            f"{action} 本地额度已用完，将在 {result.item.reset_at} 后继续。",
        )
        return False


_store: TaskStore | None = None
_runner: TaskRunner | None = None


def get_task_store() -> TaskStore:
    global _store
    if _store is None:
        _store = TaskStore()
    return _store


def start_task_runner() -> None:
    global _runner
    if _runner is None:
        _runner = TaskRunner(get_task_store())
    _runner.start()


def scheduler_health() -> str:
    if _runner is None or not (_runner._thread and _runner._thread.is_alive()):
        return "stopped"
    return _runner.health


def stop_task_runner() -> None:
    global _runner
    if _runner is not None:
        _runner.stop()
        _runner = None


def _serialize_recognized(recognized: RecognizedTranscription) -> dict:
    result = recognized.result
    return {
        "transcription_seconds": recognized.transcription_seconds,
        "result": {
            "transcript": result.transcript.model_dump(mode="json"),
            "model": result.model,
            "device": result.device,
            "compute_type": result.compute_type,
            "language": result.language,
            "engine": result.engine,
            "provider": result.provider,
            "chunk_count": result.chunk_count,
            "timestamp_source": result.timestamp_source,
            "raw_transcript": result.raw_transcript.model_dump(mode="json") if result.raw_transcript else None,
        },
    }


def _deserialize_recognized(payload: dict) -> RecognizedTranscription:
    from app.schemas import TranscriptPayload

    result = payload["result"]
    return RecognizedTranscription(
        result=AsrTranscriptionResult(
            transcript=TranscriptPayload.model_validate(result["transcript"]),
            model=result["model"],
            device=result["device"],
            compute_type=result["compute_type"],
            language=result.get("language"),
            engine=result.get("engine", "sensevoice-small"),
            provider=result.get("provider"),
            chunk_count=result.get("chunk_count"),
            timestamp_source=result.get("timestamp_source"),
            raw_transcript=(TranscriptPayload.model_validate(result["raw_transcript"]) if result.get("raw_transcript") else None),
        ),
        transcription_seconds=float(payload["transcription_seconds"]),
    )


def _safe_error_message(error: Exception) -> str:
    message = str(error).strip()
    safe_prefixes = ("磁盘可用空间不足", "解析结果未能", "转写稿未能", "总结未能")
    if message.startswith(safe_prefixes):
        return message
    return "这条内容处理失败，请展开错误后重试；其他任务会继续执行。"
