from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any, Literal
from urllib.parse import parse_qs, urlparse
import hashlib
import threading
from collections import OrderedDict
import json
import logging
import os
import re
import sqlite3

from app.database import connect_database
from app.paths import DATABASE_PATH
from app.schemas import (
    LibraryItem,
    LibrarySearchRequest,
    LibrarySearchResponse,
    LibraryStatsResponse,
    NoteDraft,
    ParseResponse,
    ShownotesContext,
    SummarizeResponse,
    SummaryHighlight,
    TranscriptPayload,
    TranscriptSegment,
)
from app.services import text_normalization_service
from app.services.library_search import search_item
from app.services.processing_metrics import measure
from app.services.text_normalization_service import simplify_text_payload
from app.services.transcript_identity_service import build_transcript_fingerprint


logger = logging.getLogger(__name__)

DEFAULT_LIBRARY_LIMIT = 8
MAX_LIBRARY_LIMIT = 50
BILIBILI_BVID_PATTERN = re.compile(r"(BV[a-zA-Z0-9]+)")
LibraryFilter = Literal["all", "ready", "summarized", "noTranscript"]


class ActiveRecordError(ValueError):
    pass


class AmbiguousRecordError(ValueError):
    pass


class TranscriptChangedError(ValueError):
    pass


def record_key(source_url: str) -> str:
    """按真实存储地址定位单条档案，不把媒体链接放进访问日志。"""
    return hashlib.sha256(source_url.encode()).hexdigest()


def content_key(platform: str, video_id: str, source_url: str) -> str:
    if platform.lower() in {"bilibili", "b站"}:
        part = parse_qs(urlparse(source_url).query).get("p", ["1"])[0]
        return f"bilibili:{video_id}:p={part}"
    return f"{platform}:{video_id}"


def upsert_library_item(parse_response: ParseResponse) -> str:
    """
    保存完整解析结果。

    NOTE: V0.2 先用单表 JSON 快速形成内容库闭环，后续搜索和 QA 再拆分字幕表。
    """
    payload = simplify_text_payload(parse_response.model_dump(mode="json"))
    timestamp = _get_now_iso()
    with _connect(immediate=True) as connection:
        existing = _find_library_row_for_source_url(connection, parse_response.source_url)
        if existing is None:
            identity_rows = connection.execute(
                """SELECT * FROM library_items WHERE video_id=?
                   ORDER BY has_transcript DESC,
                     CASE summary_status WHEN 'ai_generated' THEN 2 WHEN 'local_fallback' THEN 1 ELSE 0 END DESC,
                     updated_at DESC""",
                (parse_response.video.video_id,),
            ).fetchall()
            existing = next(
                (
                    row
                    for row in identity_rows
                    if content_key(row["platform"], row["video_id"], row["source_url"])
                    == content_key(parse_response.video.platform, parse_response.video.video_id, parse_response.source_url)
                ),
                None,
            )
        storage_source_url = (
            str(existing["source_url"]) if existing is not None else parse_response.source_url
        )
        if existing is not None and (
            existing["video_id"] != parse_response.video.video_id
            or content_key(existing["platform"], existing["video_id"], storage_source_url)
            != content_key(parse_response.video.platform, parse_response.video.video_id, parse_response.source_url)
        ):
            raise ValueError("链接对应的媒体已变化，保留原档案")
        payload["source_url"] = storage_source_url
        summary_status = "none"
        summary_model = None
        if existing is not None:
            existing_payload = json.loads(str(existing["payload_json"]))
            # 平台刷新只更新解析元数据，用户生成内容继续以库内最新值为准。
            for key in (
                "transcript",
                "transcript_variants",
                "active_transcript_variant",
                "shownotes_plain_text",
                "shownotes_context",
                "summary",
                "mindmap_markdown",
                "mindmap_meta",
                "note_draft",
                "summary_fallback_reason",
            ):
                if key in ("transcript", "transcript_variants", "active_transcript_variant") and not existing["has_transcript"]:
                    continue
                if key in existing_payload:
                    payload[key] = existing_payload[key]
            existing_video = existing_payload.get("video")
            if isinstance(existing_video, dict) and existing_video.get("has_transcript"):
                payload["video"]["has_transcript"] = True
                payload["video"]["text_source_type"] = existing_video.get("text_source_type")
            summary_status = str(existing["summary_status"])
            summary_model = existing["summary_model"]
        connection.execute(
            """
            INSERT INTO library_items (
                source_url,
                video_id,
                title,
                author,
                platform,
                thumbnail,
                duration,
                has_transcript,
                summary_status,
                summary_model,
                payload_json,
                created_at,
                updated_at,
                read_media, read_source, projection_revision
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            ON CONFLICT(source_url) DO UPDATE SET
                video_id = excluded.video_id,
                title = excluded.title,
                author = excluded.author,
                platform = excluded.platform,
                thumbnail = excluded.thumbnail,
                duration = excluded.duration,
                has_transcript = MAX(library_items.has_transcript, excluded.has_transcript),
                summary_status = excluded.summary_status,
                summary_model = excluded.summary_model,
                payload_json = excluded.payload_json,
                read_media = excluded.read_media,
                read_source = excluded.read_source,
                projection_revision = COALESCE(library_items.projection_revision, 0) + 1,
                updated_at = excluded.updated_at
            """,
            (
                storage_source_url,
                parse_response.video.video_id,
                parse_response.video.title,
                parse_response.video.author,
                parse_response.video.platform,
                parse_response.video.thumbnail,
                parse_response.video.duration,
                int(parse_response.video.has_transcript),
                summary_status,
                summary_model,
                json.dumps(payload, ensure_ascii=False),
                timestamp,
                timestamp,
                *_projection(payload),
            ),
        )


    return storage_source_url


