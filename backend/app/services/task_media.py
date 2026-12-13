"""任务临时媒体登记与到期预览。只接受本次下载和识别生成的两个普通文件。"""

import logging
import os
import re
import stat
from pathlib import Path

from app.services.library_service import record_key
from app.services.task_store import TaskStore

logger = logging.getLogger(__name__)
NORMALIZED_AUDIO = "sensevoice-normalized.wav"


def safe_directory(root: Path, task_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", task_id):
        raise ValueError("invalid task directory")
    directory = root / task_id
    if any(path.is_symlink() or getattr(path, "is_junction", lambda: False)() for path in (root, directory)):
        raise ValueError("linked task directory")
    if directory.resolve() != directory.absolute():
        raise ValueError("redirected task directory")
    return directory


def _identity(path: Path) -> str | None:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or path.resolve() != path.absolute():
        return None
    if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return None
    return f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}"


def register_files(
    store: TaskStore, task_id: str, token: str, directory: Path, media: Path,
) -> None:
    with store.connect(immediate=True) as connection:
        for path in (media, directory / NORMALIZED_AUDIO):
            if path.parent != directory or not path.is_file():
                continue
            identity = _identity(path)
            if identity:
                connection.execute(
                    """INSERT OR IGNORE INTO task_media(task_id, attempt, name, identity)
                       SELECT id, execution_token, ?, ? FROM processing_tasks
                       WHERE id=? AND execution_token=? AND status='running'""",
                    (path.name, identity, task_id, token),
                )


def sweep(store: TaskStore, root: Path, *, preview: bool = True) -> int:
    """未配置保留期时仅预览。终态和文件身份在同一事务内复核，防止与手动重试交错。"""
    configured = os.getenv("TASK_MEDIA_RETENTION_SECONDS", "").strip()
    if not configured.isdecimal() or len(configured) > 9:
        if not preview:
            return 0
        configured = "0"
    cutoff = f"-{int(configured)} seconds"
    count = 0
    with store.connect() as connection:
        rows = connection.execute(
            """SELECT m.task_id, m.attempt, m.name, m.identity
               FROM task_media m JOIN processing_tasks t ON t.id=m.task_id
               WHERE t.status='succeeded' AND julianday(t.updated_at)<=julianday('now',?)""",
            (cutoff,),
        ).fetchall()
    for task_id, attempt, name, identity in rows:
        if not name or name != Path(name).name or ":" in name or name in (".", ".."):
            continue
        try:
            with store.connect(immediate=not preview) as connection:
                # 仅清理由有效稿支持的已完成任务，旧检查点中的任意路径均不参与。
                valid = connection.execute(
                    """SELECT l.source_url, t.record_key FROM processing_tasks t
                       JOIN library_items l ON t.video_id=l.video_id
                       JOIN task_media m ON m.task_id=t.id AND m.attempt=? AND m.name=? AND m.identity=?
                       WHERE t.id=? AND t.status='succeeded' AND t.execution_token IS NULL
                         AND julianday(t.updated_at)<=julianday('now',?)
                         AND l.has_transcript=1 AND l.summary_status IN ('ai_generated','local_fallback')
                         AND json_valid(l.payload_json)
                         AND length(trim(json_extract(l.payload_json,'$.transcript.plain_text')))>0
                         AND length(trim(json_extract(l.payload_json,'$.summary.tldr')))>0""",
                    (attempt, name, identity, task_id, cutoff),
                ).fetchall()
                if not any(record_key(url) == key for url, key in valid):
                    continue
                path = safe_directory(safe_directory(root, task_id), attempt) / name
                if _identity(path) != identity or not path.stat().st_mode & stat.S_IWRITE:
                    continue
                if not preview:
                    path.unlink()
                    connection.execute("DELETE FROM task_media WHERE task_id=? AND attempt=? AND name=?", (task_id, attempt, name))
                count += 1
        except (OSError, ValueError) as error:
            logger.warning("task media retained: %s", type(error).__name__)
    return count
