import sqlite3
import tempfile
from contextlib import ExitStack
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.library import router
from app.schemas import NoteDraft, SummaryHighlight, TranscriptSegment
from app.services import library_service as library
from test_library_service import _build_parse_response


class LibrarySearchTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        resources = ExitStack()
        self.addCleanup(resources.close)
        resources.enter_context(patch.object(library, "DATABASE_PATH", Path(directory.name) / "data.sqlite"))
        app = FastAPI()
        app.include_router(router)
        self.client = resources.enter_context(TestClient(app))

    def search(self, query, **filters):
        response = self.client.post("/api/library/search", json={"query": query, **filters})
        self.assertEqual(response.status_code, 200)
        return response.json()

    def test_active_sources_and_notes_only(self):
        episode = _build_parse_response("podcast", "asr_transcript")
        episode.video.title = "AI [1] 访谈"
        episode.transcript.segments = [
            TranscriptSegment(start=i * 10, end=i * 10 + 1, text="重听 ai [1] 很有意思。")
            for i in range(5)
        ]
        episode.transcript.plain_text = " ".join(s.text for s in episode.transcript.segments)
        episode.transcript.raw_plain_text = "旧版本不展示"
        episode.summary.highlights = [SummaryHighlight(id="ai", text="未确认候选")]
        episode.note_draft = NoteDraft(highlights=[
            SummaryHighlight(id="mine", source="manual", start=0, end=1, text="再看 AI [1]")
        ])
        library.upsert_library_item(episode)
        archive, = self.search(" AI [1] ")["items"]
        self.assertEqual(archive["match_count"], 7)
        self.assertEqual([m["kind"] for m in archive["matches"]],
                         ["title", "note", "transcript", "transcript", "transcript"])
        self.assertEqual(archive["matches"][2]["start"], 0)
        self.assertEqual(archive["matches"][3]["index"], 1)
        self.assertEqual(archive["matches"][3]["match"], "ai [1]")
        self.assertEqual(archive["item"]["record_key"], library.record_key(episode.source_url))
        for invisible in ["未确认候选", "旧版本不展示", ".*"]:
            self.assertEqual(self.search(invisible)["items"], [])
        for scope, count in [("notes", 1), ("transcript", 5), ("metadata", 1)]:
            self.assertEqual(self.search("[1]", scope=scope)["items"][0]["match_count"], count)
        library.update_note_draft_for_source_url(episode.source_url, NoteDraft(highlights=[]))
        self.assertEqual(self.search("再看", scope="notes")["items"], [])

    def test_old_records_and_pagination(self):
        for i in range(54):
            episode = _build_parse_response("podcast", "shownotes")
            episode.source_url = f"https://example.com/episode/{i}"
            episode.video.video_id = f"episode-{i}"
            episode.video.title = f"第 {i} 期"
            episode.transcript.plain_text = "介绍\n\n  " + ("旧内容" if i < 2 else "新内容")
            library.upsert_library_item(episode)
        first = self.search("旧内容", limit=1)
        second = self.search("旧内容", limit=1, offset=1)
        self.assertTrue(first["has_more"])
        self.assertFalse(second["has_more"])
        self.assertNotEqual(first["items"][0]["item"]["record_key"],
                            second["items"][0]["item"]["record_key"])
        hit = first["items"][0]["matches"][0]
        self.assertEqual((hit["kind"], hit["index"], hit["start"]), ("shownotes", 1, None))
        self.assertEqual(len(self.search("旧内容")["items"]), 2)
        library.clear_library_items()
        self.assertEqual(self.search("旧内容")["items"], [])

    def test_legacy_traditional_text_uses_the_same_view_as_details(self):
        episode = _build_parse_response("podcast", "asr_transcript")
        episode.video.title = "录音专题"
        episode.transcript.segments = [TranscriptSegment(start=0, end=3, text="录音示例")]
        episode.transcript.plain_text = "录音示例"
        episode.note_draft = NoteDraft(highlights=[SummaryHighlight(id="note", text="录音心得")])
        library.upsert_library_item(episode)
        # Recreate a legacy row without mutating the database from the read path.
        with library._connect(immediate=True) as connection:
            connection.execute("""UPDATE library_items
                SET payload_json = replace(payload_json, '录音', '錄音'), title='錄音专题'""")
        detail = library.get_library_detail(episode.video.video_id)
        self.assertEqual(detail.transcript.plain_text, "录音示例")
        for query in ("录音", "錄音"):
            with self.subTest(query=query):
                hit, = self.search(query)["items"]
                self.assertEqual(hit["item"]["title"], detail.video.title)
                self.assertEqual([m["kind"] for m in hit["matches"]], ["title", "note", "transcript"])
                self.assertEqual([m["match"] for m in hit["matches"]], ["录音"] * 3)
        with library._connect() as connection:
            raw = connection.execute("SELECT payload_json FROM library_items").fetchone()[0]
            self.assertIn("錄音", raw)

    def test_distinct_parts_and_error_sanitization(self):
        for i in (1, 2):
            part = _build_parse_response("video", "subtitle")
            part.video.platform = "bilibili"
            part.video.video_id = "BVexample"
            part.video.url = part.source_url = f"https://example.com/video/BVexample?p={i}"
            part.transcript.plain_text = f"系列介绍，第 {i} 集"
            library.upsert_library_item(part)
        records = self.search("系列介绍")["items"]
        self.assertEqual(len(records), 2)
        self.assertEqual(len({r["item"]["record_key"] for r in records}), 2)
        for result in records:
            record = result["item"]
            detail = self.client.get(
                "/api/library/BVexample", params={"record_key": record["record_key"]},
            ).json()
            self.assertEqual(detail["source_url"], record["source_url"])
        with patch("app.routers.library.search_library", side_effect=sqlite3.Error("internal detail")):
            response = self.client.post("/api/library/search", json={"query": "private search phrase"})
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("private search phrase", response.text)
        self.assertNotIn("internal detail", response.text)
        self.assertIn("LIBRARY_SEARCH_UNAVAILABLE", response.text)

    def test_validation_and_large_snippets(self):
        for invalid in [{"query": "   "}, {"query": "a" * 121}, {"query": "a", "limit": 200},
                        {"query": "a", "scope": "private"}, {"query": "a", "offset": -1}]:
            self.assertEqual(self.client.post("/api/library/search", json=invalid).status_code, 422)
        episode = _build_parse_response("video", "subtitle")
        episode.transcript.plain_text = "甲" * 5000 + "100%_" + "乙" * 5000
        library.upsert_library_item(episode)
        hit = self.search("100%_")["items"][0]["matches"][0]
        self.assertEqual((hit["kind"], hit["start"]), ("transcript", None))
        self.assertEqual(len(hit["before"]), 49)
        self.assertEqual(len(hit["after"]), 49)
