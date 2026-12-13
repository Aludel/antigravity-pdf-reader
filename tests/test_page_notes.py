"""Exercise all page-note write paths at the storage limit."""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import mcp_server
import pdf_store


class TestPageNotes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        env = patch.dict("os.environ", PDF_READER_NOTES_DIR=str(root / "notes"),
                         PDF_READER_RUN_DIR=str(root / "run"), PDF_READER_HOST="standalone")
        self.addCleanup(pdf_store.refresh_paths)
        env.start()
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()
        path = root / "Book.pdf"
        with pymupdf.open() as book:
            book.new_page().insert_text((60, 72), "Test document.")
            book.save(path)
        self.doc = pdf_store.register_doc(str(path))

    def items(self):
        return pdf_store.load_items(self.doc["id"])

    def upsert(self, comment, prior=None):
        req = {"doc": self.doc["id"], "fp": self.doc["fp"],
               "item": {"kind": "note", "page": 1, "comment": comment}}
        if prior:
            req["item"]["id"] = prior["id"]
            req["expected_version"] = prior["edit_version"]
        return pdf_store._dispatch_rpc("upsert_item", req)["item"]

    def test_page_note_limit_rejects_create_and_edit_without_data_truncation(self):
        too_long = "字🙂" * 10_000 + "尾"
        with self.assertRaisesRegex(pdf_store.PdfError, "20,000 characters"):
            self.upsert(too_long)
        self.assertEqual(self.items(), [])
        exact = too_long[:-1]
        prior = self.upsert(exact)
        self.assertEqual(prior["comment"], exact)
        before = self.items()
        with self.assertRaisesRegex(pdf_store.PdfError, "20,000 characters"):
            self.upsert(too_long, prior)
        self.assertEqual(self.items(), before)
        self.assertEqual(self.upsert(exact[:-1], prior)["comment"], exact[:-1])

    def test_mcp_add_and_edit_are_not_silent_truncation_paths(self):
        doc_id = self.doc["id"]
        too_long = "字" * 20_001
        with self.assertRaisesRegex(pdf_store.PdfError, "20,000 characters"):
            mcp_server.pdf_add_note(doc=doc_id, page=1, comment=too_long)
        self.assertEqual(self.items(), [])
        row = mcp_server.pdf_add_note(doc=doc_id, page=1, comment=too_long[:-1])
        before = self.items()
        with self.assertRaisesRegex(pdf_store.PdfError, "20,000 characters"):
            mcp_server.pdf_edit_note(doc=doc_id, note_id=row["note_id"], comment=too_long)
        self.assertEqual(self.items(), before)
