"""Verify saved notes never migrate into a different PDF by path or filename."""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import mcp_server
import pdf_store


class TestNoteEditions(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict("os.environ", PDF_READER_NOTES_DIR=str(self.root / "notes"),
                         PDF_READER_RUN_DIR=str(self.root / "run"), PDF_READER_HOST="standalone")
        self.addCleanup(pdf_store.refresh_paths)
        env.start()
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()

    def book(self, rel, content, *, register=True):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((60, 72), content)
            pdf.save(path)
        return pdf_store.register_doc(str(path)) if register else path

    @staticmethod
    def write(doc, content):
        base = pdf_store.notes_my_read(doc["id"])
        return pdf_store.notes_my_write(doc["id"], content, base["my_notes_version"], base["draft_version"])

    def test_replacement_filters_mcp_and_export_without_destroying_earlier_notes(self):
        a = self.book("Book.pdf", "Edition A")
        did = a["id"]
        self.write(a, "A's private book notes")
        a_note = mcp_server.pdf_add_note(doc=did, page=1, comment="A's page note")
        self.write(a, "A's work in progress")
        original = pdf_store.markdown_path(a)
        original_bytes = original.read_bytes()
        draft = Path(pdf_store.notes_my_read(did)["draft_path"])
        draft_bytes = draft.read_bytes()
        source = Path(a["path"])
        a_bytes = source.read_bytes()
        other = self.book("replacement.pdf", "Edition B", register=False)
        other.replace(source)
        with self.assertRaisesRegex(pdf_store.PdfError, "PDF changed"):
            mcp_server.pdf_notes(doc=did)
        with self.assertRaisesRegex(pdf_store.PdfError, "PDF changed"):
            mcp_server.pdf_add_note(doc=did, page=1, comment="Wrong edition, never store this")

        b = pdf_store.register_doc(str(source))
        self.assertEqual(b["id"], did)
        self.assertNotEqual(b["fp"], a["fp"])
        b_note = mcp_server.pdf_add_note(doc=did, page=1, comment="B's page note")
        listed = mcp_server.pdf_notes(doc=did, include_native=False)
        self.assertEqual([n["note_id"] for n in listed["items"]], [b_note["note_id"]])
        self.assertEqual(listed["skipped_editions"], 1)
        self.assertIsNone(listed["notes_markdown"])
        with self.assertRaisesRegex(pdf_store.PdfError, "another PDF edition"):
            mcp_server.pdf_edit_note(doc=did, note_id=a_note["note_id"], comment="Do not change A")
        with self.assertRaisesRegex(pdf_store.PdfError, "another or unverified edition"):
            mcp_server.pdf_export_notes(doc=did, format="annotated_pdf", include_book_notes=True, open_in="none")
        with self.assertRaisesRegex(pdf_store.PdfError, "another or unverified edition"):
            mcp_server.pdf_export_notes(doc=did, open_in="none")
        with self.assertRaisesRegex(pdf_store.PdfError, "another or unverified edition"):
            pdf_store.notes_my_read(did)
        with self.assertRaisesRegex(pdf_store.PdfError, "another or unverified edition"):
            pdf_store.notes_my_write(did, "Do not overwrite", pdf_store.my_notes_version(""), 0)
        self.assertEqual(original.read_bytes(), original_bytes)
        self.assertEqual(draft.read_bytes(), draft_bytes)
        result = mcp_server.pdf_export_notes(doc=did, format="annotated_pdf", open_in="none")
        with pymupdf.open(result["path"]) as copy:
            self.assertEqual([x.info["content"] for x in copy[0].annots()], ["B's page note"])
            self.assertEqual(copy.embfile_names(), [])

        source.write_bytes(a_bytes)
        pdf_store.register_doc(str(source))
        self.assertEqual(pdf_store.notes_my_read(did)["draft_text"], "A's work in progress")
        result = mcp_server.pdf_export_notes(doc=did, open_in="none")
        text = Path(result["path"]).read_text("utf-8")
        self.assertIn("A's page note", text)
        self.assertNotIn("B's page note", text)
        self.assertEqual(original.read_bytes(), original_bytes)

    def test_name_allocation_avoids_existing_files_and_secondary_candidates(self):
        a = self.book("one/Book.pdf", "First book")
        b_path = self.book("two/Book.pdf", "Distinct book", register=False)
        b_prefix = pdf_store.fingerprint(str(b_path))[:6]
        c = self.book(f"three/Book ({b_prefix}).pdf", "Third book")
        self.write(c, "Do not share C’s notes")
        b = pdf_store.register_doc(str(b_path))
        self.assertEqual(len({a["md_name"], b["md_name"], c["md_name"]}), 3)
        self.assertEqual(pdf_store.notes_my_read(b["id"])["my_notes"], "")

        original = pdf_store.markdown_path(c).read_bytes()
        copied = pdf_store.NOTES_ROOT / "Course.md"
        copied.write_bytes(original)
        course = self.book("course.pdf", "Another book")
        self.assertNotEqual(course["md_name"].casefold(), copied.name.casefold())
        self.assertEqual(pdf_store.notes_my_read(course["id"])["my_notes"], "")
        conflicting = pdf_store.markdown_path(course)
        conflicting.write_bytes(original)
        did = course["id"]
        with self.assertRaisesRegex(pdf_store.PdfError, "Markdown belongs to another PDF"):
            pdf_store.notes_my_read(did)
        self.assertIsNone(mcp_server.pdf_notes(doc=did)["notes_markdown"])
        with self.assertRaisesRegex(pdf_store.PdfError, "Markdown belongs to another PDF"):
            mcp_server.pdf_export_notes(doc=did, include_book_notes=True, format="annotated_pdf", open_in="none")
        self.assertEqual(conflicting.read_bytes(), original)
        self.assertEqual(copied.read_bytes(), original)
