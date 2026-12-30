"""Storage regressions exercised through reader RPCs and separate exported copies."""

import base64
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import unquote

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import mcp_server
import pdf_export
import pdf_index
import pdf_layout
import pdf_ocr_mac
import pdf_store


class TestStorageRegressions(unittest.TestCase):
    PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        env = patch.dict(os.environ, {
            "PDF_READER_NOTES_DIR": str(self.root / "笔记 (local)"),
            "PDF_READER_RUN_DIR": str(self.root / "run"),
            "PDF_READER_HOST": "standalone",
        })
        env.start()
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()

    def setup_book(self, pages=1, *, name="sample"):
        path = self.root / (name + ".pdf")
        with pymupdf.open() as pdf:
            for i in range(pages):
                pdf.new_page().insert_text((72, 100), f"Useful native text in this chapter on physical page {i + 1}.")
            pdf.save(path)
        return pdf_store.register_doc(str(path))

    @staticmethod
    def index(doc, op, **fields):
        return pdf_store._dispatch_rpc("book_index", dict(
            doc=doc["id"], fp=doc["fp"], op=op, **fields,
        ))

    def test_export_never_guesses_highlight_anchor_from_partial_or_repeated_quote(self):
        path = self.root / "quote.pdf"
        shared = [
            "Shared heading with technical content and a common repeated prefix.",
            "This second line is shared by both excerpts and intentionally similar.",
            "Every reader needs a full quote to determine the right physical location.",
        ]
        correct = "Only the second passage concludes with the verified terminator."
        repeated = "An ambiguous unique-looking label."
        with pymupdf.open() as pdf:
            page = pdf.new_page()
            for start, suffix in [(70, "The first passage ends differently."), (330, correct)]:
                for index, line in enumerate([*shared, suffix]):
                    page.insert_text((40, start + 17 * index), line)
            page.insert_text((40, 580), repeated)
            page.insert_text((40, 630), repeated)
            pdf.save(str(path))
        doc = pdf_store.register_doc(str(path))
        full = " ".join([*shared, correct])
        for quote, body in [(full, "unique long excerpt"), (repeated, "repeated excerpt")]:
            pdf_store.append_item(doc["id"], {
                "kind": "highlight", "quote": quote, "comment": body, "page": 1,
            })
        dest = self.root / "annotated.pdf"
        result = pdf_export.export_annotated_pdf(doc, str(dest))
        self.assertEqual(result["exported_items"], 2)
        with pymupdf.open(dest) as pdf:
            page = pdf[0]
            annotations = list(page.annots())
            highlight, = [a for a in annotations if a.type[1] == "Highlight"]
            self.assertIn("unique long excerpt", highlight.info["content"])
            self.assertGreater(min(v[1] for v in highlight.vertices), 300)
            self.assertGreater(max(v[1] for v in highlight.vertices), 380)
            note, = [a for a in annotations if a.type[1] == "Text"]
            self.assertIn(repeated, note.info["content"])
            self.assertIn("repeated excerpt", note.info["content"])
        self.assertEqual(result["unanchored_highlights"], 1)

    def test_import_never_replaces_concurrently_created_filename(self):
        source = self.setup_book(name="original")
        incoming = Path(source["path"]).read_bytes()
        original_link = os.link
        for channel in ("base64", "temporary-file"):
            with self.subTest(channel=channel):
                chosen = pdf_store.IMPORT_DIR / (channel + ".pdf")
                other = b"%PDF- competing writer's file must stay intact"
                pdf_store.RUN_DIR.mkdir(parents=True, exist_ok=True)
                temp = pdf_store.RUN_DIR / "completed-upload.pdf"
                temp.write_bytes(incoming)
                arguments = {"temp_path": str(temp)} if channel == "temporary-file" else {
                    "data_base64": base64.b64encode(incoming).decode("ascii"),
                }
                inserted = False

                def insert_during_publication(src, target, *args, **kwargs):
                    nonlocal inserted
                    if Path(target) == chosen and not inserted:
                        inserted = True
                        chosen.write_bytes(other)
                    return original_link(src, target, *args, **kwargs)

                with patch.object(pdf_store.os, "link", side_effect=insert_during_publication):
                    result = pdf_store.save_upload(chosen.name, **arguments)
                self.assertTrue(inserted)
                self.assertEqual(chosen.read_bytes(), other)
                self.assertNotEqual(Path(result["savedAs"]), chosen.resolve())
                self.assertEqual(Path(result["savedAs"]).read_bytes(), incoming)
                self.assertEqual(list(pdf_store.IMPORT_DIR.glob(".upload-*.tmp")), [])

    def test_original_annotations_do_not_mix_editions_before_or_after_registration(self):
        path = self.root / "sample.pdf"

        def create_pdf(file, note):
            with pymupdf.open() as pdf:
                page = pdf.new_page()
                page.insert_text((70, 100), note)
                page.add_text_annot((90, 100), note)
                pdf.save(str(file))

        create_pdf(path, "First edition margin note")
        a = pdf_store.register_doc(str(path))

        def load(book):
            return pdf_store._dispatch_rpc("read_native_annots", {"doc": book["id"], "fp": book["fp"]})

        self.assertEqual([it["comment"] for it in load(a)["items"]], ["First edition margin note"])
        replacement = self.root / "replacement.pdf"
        create_pdf(replacement, "Second edition margin note")
        replacement.replace(path)
        self.assertEqual(load(a), {"document_changed": True, "items": []})
        b = pdf_store.register_doc(str(path))
        self.assertNotEqual(a["fp"], b["fp"])
        self.assertEqual(load(a), {"document_changed": True, "items": []})
        self.assertEqual([it["comment"] for it in load(b)["items"]], ["Second edition margin note"])

    def test_agent_annotation_rejects_oversize_before_finalizing_and_allows_retry(self):
        doc = self.setup_book()
        task = pdf_store.ai_task_create(doc["id"], execution_mode="mcp", prompt="Explain the fixture")["task"]
        limit = pdf_store.MAX_PAGE_NOTE_CHARS
        with self.assertRaisesRegex(pdf_store.PdfError, f"exceeds {limit}"):
            mcp_server.pdf_add_note(source_task_id=task["id"], comment="问" * (limit + 1))
        self.assertEqual(pdf_store.load_items(doc["id"]), [])
        allowed = mcp_server.pdf_add_note(source_task_id=task["id"], comment="问" * limit)
        self.assertTrue(allowed["ok"])
        note, = pdf_store.load_items(doc["id"])
        self.assertEqual(len(note["comment"]), limit)
        self.assertEqual(note["comment"], "问" * limit)

    def test_blank_ocr_is_retried_and_successful_cache_repairs_pending_mirror(self):
        doc = self.setup_book()
        with patch.object(pdf_ocr_mac.sys, "platform", "darwin"), patch.object(
            pdf_ocr_mac, "ensure_vision_binary", return_value=Path("mock-vision")
        ), patch.object(pdf_ocr_mac, "_ocr_single_png", side_effect=[
            {"text": "", "blocks": []},
            {"text": "recognized on a real retry", "blocks": []},
        ]) as vision:
            blank = self.index(doc, "ocr", page=1)
            self.assertFalse(blank["recognized"])
            self.assertFalse(blank["cached"])
            with patch.object(pdf_store, "rebuild_ocr_mirror", side_effect=OSError("simulated disk full")):
                found = self.index(doc, "ocr", page=1)
            self.assertTrue(found["recognized"])
            self.assertFalse(found["cached"])
            cache_path = pdf_store.ocr_cache_file(doc["id"])
            self.assertEqual(json.loads(cache_path.read_text("utf-8"))["pages"]["1"]["text"], "")
            cached = self.index(doc, "ocr", page=1)
            self.assertTrue(cached["recognized"])
            self.assertTrue(cached["cached"])
            self.assertEqual(vision.call_count, 2)
            self.assertEqual(json.loads(cache_path.read_text("utf-8"))["pages"]["1"]["text"],
                             "recognized on a real retry")
            self.assertEqual(pdf_store.sync_pending_ocr_mirrors(), 0)

    def test_unreadable_sample_isolated_and_only_samples_once_per_edition(self):
        doc = self.setup_book(pages=4)
        advance = self.index(doc, "start", first=1, last=1)
        read = pymupdf.Page.get_text

        def read_with_bad_p4(page, *args, **kwargs):
            if page.number == 3:
                raise RuntimeError("simulated unreadable page 4")
            return read(page, *args, **kwargs)

        with patch.object(pymupdf.Page, "get_text", read_with_bad_p4), patch.object(
            pdf_layout, "detect_running_templates", wraps=pdf_layout.detect_running_templates
        ) as sample:
            done = self.index(doc, "advance", **advance["job"])
            self.assertEqual((done["indexed"], done["failed"], done["job"]["status"]), (1, 0, "done"))
            advance = self.index(doc, "start", first=4, last=4, **{
                "token": done["job"]["token"], "next_page": done["job"]["next_page"],
            })
            done = self.index(doc, "advance", **advance["job"])
            self.assertEqual((done["indexed"], done["failed"], done["job"]["status"]), (2, 1, "done"))
            self.assertEqual(sample.call_count, 1)

    def test_intermediate_index_batches_do_not_reread_all_index_text(self):
        doc = self.setup_book(pages=21)
        trace = []
        load_rw = pdf_store._open_rw

        def trace_connection():
            conn = load_rw()
            conn.set_trace_callback(trace.append)
            return conn

        with patch.object(pdf_store, "_open_rw", side_effect=trace_connection), patch.object(
            pdf_layout, "detect_running_templates", wraps=pdf_layout.detect_running_templates
        ) as sample:
            step = self.index(doc, "start")
            seen = []
            while step["job"]["status"] == "running":
                trace.clear()
                step = self.index(doc, "advance", **step["job"])
                native_diagnostics = [
                    sql for sql in trace if re.search(r"SELECT (?:page, text|text).*FROM index_pages", sql)
                ]
                seen.append((step["indexed"], len(native_diagnostics)))
            self.assertEqual(seen, [(8, 0), (16, 0), (21, 1)])
            self.assertEqual(sample.call_count, 1)
            self.assertEqual(sample.call_args.kwargs["max_sample"], pdf_index.BATCH)
            self.assertEqual(self.index(doc, "status")["low_text"], 0)

    def test_skipped_unanchored_item_not_represented_in_pdf_appendix(self):
        doc = self.setup_book()
        pdf_store.append_item(doc["id"], {
            "kind": "highlight", "page": 1, "rects": [[0.1, 0.1, 0.4, 0.05]], "anchor_fp": "0" * 64,
        }, author="user")
        pdf_store.upsert_item(doc["id"], {"kind": "note", "page": 1, "comment": "Keep the valid note."})
        result = pdf_export.export_annotated_pdf(doc, options={"include_summary": True})
        self.assertEqual((result["exported_items"], result["skipped_items"], result["skipped_pages"]), (1, 1, [1]))
        with pymupdf.open(result["path"]) as exported:
            self.assertEqual([a.info["content"] for a in exported[0].annots()], ["Keep the valid note."])
            appendix = exported[1].get_text()
            self.assertIn("Keep the valid note.", appendix)
            self.assertNotIn("标记位置见原页。", appendix)
            self.assertEqual([link["page"] for link in exported[1].get_links()], [0])

    def test_custom_markdown_moves_real_captures_but_preserves_examples(self):
        doc = self.setup_book()
        did = doc["id"]
        literal = "![AI capture](.pdfnotes/captures/ar_20261213_120000_test.png)"
        my_notes = "Markdown example:\n\n```md\n  " + literal + "\n```"
        pdf_store.notes_my_write(did, my_notes, pdf_store.my_notes_version(""), 0)
        item = pdf_store.upsert_item(did, {
            "kind": "ai_note", "page": 1,
            "comment": f"AI example:\n\n````md\n{literal}\n```\n{literal}\n````",
        }, image_base64=self.PNG)
        original = pdf_store.markdown_path(doc)
        source_before = original.read_bytes()
        custom = self.root / "exports" / "nested" / "notes.md"
        result = mcp_server.pdf_export_notes(doc=did, format="markdown", output_path=str(custom), open_in="none")
        self.assertTrue(result["ok"])
        text = custom.read_text("utf-8")
        self.assertEqual(pdf_store.extract_user_section(text), my_notes)
        self.assertEqual(text.count(literal), 3)
        paths = re.findall(r"!\[AI capture\]\(([^)]+)\)", text)
        real = paths[-1]
        self.assertIn("%20", real)
        self.assertEqual((custom.parent / unquote(real)).resolve(),
                         (pdf_store.NOTES_ROOT / item["image"]).resolve())
        self.assertEqual(original.read_bytes(), source_before)

    def test_legacy_qa_fence_can_contain_blank_blockquote_lines(self):
        doc = self.setup_book()
        fenced = "![Captured region](.pdfnotes/captures/qa_20261213_120000_test.png)"
        saved = pdf_store.upsert_item(doc["id"], {
            "kind": "qa", "page": 1, "question": "Show me a Markdown example.",
            "answer": f"```md\n\n{fenced}\n```", "answer_status": "done",
        }, image_base64=self.PNG)
        custom = self.root / "outside" / "legacy.md"
        mcp_server.pdf_export_notes(doc=doc["id"], output_path=str(custom), open_in="none")
        exported = custom.read_text("utf-8")
        self.assertIn("  > ```md\n  >\n  > " + fenced, exported)
        capture = next(path for path in re.findall(r"!\[Captured region\]\(([^)]+)\)", exported)
                       if not path.startswith(".pdfnotes/"))
        self.assertEqual((custom.parent / unquote(capture)).resolve(),
                         (pdf_store.NOTES_ROOT / saved["image"]).resolve())

    def test_unclaimed_direct_failure_allowed_but_stage_and_writeback_require_owner(self):
        doc = self.setup_book()
        view, destination = "rv_" + "a" * 32, "confirmed-destination"

        def new_task(key):
            return pdf_store.ai_task_create(
                doc["id"], execution_mode="direct", prompt="Keep task ownership", requested_fp=doc["fp"],
                single_selection={"page": 1, "kind": "selection", "quote": "Useful native text"},
                single_destination=destination, reader_view_id=view, stage_capture=lambda: None, idempotency_key=key,
            )["task"]

        task = new_task("preclaim-failure")
        self.assertEqual((task["status"], task["owner_id"]), ("queued", None))
        with self.assertRaisesRegex(pdf_store.PdfError, "owner mismatch"):
            pdf_store.ai_task_update(task["id"], expected_status="queued", owner_id="gateway")
        with self.assertRaisesRegex(pdf_store.PdfError, "owner mismatch"):
            pdf_store.ai_task_complete(task["id"], "Cannot save before claim", owner_id="gateway")
        self.assertEqual(pdf_store.ai_task_get(task["id"])["status"], "queued")
        self.assertFalse(pdf_store.load_items(doc["id"]))
        with self.assertRaisesRegex(pdf_store.PdfError, "owner mismatch"):
            pdf_store.ai_task_fail(task["id"], "Unidentified gateway")
        self.assertEqual(pdf_store.ai_task_fail(task["id"], "Unavailable", owner_id="gateway")["task"]["status"],
                         "error")

        task = new_task("normal-claim")
        claimed = pdf_store.ai_claim_direct(task["id"], "gateway", view, destination)
        self.assertTrue(claimed["claimed"])
        with self.assertRaisesRegex(pdf_store.PdfError, "owner mismatch"):
            pdf_store.ai_task_fail(task["id"], "Unrelated gateway", owner_id="another-gateway")
        self.assertTrue(pdf_store.ai_task_complete(task["id"], "Valid answer", owner_id="gateway")["ok"])


if __name__ == "__main__":
    unittest.main()