@measure("save_summary")
def update_summary_for_source_url(
    source_url: str | None,
    summarize_response: SummarizeResponse,
) -> bool:
    """
    将总结结果写回对应解析记录；没有历史记录时保持静默。
    """
    if not source_url:
        return False

    with _connect(immediate=True) as connection:
        row = _find_library_row_for_source_url(connection, source_url)
        if row is None:
            logger.info("library item not found for summary update")
            return False

        if (
            row["summary_status"] == "ai_generated"
            and not summarize_response.is_ai_generated
        ):
            logger.info("skip local fallback summary overwrite for ai-generated item")
            return True

        payload = json.loads(str(row["payload_json"]))
        expected = summarize_response.summary.transcript_fingerprint
        if expected:
            current = TranscriptPayload.model_validate(payload["transcript"])
            if build_transcript_fingerprint(current.plain_text, current.segments) != expected:
                # 兼容读取时才转换为简体的历史记录。
                current = TranscriptPayload.model_validate(simplify_text_payload(payload["transcript"]))
                if build_transcript_fingerprint(current.plain_text, current.segments) != expected:
                    raise TranscriptChangedError("总结期间正文已改变，已保留最新档案")
        payload["summary"] = summarize_response.summary.model_dump(mode="json")
        payload["mindmap_markdown"] = summarize_response.mindmap_markdown
        payload["mindmap_meta"] = (
            summarize_response.mindmap_meta.model_dump(mode="json")
            if summarize_response.mindmap_meta
            else None
        )
        # NOTE: 保留降级原因，便于事后排查偶发失败，不写入前端展示字段。
        payload["summary_fallback_reason"] = summarize_response.fallback_reason
        summary_status = (
            "ai_generated" if summarize_response.is_ai_generated else "local_fallback"
        )
        connection.execute(
            """
            UPDATE library_items
            SET summary_status = ?,
                summary_model = ?,
                payload_json = ?,
                projection_revision = projection_revision + 1,
                updated_at = ?
            WHERE source_url = ?
            """,
            (
                summary_status,
                summarize_response.model,
                json.dumps(payload, ensure_ascii=False),
                _get_now_iso(),
                str(row["source_url"]),
            ),
        )
        return True


