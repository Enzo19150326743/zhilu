"""本地内容库、我的整理与导出接口。"""

import logging
import sqlite3
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Query

from app.schemas import (
    LibraryClearResponse,
    LibraryDeleteResponse,
    LibraryListResponse,
    LibraryStatsResponse,
    LibrarySearchRequest,
    LibrarySearchResponse,
    NoteDraft,
    NoteDraftUpdateRequest,
    NoteDraftUpdateResponse,
    ObsidianNoteExportRequest,
    ObsidianNoteExportResponse,
    ParseResponse,
)
from app.services.library_service import (
    ActiveRecordError,
    AmbiguousRecordError,
    clear_library_items,
    delete_library_item,
    get_library_detail,
    get_library_stats,
    list_recent_library_items,
    search_library,
    update_note_draft_for_source_url,
)
from app.services.obsidian_export_service import (
    ObsidianExportError,
    export_obsidian_note,
)
from app.services.url_normalization_service import normalize_public_video_url


router = APIRouter()
logger = logging.getLogger(__name__)


@router.get("/api/library/recent", response_model=LibraryListResponse)
def list_recent_library(
    limit: int = Query(default=8, ge=1, le=50),
    filter: Literal["all", "ready", "summarized", "noTranscript"] = Query(
        default="all"
    ),
) -> LibraryListResponse:
    """
    返回最近解析过的媒体记录。
    """
    return LibraryListResponse(
        items=list_recent_library_items(limit=limit, library_filter=filter)
    )


@router.post("/api/library/search", response_model=LibrarySearchResponse)
def search_local_library(request: LibrarySearchRequest) -> LibrarySearchResponse:
    """Keep private terms out of the URL and search local content only."""
    try:
        return search_library(request)
    except sqlite3.Error as error:
        raise HTTPException(status_code=503, detail={
            "success": False,
            "error_code": "LIBRARY_SEARCH_UNAVAILABLE",
            "message": "暂时无法读取本地档案，请稍后重试。",
        }) from error


@router.get("/api/library/stats", response_model=LibraryStatsResponse)
def get_local_library_stats() -> LibraryStatsResponse:
    """
    返回本地内容库统计概览。
    """
    return get_library_stats()


@router.put("/api/library/note-draft", response_model=NoteDraftUpdateResponse)
def update_library_note_draft(
    note_draft_request: NoteDraftUpdateRequest,
) -> NoteDraftUpdateResponse:
    """
    保存当前媒体的“我的整理”到本地历史记录。
    """
    source_url = normalize_public_video_url(note_draft_request.source_url)
    note_draft = NoteDraft(
        highlights=note_draft_request.highlights,
        updated_at=datetime.now(UTC).isoformat(timespec="seconds"),
    )
    try:
        updated_note_draft = update_note_draft_for_source_url(source_url, note_draft)
    except (sqlite3.Error, OSError, ValueError) as error:
        logger.warning(
            "library note draft update failed: %s",
            error.__class__.__name__,
        )
        raise HTTPException(
            status_code=500,
            detail={
                "success": False,
                "error_code": "NOTE_DRAFT_SAVE_FAILED",
                "message": "我的整理保存失败，请稍后重试。",
            },
        ) from error

    if updated_note_draft is None:
        raise HTTPException(
            status_code=404,
            detail={
                "success": False,
                "error_code": "LIBRARY_ITEM_NOT_FOUND",
                "message": "没有找到可保存整理内容的本地历史记录。",
            },
        )

    return NoteDraftUpdateResponse(note_draft=updated_note_draft)


@router.post("/api/exports/obsidian-note", response_model=ObsidianNoteExportResponse)
def export_library_obsidian_note(
    export_request: ObsidianNoteExportRequest,
) -> ObsidianNoteExportResponse:
    """
    生成或写入 Obsidian Markdown 笔记。
    """
    source_url = normalize_public_video_url(export_request.source_url)
    try:
        return export_obsidian_note(
            source_url=source_url,
            include_full_text=export_request.include_full_text,
        )
    except ObsidianExportError as error:
        raise HTTPException(
            status_code=error.status_code,
            detail={
                "success": False,
                "error_code": error.error_code,
                "message": error.message,
            },
        ) from error
    except (sqlite3.Error, OSError, ValueError) as error:
        logger.warning(
            "obsidian note export failed: %s",
            error.__class__.__name__,
        )
        raise HTTPException(
            status_code=500,
            detail={
                "success": False,
                "error_code": "OBSIDIAN_EXPORT_FAILED",
                "message": "Obsidian Markdown 导出失败，请稍后重试。",
            },
        ) from error


@router.delete("/api/library", response_model=LibraryClearResponse)
def clear_local_library() -> LibraryClearResponse:
    """
    清空本地内容库历史记录。
    """
    try:
        return LibraryClearResponse(deleted_count=clear_library_items())
    except ActiveRecordError as error:
        raise HTTPException(status_code=409, detail={
            "success": False, "error_code": "ACTIVE_TASKS_EXIST", "message": str(error),
        }) from error


@router.get("/api/library/{video_id}", response_model=ParseResponse)
def get_library_item(video_id: str, record_key: str | None = None) -> ParseResponse:
    """
    返回本地内容库中的完整工作台数据。
    """
    detail = get_library_detail(video_id, record_key)
    if detail is None:
        raise HTTPException(
            status_code=404,
            detail={
                "success": False,
                "error_code": "LIBRARY_ITEM_NOT_FOUND",
                "message": "未找到该历史记录。",
            },
        )

    return detail


@router.delete("/api/library/{video_id}", response_model=LibraryDeleteResponse)
def delete_library_history_item(video_id: str, record_key: str | None = None) -> LibraryDeleteResponse:
    """
    删除本地内容库中的单条历史记录。
    """
    try:
        deleted = delete_library_item(video_id, record_key)
    except ActiveRecordError as error:
        raise HTTPException(status_code=409, detail={
            "success": False, "error_code": "ACTIVE_TASK_EXISTS", "message": str(error),
        }) from error
    except AmbiguousRecordError as error:
        raise HTTPException(status_code=409, detail={
            "success": False, "error_code": "AMBIGUOUS_LIBRARY_ITEM", "message": str(error),
        }) from error
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail={
                "success": False,
                "error_code": "LIBRARY_ITEM_NOT_FOUND",
                "message": "未找到该历史记录。",
            },
        )

    return LibraryDeleteResponse(deleted_video_id=video_id)
