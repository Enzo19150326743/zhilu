"""合成资料回归。只使用独立临时库，不接入平台或真实模型。"""

import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.schemas import NoteDraft, SummarizeRequest, SummarizeResponse, TranscriptPayload, TranscriptSegment
from app.services import library_service as lib
from app.services import processing_metrics, task_media
from app.services import summarize_service as summary
from app.services import transcript_correction_service as correction
from app.services.obsidian_export_service import build_obsidian_markdown
from app.services.processing_service import task_identity
from app.services.qa_service import _build_ai_answer_response
from app.services.task_runner import TaskRunner
from app.services.task_store import TaskStore
from app.services.transcript_identity_service import build_evidence_segments
from tests.factories import build_parse_response


def segment(i, text):
    return TranscriptSegment(start=i, end=i + 1, text=text)


def part(number):
    url = "https://www.bilibili.com/video/BV123" + (f"?p={number}" if number else "")
    detail = build_parse_response(url)
    detail.video.platform = "bilibili"
    detail.video.video_id = "BV123"
    detail.video.has_transcript = True
    detail.transcript = TranscriptPayload(plain_text=f"分集{number}", segments=[])
    return detail


class LibraryRegressionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name).resolve() / "library.db"
        self.enterContext(patch.object(lib, "DATABASE_PATH", self.path))

    def test_exact_part_lookup_execution_and_safe_delete(self):
        first, second = part(1), part(2)
        self.assertEqual(task_identity(first)["content_key"], task_identity(part(None))["content_key"])
        for item in [first, second]:
            lib.upsert_library_item(item)
        with lib._connect(immediate=True) as connection:
            connection.execute("UPDATE library_items SET summary_status='ai_generated' WHERE source_url=?", (first.source_url,))
        self.assertEqual(lib.get_library_detail_by_source_url(part(None).source_url + "?t=20").source_url, first.source_url)
        store = TaskStore(self.path)
        batch = store.create_batch(client_request_id="part-two", urls=[second.source_url], settings={})
        runner = TaskRunner(store)
        with patch.object(runner, "_execute_analysis") as analyze:
            task = store.claim_next()
            runner._execute(task)
            self.assertEqual(analyze.call_args.args[-1].source_url, second.source_url)
        runner.stop()
        key = lib.record_key(second.source_url)
        self.assertEqual(lib.get_library_detail("BV123", key).source_url, second.source_url)
        with self.assertRaises(lib.AmbiguousRecordError):
            lib.delete_library_item("BV123")
        self.assertFalse(lib.delete_library_item("BV123", "unknown"))
        with self.assertRaises(lib.ActiveRecordError):
            lib.delete_library_item("BV123", key)
        store.finish(task["id"], task["execution_token"])
        with store.connect(immediate=True) as db:
            db.execute("UPDATE processing_tasks SET record_key=NULL")
        self.assertEqual(store.get_batch(batch)["items"][0]["record_key"], key)
        store.create_batch(client_request_id="implicit-first", urls=[part(None).source_url], settings={})
        with self.assertRaises(lib.ActiveRecordError):
            lib.delete_library_item("BV123", lib.record_key(first.source_url))
        with self.assertRaises(lib.ActiveRecordError):
            lib.clear_library_items()
        self.assertTrue(lib.delete_library_item("BV123", key))
        self.assertEqual(lib.get_library_detail("BV123").source_url, first.source_url)

    def test_cleanup_rechecks_owner_retention_and_retry(self):
        detail = part(1)
        lib.upsert_library_item(detail)
        lib.update_summary_for_source_url(detail.source_url, SummarizeResponse(
            summary=detail.summary, model="test", is_ai_generated=True, mindmap_markdown="# 标题",
        ))
        store = TaskStore(self.path)
        batch = store.create_batch(client_request_id="owned", urls=[detail.source_url], settings={})
        task = store.claim_next()
        key, token = task["id"], task["execution_token"]
        root = self.path.parent / "media"
        folder = root / key / token
        folder.mkdir(parents=True)
        original = folder / "source.wav"
        wav = folder / task_media.NORMALIZED_AUDIO
        other = folder / "other.wav"
        for path in (original, wav, other):
            path.write_bytes(b"test")
        store.update_running(key, token, checkpoint_json={"path": str(other)}, **task_identity(detail))
        task_media.register_files(store, key, token, folder, original)
        self.assertTrue(store.finish(key, token))
        with patch.dict(os.environ, TASK_MEDIA_RETENTION_SECONDS=""):
            self.assertEqual(task_media.sweep(store, root), 2)
            self.assertEqual(task_media.sweep(store, root, preview=False), 0)
        original.write_bytes(b"replaced")
        with patch.dict(os.environ, TASK_MEDIA_RETENTION_SECONDS="0"):
            wav.chmod(0o444)
            try:
                self.assertEqual(task_media.sweep(store, root), 0)
            finally:
                wav.chmod(0o666)
            self.assertEqual(task_media.sweep(store, root), 1)
            with patch.object(Path, "unlink", side_effect=PermissionError()):
                self.assertEqual(task_media.sweep(store, root, preview=False), 0)
            store.retry(key, batch)
            self.assertEqual(task_media.sweep(store, root, preview=False), 0)
        self.assertTrue(all(path.is_file() for path in (other, wav, original)))
        with self.assertRaises(ValueError):
            task_media.safe_directory(root, "../outside")

    def test_legacy_read_never_overwrites_note_or_new_transcript(self):
        detail = part(1)
        lib.upsert_library_item(detail)
        with lib._connect(immediate=True) as connection:
            connection.execute("UPDATE library_items SET payload_json=json_set(payload_json,'$.video.title','讀書')")
            row = lib._find_library_row_for_source_url(connection, detail.source_url)
        note = NoteDraft(highlights=[{"id": "note", "text": "我的记录"}])
        lib.update_note_draft_for_source_url(detail.source_url, note)
        old = lib._row_to_parse_response(row)
        self.assertEqual(old.video.title, "读书")
        self.assertEqual(lib.get_library_detail("BV123").note_draft, note)
        lib.update_transcript_for_source_url(detail.source_url, TranscriptPayload(plain_text="新版", segments=[]))
        old.summary.transcript_fingerprint = old.transcript.fingerprint
        with self.assertRaises(lib.TranscriptChangedError):
            lib.update_summary_for_source_url(detail.source_url, SummarizeResponse(
                summary=old.summary, model="test", is_ai_generated=True, mindmap_markdown="# 旧稿",
            ))
        self.assertEqual(lib.get_library_detail("BV123").library_summary_status, "none")

    def test_projection_fallback_and_idempotent_backfill(self):
        for n in range(1, 7):
            lib.upsert_library_item(part(n))
        with lib._connect(immediate=True) as connection:
            for n, raw in enumerate(["bad", "null", "{}", '{"video":{"text_source_type":" shownotes "}}',
                                     '{"video":{"text_source_type":"shownotes"}}',
                                     '{"video":{"text_source_type":9,"media_type":false}}'], 1):
                connection.execute("UPDATE library_items SET payload_json=? WHERE rowid=?", (raw, n))
            self.assertFalse(lib._projection_ready(connection))

        def snapshot():
            return [lib.get_library_stats()] + [
                lib.list_recent_library_items(limit, key)
                for key in ("all", "ready", "summarized", "noTranscript") for limit in (1, 8, 50)
            ]
        expected = snapshot()
        self.assertEqual(lib.backfill_library_batch(), 1)
        self.assertEqual(snapshot(), expected)
        while lib.backfill_library_batch():
            pass
        self.assertEqual(lib.backfill_library_batch(), 0)
        self.assertEqual(snapshot(), expected)
        with lib._connect() as connection:
            self.assertTrue(lib._projection_ready(connection))
        lib.clear_library_items()
        self.assertEqual(lib.get_library_stats().total_items, 0)

    def test_migration_failure_preserves_old_json(self):
        lib.upsert_library_item(part(1))
        with lib._connect(immediate=True) as connection:
            connection.execute("UPDATE library_items SET projection_revision=NULL")
            connection.execute("""CREATE TRIGGER simulate_full BEFORE UPDATE OF read_media ON library_items
                BEGIN SELECT RAISE(ABORT, 'disk full'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            lib.backfill_library_batch()
        self.assertEqual(lib.get_library_detail("BV123").transcript.plain_text, "分集1")
        self.assertEqual(len(lib.list_recent_library_items()), 1)


class EditorialRegressionTests(unittest.TestCase):
    def test_metrics_are_bounded_and_can_be_disabled(self):
        with patch.object(processing_metrics, "_enabled", True):
            for _ in range(515):
                with processing_metrics.measure("fixture"):
                    pass
            with self.assertRaises(ValueError), processing_metrics.measure("fixture"):
                raise ValueError("private")
            snapshot = processing_metrics.snapshot()
            self.assertEqual(len(snapshot["recent"]), 512)
            self.assertNotIn("private", str(snapshot))
            self.assertGreaterEqual(snapshot["counts"]["fixture.error"], 1)
        with patch.object(processing_metrics, "_enabled", False):
            with processing_metrics.measure("disabled"):
                processing_metrics.count("disabled")
            self.assertEqual(snapshot, processing_metrics.snapshot())

    def test_sparse_body_and_ordinal_binding(self):
        last = "试验最后决定只在周二开放，原先的计划已经取消。"
        segments = [segment(i, "重复观察") for i in range(20)]
        plain = "重复观察" * 20 + "\n" + last
        request = SummarizeRequest(transcript_plain_text=plain, transcript_segments=segments)
        self.assertIn(last, summary._build_deepseek_prompt(request))
        article = {
            "tldr": "开放时间有变", "reflection": "可以按周比较。",
            "points": [{}, {"claim": "曾反复观察", "why": "记录中有重复观察。", "refs": [False, "[3]", 99]},
                       {"claim": "计划变更", "why": last, "refs": [1]}],
            "quotes": [{"text": last + "伪造尾句"}],
        }
        response = summary._build_ai_summary_response(request, json.dumps(article))
        data = response.summary
        self.assertEqual(data.key_points, ["曾反复观察", "计划变更"])
        self.assertEqual(data.point_explanations[-1], last)
        self.assertEqual(data.key_point_evidence[0].segment_ids, [build_evidence_segments(segments)[2].id])
        self.assertIn(last, data.key_point_evidence[1].excerpt)
        self.assertEqual(data.key_point_evidence[1].segment_ids, [])
        self.assertFalse(data.highlights)
        detail = part(1)
        detail.summary = data
        md = build_obsidian_markdown(detail)
        self.assertIn(last, md)
        self.assertIn("启发与判断 · AI", md)
        self.assertNotIn("内容脉络", md)
        self.assertNotIn("待核实", md)
        self.assertNotIn(data.reflection, response.mindmap_markdown)

    def test_short_narrative_and_qa_keep_inference_separate(self):
        from app.schemas import QaRequest
        source = "她坐了最后一班车。"
        payload = {"summary_profile": "narrative", "tldr": source, "reflection": "她必定很累。",
                   "points": [{"claim": "她很累", "why": "她坐了末班车"}]}
        response = summary._build_ai_summary_response(
            SummarizeRequest(transcript_plain_text=source), json.dumps(payload)
        )
        self.assertIsNone(response.summary.reflection)
        self.assertEqual(response.summary.key_points, [source])
        answer = _build_ai_answer_response(
            QaRequest(transcript_plain_text=source, question="为什么？"),
            json.dumps({"answer": "未知", "references": [{"text": "她必定很累。"}, {"text": source}]}),
        )
        self.assertEqual([ref.text for ref in answer.references], [source])

    def test_confirmed_chunks_survive_explicit_resume(self):
        segments = [segment(i, str(i) * 1000) for i in range(4)]
        transcript = TranscriptPayload(segments=segments, plain_text=" ".join(s.text for s in segments))
        state, seen, markers = {}, [], []
        def requester(items, *_):
            seen.append([i for i, _ in items])
            return json.dumps({"segments": [{"index": i, "text": x.text} for i, x in items]})
        with patch.dict(os.environ, ASR_CORRECTION_MAX_REQUESTS="1", ASR_CORRECTION_CHUNK_CHARS="2000"):
            for expected in ["partial", "corrected"]:
                result = correction.correct_transcript_payload(
                    transcript, glossary_terms=[], requester=requester,
                    progress=correction.CorrectionProgress(state, markers.append),
                )
                self.assertEqual(result.status, expected)
        self.assertEqual(seen, [[0, 1], [2, 3]])
        self.assertEqual(result.covered, 4)
        self.assertTrue(markers[0])
        self.assertFalse(markers[-1])

    def test_duplicate_or_boolean_index_is_rejected(self):
        for indexes in ([0, 0], [0, False], [0, 1, 1]):
            with self.assertRaises(ValueError):
                correction._parse_corrected_segment_texts(
                    json.dumps({"segments": [{"index": i, "text": "原文"} for i in indexes]}),
                    expected_indexes=[0, 1],
                )