def update_transcript_for_source_url(
    source_url: str | None,
    transcript: TranscriptPayload,
    transcript_variant_key: str | None = None,
    shownotes_context: ShownotesContext | None = None,
) -> bool:
    """
    将本地 ASR 生成的内容文本写回对应解析记录；没有历史记录时保持静默。

    NOTE: 内容文本来源变成 AI 转写稿后，旧总结和导图不再可信，必须失效后重新生成。
    """
    if not source_url:
        return False

    # 长稿转换在事务外完成，避免持有读锁时与后台调度的写事务相互等待。
    serialized_transcript = simplify_text_payload(transcript.model_dump(mode="json"))
    serialized_shownotes_context = (
        simplify_text_payload(shownotes_context.model_dump(mode="json"))
        if shownotes_context is not None
        else None
    )
    with _connect(immediate=True) as connection:
        row = _find_library_row_for_source_url(connection, source_url)
        if row is None:
            logger.info("library item not found for transcript update")
            return False

        payload = json.loads(str(row["payload_json"]))
        video = payload.get("video")
        if not isinstance(video, dict):
            logger.info("library payload missing video for transcript update")
            return False

        had_shownotes_source = video.get("text_source_type") == "shownotes"
        video["has_transcript"] = True
        video["text_source_type"] = "asr_transcript"
        if not video.get("media_type"):
            video["media_type"] = "video"

        payload["video"] = video
        if not payload.get("shownotes_plain_text") and had_shownotes_source:
            legacy_shownotes = payload.get("transcript")
            if isinstance(legacy_shownotes, dict):
                legacy_text = legacy_shownotes.get("plain_text")
                if isinstance(legacy_text, str) and legacy_text.strip():
                    payload["shownotes_plain_text"] = legacy_text.strip()
        if shownotes_context is not None:
            payload["shownotes_context"] = serialized_shownotes_context
        existing_transcript = payload.get("transcript")
        transcript_variants = payload.get("transcript_variants")
        if not isinstance(transcript_variants, dict):
            transcript_variants = {}

        # 旧历史只有一个 transcript；首次重转写时先把它迁移到对应引擎键下。
        if not transcript_variants and isinstance(existing_transcript, dict):
            try:
                legacy_transcript = TranscriptPayload.model_validate(existing_transcript)
            except ValueError:
                legacy_transcript = None
            if legacy_transcript and legacy_transcript.asr_meta:
                legacy_key = _get_transcript_variant_key(legacy_transcript)
                transcript_variants[legacy_key] = legacy_transcript.model_dump(mode="json")

        active_variant_key = (
            transcript_variant_key.strip()
            if isinstance(transcript_variant_key, str) and transcript_variant_key.strip()
            else _get_transcript_variant_key(transcript)
        )
        transcript_variants[active_variant_key] = serialized_transcript
        payload["transcript"] = serialized_transcript
        payload["transcript_variants"] = transcript_variants
        payload["active_transcript_variant"] = active_variant_key
        payload["summary"] = _build_transcript_update_summary_placeholder(video)
        payload["mindmap_markdown"] = _build_transcript_update_mindmap_placeholder(
            video
        )
        payload["mindmap_meta"] = None
        connection.execute(
            """
            UPDATE library_items
            SET has_transcript = ?,
                summary_status = ?,
                summary_model = ?,
                payload_json = ?,
                read_media = ?, read_source = ?,
                projection_revision = COALESCE(projection_revision, 0) + 1,
                updated_at = ?
            WHERE source_url = ?
            """,
            (
                1,
                "none",
                None,
                json.dumps(payload, ensure_ascii=False),
                *_projection(payload),
                _get_now_iso(),
                str(row["source_url"]),
            ),
        )
        return True


def _get_transcript_variant_key(transcript: TranscriptPayload) -> str:
    engine = (
        transcript.asr_meta.engine.strip().lower()
        if transcript.asr_meta and transcript.asr_meta.engine
        else ""
    )
    if engine in {"sensevoice", "sensevoice-small", "sensevoice_small"}:
        return "sensevoice_small"
    return engine or "sensevoice_small"


def update_note_draft_for_source_url(
    source_url: str | None,
    note_draft: NoteDraft,
) -> NoteDraft | None:
    """
    将“我的整理”写回兼容字段 payload_json.note_draft；没有历史记录时返回 None。
    """
    if not source_url:
        return None

    serialized_note_draft = simplify_text_payload(note_draft.model_dump(mode="json"))
    persisted_note_draft = NoteDraft.model_validate(serialized_note_draft)
    with _connect(immediate=True) as connection:
        row = _find_library_row_for_source_url(connection, source_url)
        if row is None:
            logger.info("library item not found for note draft update")
            return None

        payload = json.loads(str(row["payload_json"]))
        payload["note_draft"] = serialized_note_draft
        connection.execute(
            """
            UPDATE library_items
            SET payload_json = ?,
                projection_revision = projection_revision + 1,
                updated_at = ?
            WHERE source_url = ?
            """,
            (
                json.dumps(payload, ensure_ascii=False),
                _get_now_iso(),
                str(row["source_url"]),
            ),
        )

    return persisted_note_draft


