"""Literal local search over visible source text, metadata and saved notes."""

import re
from collections.abc import Iterator

from app.schemas import LibraryItem, LibraryMatch, LibrarySearchItem
from app.services.excerpt_time import manual_range, source_range

# Bound both response size and DOM nodes. Reserve space for personal notes even
# when the transcript matches hundreds of times.
_PREVIEWS_PER_KIND = 3
_CONTEXT = 48


def _source_rows(item: LibraryItem, payload: dict) -> Iterator[tuple]:
    transcript = payload.get("transcript")
    if not item.has_transcript or not isinstance(transcript, dict):
        return
    segments = transcript.get("segments")
    notes_only = item.text_source_type == "shownotes" or (
        not item.text_source_type and (item.media_type == "podcast" or item.platform == "xiaoyuzhou")
    )
    if notes_only or not isinstance(segments, list) or not segments:
        # Keep in sync with TranscriptTab's fallback for untimed paragraphs.
        text = transcript.get("plain_text")
        if isinstance(text, str):
            paragraphs = (p.strip() for p in text.split("\n"))
            for i, paragraph in enumerate(filter(bool, paragraphs)):
                yield "shownotes" if notes_only else "transcript", i, paragraph, None, None
        return
    for i, segment in enumerate(segments):
        if isinstance(segment, dict):
            times = source_range(segment.get("start"), segment.get("end"))
            yield "transcript", i, segment.get("text"), times, None


def _fields(item: LibraryItem, payload: dict, scope: str) -> Iterator[tuple]:
    if scope in ("all", "metadata"):
        yield "title", 0, item.title, None, None
        yield "author", 0, item.author, None, None
    if scope in ("all", "notes"):
        draft = payload.get("note_draft")
        highlights = draft.get("highlights") if isinstance(draft, dict) else None
        if isinstance(highlights, list):
            for i, note in enumerate(highlights):
                if isinstance(note, dict) and isinstance(note.get("id"), str):
                    yield "note", i, note.get("text"), manual_range(note), note["id"]
    if scope in ("all", "transcript"):
        yield from _source_rows(item, payload)


def search_item(
    item: LibraryItem, payload: dict, pattern: re.Pattern[str], scope: str,
) -> LibrarySearchItem | None:
    matches: list[LibraryMatch] = []
    counts: dict[str, int] = {}
    for kind, index, text, times, note_id in _fields(item, payload, scope):
        if not isinstance(text, str):
            continue
        found = pattern.search(text)
        if not found:
            continue
        counts[kind] = counts.get(kind, 0) + 1
        if counts[kind] > _PREVIEWS_PER_KIND:
            continue
        left, right = max(0, found.start() - _CONTEXT), found.end() + _CONTEXT
        matches.append(LibraryMatch(
            kind=kind,
            index=index,
            before=("…" if left else "") + text[left:found.start()],
            match=found.group(),
            after=text[found.end():right] + ("…" if right < len(text) else ""),
            start=times[0] if times else None,
            end=times[1] if times else None,
            note_id=note_id,
        ))
    if not matches:
        return None
    return LibrarySearchItem(item=item, matches=matches, match_count=sum(counts.values()))
