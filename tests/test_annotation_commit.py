"""A PDF replacement may race an annotation even without re-registering the file."""
import base64
import contextlib
import os
import sqlite3
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import mcp_server
import pdf_db
import pdf_store


class TestAnnotationCommit(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.path = root / "book.pdf"
        self.next = root / "next.pdf"
        for path, content in ((self.path, "First edition technical content."),
                              (self.next, "Revised second edition material.")):
            with pymupdf.open() as pdf:
                pdf.new_page().insert_text((72, 100), content)
                pdf.save(path)
        env = patch.dict(os.environ, {"PDF_READER_NOTES_DIR": str(root / "notes"),
                                      "PDF_READER_RUN_DIR": str(root / "run")})
        env.start()
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()
        self.doc = pdf_store.register_doc(str(self.path))

    def test_registered_new_edition_between_read_and_append_is_rejected(self):
        insert = pdf_db.insert_annotation_rw
        edition = []

        def insert_after_replacement(*args, **kwargs):
            if not edition:
                self.next.replace(self.path)
                edition.append(pdf_store.register_doc(str(self.path)))
            return insert(*args, **kwargs)

        with patch.object(pdf_db, "insert_annotation_rw", side_effect=insert_after_replacement):
            with self.assertRaisesRegex(pdf_store.PdfError, r"(?i)changed"):
                mcp_server.pdf_add_note(doc=self.doc["id"], page=1, comment="Old-edition note")
        self.assertEqual(self.doc["id"], edition[0]["id"])
        self.assertNotEqual(self.doc["fp"], edition[0]["fp"])
        self.assertEqual(pdf_store.load_items(self.doc["id"]), [])

    def test_replacement_during_mcp_save_rolls_back_annotation_and_capture(self):
        insert = pdf_db._insert_annotation_tx
        version = pdf_store.items_sig(self.doc["id"])
        keep = pdf_store.CAPTURES_DIR / "ar_existing.png"
        keep.parent.mkdir(parents=True, exist_ok=True)
        keep.write_bytes(b"Another annotation's capture.")
        replacement = []

        def replace_after_insert(*args, **kwargs):
            answer = insert(*args, **kwargs)
            if not replacement:
                self.assertEqual(list(pdf_store.CAPTURES_DIR.glob("*.png")), [keep])
                self.assertEqual(len(list(pdf_store.CAPTURES_DIR.glob(".pending-annotation-*/stage.png"))), 1)
                self.next.replace(self.path)  # The library still knows only the original edition.
                replacement.append(True)
            return answer

        with patch.object(pdf_db, "_insert_annotation_tx", side_effect=replace_after_insert), patch.object(
            pdf_store, "after_items_changed", wraps=pdf_store.after_items_changed
        ) as mirror:
            with self.assertRaisesRegex(pdf_store.PdfError, r"(?i)changed"):
                mcp_server.pdf_add_note(doc=self.doc["id"], page=1, bbox=[0.1, 0.1, 0.7, 0.3],
                                        comment="Old-edition crop")
            mirror.assert_not_called()
        self.assertTrue(replacement)
        self.assertEqual(pdf_store.get_doc(self.doc["id"])["fp"], self.doc["fp"])
        self.assertEqual(pdf_store.load_items(self.doc["id"]), [])
        self.assertEqual(pdf_store.items_sig(self.doc["id"]), version)
        self.assertEqual(list(pdf_store.CAPTURES_DIR.glob("*.png")), [keep])
        self.assertEqual(keep.read_bytes(), b"Another annotation's capture.")
        fresh = pdf_store.register_doc(str(self.path))
        saved = mcp_server.pdf_add_note(doc=fresh["id"], page=1, comment="New-edition note")
        self.assertTrue(saved["ok"])
        self.assertEqual(pdf_store.load_items(fresh["id"])[0]["source_fp"], fresh["fp"])

    def test_mcp_crop_cannot_outlive_the_file_generation_it_read(self):
        crop = mcp_server.pdf_layout.crop_page_png
        restored = self.path.with_name("restored.pdf")
        restored.write_bytes(self.path.read_bytes())  # Same fingerprint, different generation.

        def crop_during_swap(*args, **kwargs):
            self.next.replace(self.path)
            try:
                return crop(*args, **kwargs)  # Deliberately read the intervening edition.
            finally:
                restored.replace(self.path)

        with patch.object(mcp_server.pdf_layout, "crop_page_png", side_effect=crop_during_swap):
            with self.assertRaisesRegex(pdf_store.PdfError, r"(?i)changed"):
                mcp_server.pdf_add_note(doc=self.doc["id"], page=1, bbox=[0.1, 0.1, 0.7, 0.3],
                                        comment="Do not bind this crop to the first edition")
        self.assertEqual(pdf_store.fingerprint(self.path), self.doc["fp"])
        self.assertEqual(pdf_store.load_items(self.doc["id"]), [])
        self.assertEqual(list(pdf_store.CAPTURES_DIR.glob("*.png")), [])

    def test_same_edition_registration_and_unbound_internal_appends_still_work(self):
        insert = pdf_db.insert_annotation_rw

        def insert_after_reopen(*args, **kwargs):
            self.assertEqual(pdf_store.register_doc(str(self.path))["fp"], self.doc["fp"])
            return insert(*args, **kwargs)

        with patch.object(pdf_db, "insert_annotation_rw", side_effect=insert_after_reopen):
            self.assertTrue(mcp_server.pdf_add_note(doc=self.doc["id"], page=1, comment="Ordinary note")["ok"])
        # Internal/legacy callers can still add an offline note against the registered edition.
        self.path.unlink()
        saved = pdf_store.append_item(self.doc["id"], {"kind": "note", "page": 1, "comment": "Offline note"})
        self.assertEqual(saved["source_fp"], self.doc["fp"])
        self.assertEqual([item["comment"] for item in pdf_store.load_items(self.doc["id"])],
                         ["Ordinary note", "Offline note"])

    def test_confirmed_database_rollback_removes_only_its_published_capture(self):
        original = pdf_store._legacy_write_connection
        test = self

        @contextlib.contextmanager
        def failed_commit(*args, **kwargs):
            with original(*args, **kwargs) as conn:
                class Connection:
                    def execute(self, sql, *params):
                        if sql == "COMMIT":
                            test.assertTrue(conn.in_transaction)
                            test.assertEqual(len(list(pdf_store.CAPTURES_DIR.glob("*.png"))), 1)
                            raise sqlite3.OperationalError("simulated commit failure before commit ran")
                        return conn.execute(sql, *params)

                    def __getattr__(self, name):
                        return getattr(conn, name)

                yield Connection()

        with patch.object(pdf_store, "_legacy_write_connection", side_effect=failed_commit):
            with self.assertRaisesRegex(pdf_store.PdfError, "commit failure"):
                mcp_server.pdf_add_note(doc=self.doc["id"], page=1, bbox=[0.1, 0.1, 0.7, 0.3],
                                        comment="This database commit does not land")
        self.assertEqual(pdf_store.load_items(self.doc["id"]), [])
        self.assertEqual(list(pdf_store.CAPTURES_DIR.glob("*.png")), [])
        self.assertEqual(list(pdf_store.CAPTURES_DIR.glob(".pending-annotation-*")), [])

    def test_cleanup_error_after_commit_preserves_the_referenced_capture(self):
        original = pdf_store._legacy_write_connection

        @contextlib.contextmanager
        def failed_cleanup(*args, **kwargs):
            with original(*args, **kwargs) as conn:
                yield conn
                self.assertFalse(conn.in_transaction)
                raise OSError("simulated post-commit cleanup failure")

        bbox = [0.1, 0.1, 0.7, 0.3]
        png = mcp_server.pdf_layout.crop_page_png(str(self.path), 1, bbox)[0]
        with patch.object(pdf_store, "_legacy_write_connection", side_effect=failed_cleanup):
            with self.assertRaisesRegex(pdf_store.PdfError, "post-commit cleanup"):
                mcp_server.pdf_add_note(doc=self.doc["id"], bbox=bbox, page=1, comment="Agent capture")
            with self.assertRaisesRegex(OSError, "post-commit cleanup"):
                pdf_store._dispatch_rpc("upsert_item", {
                    "doc": self.doc["id"], "fp": self.doc["fp"], "item": {
                        "kind": "area", "page": 1, "rects": [bbox], "comment": "Reader capture",
                    }, "image_base64": base64.b64encode(png).decode("ascii"),
                })

        items = pdf_store.load_items(self.doc["id"])
        self.assertEqual([item["comment"] for item in items], ["Agent capture", "Reader capture"])
        for item in items:
            self.assertTrue((pdf_store.NOTES_ROOT / item["image"]).read_bytes().startswith(pdf_store.PNG_SIG))

    def test_reader_save_rechecks_after_image_staging(self):
        stage_capture = pdf_store._stage_annotation_capture
        version = pdf_store.items_sig(self.doc["id"])
        png = mcp_server.pdf_layout.crop_page_png(str(self.path), 1, [0.1, 0.1, 0.7, 0.3])[0]
        encoded = base64.b64encode(png).decode("ascii")

        @contextlib.contextmanager
        def stage_then_replace(*args, **kwargs):
            with stage_capture(*args, **kwargs) as capture:
                self.next.replace(self.path)
                yield capture

        with patch.object(pdf_store, "_stage_annotation_capture", side_effect=stage_then_replace):
            with self.assertRaisesRegex(pdf_store.PdfError, r"(?i)changed"):
                pdf_store._dispatch_rpc("upsert_item", {
                    "doc": self.doc["id"], "fp": self.doc["fp"], "item": {
                        "kind": "area", "page": 1, "rects": [[0.1, 0.1, 0.7, 0.3]],
                    }, "image_base64": encoded,
                })
        self.assertEqual(pdf_store.load_items(self.doc["id"]), [])
        self.assertEqual(pdf_store.items_sig(self.doc["id"]), version)
        self.assertEqual(list(pdf_store.CAPTURES_DIR.glob("*.png")), [])