def _build_transcript_update_summary_placeholder(
    video: dict[str, Any],
) -> dict[str, Any]:
    title = _optional_text(video.get("title")) or "当前媒体内容"
    return {
        "tldr": "AI 转写稿已生成，可基于新的内容文本重新生成结构化总结。",
        "key_points": [
            f"《{title}》已写入新的 AI 转写稿。",
            "旧总结可能基于平台字幕或 shownotes，当前已重置为待重新生成状态。",
            "请重新生成总结后再查看摘录和导图。",
        ],
        "timeline": [],
        "structured_analysis_markdown": (
            f"## {title}\n"
            "### 当前状态\n"
            "AI 转写稿已生成，旧总结和导图已失效。\n"
            "### 下一步\n"
            "基于新的 AI 转写稿重新生成结构化总结。"
        ),
        "takeaways": [
            "重新生成总结可以避免 shownotes、平台字幕和 AI 转写稿之间的来源混淆。",
            "专有名词、人名和断句仍建议结合原媒体复核。",
        ],
    }


def _build_transcript_update_mindmap_placeholder(video: dict[str, Any]) -> str:
    title = _optional_text(video.get("title")) or "当前媒体内容"
    return (
        f"# {title}\n"
        "## 当前状态\n"
        "### AI 转写稿已生成\n"
        "### 旧导图已重置\n"
        "## 下一步\n"
        "### 基于 AI 转写稿重新生成总结和导图"
    )


def list_recent_library_items(
    limit: int = DEFAULT_LIBRARY_LIMIT,
    library_filter: LibraryFilter = "all",
) -> list[LibraryItem]:
    """
    返回最近更新的本地解析记录。
    """
    normalized_limit = max(1, min(limit, MAX_LIBRARY_LIMIT))
    with _connect() as connection:
        fast = _projection_ready(connection)
        source = "read_source" if fast else _LEGACY_SOURCE
        fields = "read_media, read_source" if fast else "payload_json"
        ready = f"has_transcript = 1 AND ({source}) != 'shownotes'"
        summarized = "summary_status IN ('ai_generated','local_fallback')"
        condition = {
            "all": "1",
            "ready": f"{ready} AND NOT ({summarized})",
            "summarized": f"{ready} AND {summarized}",
            "noTranscript": f"has_transcript = 0 OR ({source}) = 'shownotes'",
        }[library_filter]
        # 投影列位于大 JSON 之后。覆盖索引避免逐行越过 SQLite 溢出页。
        table = "library_items INDEXED BY idx_library_recent" if fast else "library_items"
        if fast:
            condition = f"projection_revision IS NOT NULL AND ({condition})"
        rows = connection.execute(
            f"""SELECT video_id, source_url, title, author, platform, thumbnail, duration,
                       has_transcript, summary_status, summary_model, {fields}, updated_at
                FROM {table} WHERE {condition}
                ORDER BY updated_at DESC, rowid DESC LIMIT ?""",
            (normalized_limit,),
        ).fetchall()

    return [_row_to_library_item(row) for row in rows]


def search_library(request: LibrarySearchRequest) -> LibrarySearchResponse:
    """Page by matching archive rather than raw row or number of text hits."""
    query = text_normalization_service.to_simplified_chinese(request.query)
    pattern = re.compile(re.escape(query), re.IGNORECASE)
    items = []
    skip = request.offset
    with _connect() as connection:
        # Iterate in recent order. Do not materialize an entire library of long
        # transcripts in memory or hold an SQLite cursor across UI requests.
        rows = connection.execute(
            """SELECT video_id, source_url, title, author, platform, thumbnail, duration,
                      has_transcript, summary_status, summary_model, updated_at, payload_json
               FROM library_items ORDER BY updated_at DESC, rowid DESC"""
        )
        for row in rows:
            try:
                # Search the same normalized legacy text that opens in the
                # workbench, without changing the raw record on disk.
                payload = _read_payload(str(row["payload_json"]))
            except (ValueError, TypeError):
                continue
            if not isinstance(payload, dict):
                continue
            item = _row_to_library_item(row, payload)
            video = payload.get("video")
            if isinstance(video, dict):
                item = item.model_copy(update={
                    field: video[field] for field in ("title", "author") if isinstance(video.get(field), str)
                })
            result = search_item(item, payload, pattern, request.scope)
            if not result:
                continue
            if skip:
                skip -= 1
                continue
            if len(items) == request.limit:
                return LibrarySearchResponse(items=items, has_more=True)
            items.append(result)
    return LibrarySearchResponse(items=items, has_more=False)


def get_library_stats() -> LibraryStatsResponse:
    with _connect() as connection:
        source = "read_source" if _projection_ready(connection) else _LEGACY_SOURCE
        row = connection.execute(
            f"""SELECT COUNT(*) AS total_items,
                       SUM(has_transcript = 1) AS with_transcript_count,
                       SUM(has_transcript = 0) AS no_transcript_count,
                       SUM(ready AND summarized) AS summarized_count,
                       SUM(summary_status = 'ai_generated') AS ai_summary_count,
                       SUM(summary_status = 'local_fallback') AS fallback_summary_count,
                       SUM(ready AND NOT summarized) AS ready_count,
                       SUM(has_transcript = 0 OR read_source = 'shownotes') AS needs_transcript_count
                FROM (
                    SELECT has_transcript, summary_status, {source} AS read_source,
                           has_transcript = 1 AND ({source}) != 'shownotes' AS ready,
                           summary_status IN ('ai_generated','local_fallback') AS summarized
                    FROM library_items
                )""",
        ).fetchone()

    return LibraryStatsResponse(
        total_items=_row_int(row, "total_items"),
        with_transcript_count=_row_int(row, "with_transcript_count"),
        no_transcript_count=_row_int(row, "no_transcript_count"),
        summarized_count=_row_int(row, "summarized_count"),
        ai_summary_count=_row_int(row, "ai_summary_count"),
        fallback_summary_count=_row_int(row, "fallback_summary_count"),
        ready_count=_row_int(row, "ready_count"),
        needs_transcript_count=_row_int(row, "needs_transcript_count"),
    )


def get_library_detail(video_id: str, record_key: str | None = None) -> ParseResponse | None:
    with _connect() as connection:
        row = connection.execute(
            """
            SELECT source_url, payload_json, summary_status, summary_model
            FROM library_items
            WHERE video_id = ? AND (? IS NULL OR record_key(source_url) = ?)
            ORDER BY has_transcript DESC,
              CASE summary_status WHEN 'ai_generated' THEN 2 WHEN 'local_fallback' THEN 1 ELSE 0 END DESC,
              updated_at DESC, rowid DESC
            LIMIT 1
            """,
            (video_id, record_key, record_key),
        ).fetchone()
    return _row_to_parse_response(row) if row is not None else None


def lookup_content_key(source_url: str) -> str | None:
    with _connect() as connection:
        row = _find_library_row_for_source_url(connection, source_url, identity_only=True)
        if row is not None:
            return content_key(row["platform"], row["video_id"], row["source_url"])
    return None


def get_library_detail_by_source_url(source_url: str) -> ParseResponse | None:
    """
    根据 URL 读取完整工作台数据，用于避免重复解析同一公开视频。
    """
    with _connect() as connection:
        row = _find_library_row_for_source_url(connection, source_url)

    if row is None:
        return None

    return _row_to_parse_response(row)


def _find_library_row_for_source_url(
    connection: sqlite3.Connection,
    source_url: str,
    *,
    identity_only: bool = False,
) -> sqlite3.Row | None:
    fields = "source_url, platform, video_id" if identity_only else "*"
    row = connection.execute(
        f"SELECT {fields} FROM library_items WHERE source_url=?", (source_url,)
    ).fetchone()
    if row is not None:
        return row

    parsed = urlparse(source_url)
    if not ("." + (parsed.hostname or "")).endswith(".bilibili.com"):
        return None
    match = BILIBILI_BVID_PATTERN.search(parsed.path)
    if not match:
        return None
    video_id = match.group(1)
    expected = content_key("bilibili", video_id, source_url)
    for candidate in connection.execute(
        f"SELECT {fields} FROM library_items WHERE video_id=? ORDER BY updated_at DESC, rowid DESC",
        (video_id,),
    ):
        if content_key(candidate["platform"], video_id, candidate["source_url"]) == expected:
            return candidate
    return None


def resolve_legacy_record_key(connection: sqlite3.Connection, source_url: str, video_id: str) -> str:
    """旧任务没有档案键。无法证明别名匹配时返回原地址的键，让已删除记录返回 404。"""
    if connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_items'"
    ).fetchone():
        row = _find_library_row_for_source_url(connection, source_url, identity_only=True)
        if row is not None and row["video_id"] == video_id:
            return record_key(row["source_url"])
        parsed = urlparse(source_url)
        if not ("." + (parsed.hostname or "")).endswith(".bilibili.com"):
            matches = connection.execute(
                "SELECT source_url FROM library_items WHERE video_id=? LIMIT 2", (video_id,)
            ).fetchall()
            if len(matches) == 1 and not ("." + (urlparse(matches[0][0]).hostname or "")).endswith(".bilibili.com"):
                return record_key(matches[0][0])
    return record_key(source_url)


def _guard_active_tasks(connection: sqlite3.Connection, source_url: str | None = None) -> None:
    """与删除共享写事务。待解析的任务也可能通过默认分 P 指向该档案。"""
    if not connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='processing_tasks'"
    ).fetchone():
        return
    fields = {row[1] for row in connection.execute("PRAGMA table_info(processing_tasks)")}
    key = "record_key" if "record_key" in fields else "NULL AS record_key"
    for task in connection.execute(
        f"SELECT source_url, {key} FROM processing_tasks WHERE status IN ('queued','running','waiting_retry')"
    ):
        if source_url is None:
            raise ActiveRecordError("仍有任务在处理，完成或取消后才能清空档案。")
        if task["record_key"]:
            matches = task["record_key"] == record_key(source_url)
        else:
            row = _find_library_row_for_source_url(connection, task["source_url"], identity_only=True)
            matches = row is not None and row["source_url"] == source_url
        if matches:
            raise ActiveRecordError("这条档案仍在处理，完成或取消后才能删除。")


def delete_library_item(video_id: str, record_key: str | None = None) -> bool:
    with _connect(immediate=True) as connection:
        rows = connection.execute(
            """SELECT source_url FROM library_items WHERE video_id=?
               AND (? IS NULL OR record_key(source_url)=?) LIMIT 2""",
            (video_id, record_key, record_key),
        ).fetchall()
        if len(rows) > 1:
            raise AmbiguousRecordError("此视频有多份档案，请选择具体记录。")
        if not rows:
            return False
        _guard_active_tasks(connection, rows[0][0])
        connection.execute("DELETE FROM library_items WHERE source_url=?", (rows[0][0],))
        return True


def clear_library_items() -> int:
    """
    清空本地内容库历史记录。
    """
    with _connect(immediate=True) as connection:
        _guard_active_tasks(connection)
        cursor = connection.execute("DELETE FROM library_items")
        deleted_count = cursor.rowcount

    return max(0, deleted_count)


@contextmanager
def _connect(*, immediate: bool = False) -> Iterator[sqlite3.Connection]:
    # 初始化竞争时先释放读事务，再获取写锁；热读不试图升级锁。
    mode = "immediate" if immediate else "deferred"
    with connect_database(DATABASE_PATH, transaction=mode) as connection:
        connection.create_function("record_key", 1, record_key, deterministic=True)
        if not connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='library_projection_v2'"
        ).fetchone():
            if not immediate:
                connection.rollback()
                connection.execute("BEGIN IMMEDIATE")
            _ensure_schema(connection)
        yield connection


_LEGACY_SOURCE = """COALESCE(CASE WHEN json_valid(payload_json)
    THEN json_extract(payload_json, '$.video.text_source_type') END, '')"""


def _projection(payload: Any) -> tuple[str, str]:
    video = payload.get("video") if isinstance(payload, dict) else None
    if not isinstance(video, dict):
        return "", ""
    # 筛选沿用未去空格的精确比较，展示沿用 _optional_text。
    return tuple(value if isinstance(value, str) else "" for value in (
        video.get("media_type"), video.get("text_source_type")
    ))


def _projection_ready(connection: sqlite3.Connection) -> bool:
    return os.getenv("LIBRARY_PROJECTION", "1") != "0" and connection.execute(
        "SELECT 1 FROM library_items WHERE projection_revision IS NULL LIMIT 1"
    ).fetchone() is None


def backfill_library_batch(limit: int = 1) -> int:
    """在读事务外解析。只接受仍与读取时相同的旧行，失败或中断可重入。"""
    with _connect() as connection:
        rows = connection.execute(
            """SELECT source_url, payload_json FROM library_items
               WHERE projection_revision IS NULL LIMIT ?""", (max(1, min(8, limit)),)
        ).fetchall()
    if not rows:
        return 0
    updates = []
    for url, raw in rows:
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            data = None
        updates.append((*_projection(data), url, raw))
    with _connect(immediate=True) as connection:
        connection.executemany(
            """UPDATE library_items SET read_media=?, read_source=?, projection_revision=1
               WHERE source_url=? AND projection_revision IS NULL AND payload_json=?""", updates
        )
    return len(rows)


def backfill_library(stop: threading.Event) -> None:
    if os.getenv("LIBRARY_PROJECTION", "1") == "0":
        return
    try:
        while not stop.is_set() and backfill_library_batch():
            stop.wait(0.01)
    except (sqlite3.Error, OSError) as error:
        logger.warning("library metadata migration deferred: %s", type(error).__name__)


def _ensure_schema(connection: sqlite3.Connection) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS library_items (
            source_url TEXT PRIMARY KEY,
            video_id TEXT NOT NULL,
            title TEXT NOT NULL,
            author TEXT NOT NULL,
            platform TEXT NOT NULL,
            thumbnail TEXT NOT NULL,
            duration INTEGER NOT NULL,
            has_transcript INTEGER NOT NULL,
            summary_status TEXT NOT NULL,
            summary_model TEXT,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    _ensure_optional_column(
        connection,
        table_name="library_items",
        column_name="summary_model",
        column_definition="summary_model TEXT",
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_library_items_video_id ON library_items(video_id)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_library_items_updated_at ON library_items(updated_at)"
    )


    for column, kind in (("read_media", "TEXT"), ("read_source", "TEXT"), ("projection_revision", "INTEGER")):
        _ensure_optional_column(connection, "library_items", column, f"{column} {kind}")
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_library_stats ON library_items(has_transcript, summary_status, read_source)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_library_pending ON library_items(projection_revision) WHERE projection_revision IS NULL"
    )
    connection.execute(
        """CREATE INDEX IF NOT EXISTS idx_library_recent ON library_items(
               updated_at, video_id, source_url, title, author, platform, thumbnail, duration,
               has_transcript, summary_status, summary_model, read_media, read_source
           ) WHERE projection_revision IS NOT NULL"""
    )
    # 旧程序只写 JSON，不递增修订号。让读路径立即回退，等下一次启动补齐。
    connection.execute(
        """CREATE TRIGGER IF NOT EXISTS library_projection_v2 AFTER UPDATE OF payload_json ON library_items
           WHEN NEW.projection_revision = OLD.projection_revision
           BEGIN
             UPDATE library_items SET projection_revision=NULL WHERE rowid=NEW.rowid;
           END"""
    )


def _ensure_optional_column(
    connection: sqlite3.Connection,
    table_name: str,
    column_name: str,
    column_definition: str,
) -> None:
    columns = {
        str(row["name"])
        for row in connection.execute(f"PRAGMA table_info({table_name})").fetchall()
    }
    if column_name not in columns:
        connection.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_definition}")


def _row_to_library_item(row: sqlite3.Row, payload: dict | None = None) -> LibraryItem:
    if "read_media" in row.keys():
        media_type = _optional_text(row["read_media"])
        text_source_type = _optional_text(row["read_source"])
    else:
        media_type, text_source_type = _extract_media_metadata(payload if payload is not None else row["payload_json"])

    return LibraryItem(
        record_key=record_key(row["source_url"]),
        video_id=str(row["video_id"]),
        source_url=str(row["source_url"]),
        title=str(row["title"]),
        author=str(row["author"]),
        platform=str(row["platform"]),
        thumbnail=str(row["thumbnail"]),
        duration=int(row["duration"]),
        has_transcript=bool(row["has_transcript"]),
        summary_status=str(row["summary_status"]),
        summary_model=(
            str(row["summary_model"]) if row["summary_model"] is not None else None
        ),
        media_type=media_type,
        text_source_type=text_source_type,
        updated_at=str(row["updated_at"]),
    )


def _extract_media_metadata(payload_json: Any) -> tuple[str | None, str | None]:
    try:
        payload = payload_json if isinstance(payload_json, dict) else json.loads(str(payload_json))
    except (json.JSONDecodeError, TypeError):
        logger.debug("failed to parse library payload metadata")
        return None, None

    if not isinstance(payload, dict):
        return None, None

    video = payload.get("video")
    if not isinstance(video, dict):
        return None, None

    return _optional_text(video.get("media_type")), _optional_text(
        video.get("text_source_type")
    )


def _optional_text(value: Any) -> str | None:
    if isinstance(value, str) and value.strip():
        return value.strip()

    return None


def _row_int(row: sqlite3.Row | None, column_name: str) -> int:
    if row is None or row[column_name] is None:
        return 0

    return int(row[column_name])


# 只记已验证无需转换的摘要。正文、配置或规则变化时重新核验。
_normalized: OrderedDict[bytes, None] = OrderedDict()
_normalized_lock = threading.Lock()


def _read_payload(raw: str) -> dict[str, Any]:
    digest = hashlib.sha256(b"opencc-t2s-v1:" + raw.encode()).digest()
    payload = json.loads(raw)
    with _normalized_lock:
        if digest in _normalized:
            _normalized.move_to_end(digest)
            return payload
    normalized = simplify_text_payload(payload)
    if normalized == payload and text_normalization_service._SIMPLIFIED_CONVERTER:
        with _normalized_lock:
            _normalized[digest] = None
            if len(_normalized) > 256:
                _normalized.popitem(last=False)
    return normalized


def _row_to_parse_response(row: sqlite3.Row) -> ParseResponse:
    payload = _read_payload(str(row["payload_json"]))
    parse_response = _with_transcript_fingerprints(
        _with_summary_highlight_fallbacks(ParseResponse.model_validate(payload))
    )
    return parse_response.model_copy(
        update={
            "is_from_cache": True,
            "source_url": row["source_url"],
            "record_key": record_key(row["source_url"]),
            "library_summary_status": str(row["summary_status"]),
            "library_summary_model": (
                str(row["summary_model"]) if row["summary_model"] is not None else None
            ),
        }
    )


def _with_transcript_fingerprints(parse_response: ParseResponse) -> ParseResponse:
    def add_fingerprint(transcript: TranscriptPayload) -> TranscriptPayload:
        return transcript.model_copy(
            update={
                "fingerprint": build_transcript_fingerprint(
                    transcript.plain_text,
                    transcript.segments,
                )
            }
        )

    transcript_variants = {
        key: add_fingerprint(transcript)
        for key, transcript in parse_response.transcript_variants.items()
    }
    return parse_response.model_copy(
        update={
            "transcript": add_fingerprint(parse_response.transcript),
            "transcript_variants": transcript_variants,
        }
    )


def _with_summary_highlight_fallbacks(parse_response: ParseResponse) -> ParseResponse:
    """
    旧历史总结可能没有 highlights；读取时补基础摘录，避免摘录工作流空转。
    """
    if parse_response.summary.highlights:
        return parse_response

    fallback_highlights = _build_note_candidate_fallbacks(parse_response)
    if not fallback_highlights:
        return parse_response

    return parse_response.model_copy(
        update={
            "summary": parse_response.summary.model_copy(
                update={"highlights": fallback_highlights}
            )
        }
    )


def _build_note_candidate_fallbacks(
    parse_response: ParseResponse,
) -> list[SummaryHighlight]:
    source_type = parse_response.video.text_source_type or "transcript"
    timed_segments = _select_evenly_spaced_segments(
        _get_candidate_segments(parse_response.transcript.segments),
        3,
    )
    if timed_segments:
        return [
            SummaryHighlight(
                id=f"local-{index:03d}",
                text=_trim_text(segment.text, 500),
                start=segment.start,
                end=segment.end,
                reason="基础候选从内容文本片段中提取，建议人工复核。",
                tags=["摘录"],
                source="local_fallback",
                source_type=source_type,
            )
            for index, segment in enumerate(timed_segments, start=1)
            if segment.text.strip()
        ]

    snippets = _extract_note_snippets(parse_response.transcript.plain_text)
    return [
        SummaryHighlight(
            id=f"local-{index:03d}",
            text=_trim_text(snippet, 500),
            start=None,
            end=None,
            reason="基础候选从内容文本中提取，建议人工复核。",
            tags=["摘录"],
            source="local_fallback",
            source_type=source_type,
        )
        for index, snippet in enumerate(snippets[:3], start=1)
        if snippet.strip()
    ]


def _get_candidate_segments(
    segments: list[TranscriptSegment],
) -> list[TranscriptSegment]:
    return [segment for segment in segments if segment.text.strip()]


def _select_evenly_spaced_segments(
    segments: list[TranscriptSegment],
    max_items: int,
) -> list[TranscriptSegment]:
    if len(segments) <= max_items:
        return segments

    last_index = len(segments) - 1
    selected_indexes = {
        round(index * last_index / (max_items - 1)) for index in range(max_items)
    }
    return [segments[index] for index in sorted(selected_indexes)]


def _extract_note_snippets(text: str) -> list[str]:
    normalized_text = re.sub(r"\s+", " ", text).strip()
    if not normalized_text:
        return []

    snippets = [
        snippet.strip()
        for snippet in re.split(r"(?<=[。！？.!?])\s+", normalized_text)
        if snippet.strip()
    ]
    if len(snippets) <= 1:
        snippets = [
            normalized_text[index : index + 120].strip()
            for index in range(0, min(len(normalized_text), 360), 120)
        ]

    return snippets[:3]


def _trim_text(text: str, max_length: int) -> str:
    normalized_text = re.sub(r"\s+", " ", text).strip()
    if len(normalized_text) <= max_length:
        return normalized_text

    return f"{normalized_text[:max_length].rstrip()}..."


def _get_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")
