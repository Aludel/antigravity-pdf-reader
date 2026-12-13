"""Marker-like examples in book notes must not truncate recovery or exports."""

from pathlib import Path
import unittest

import pymupdf

import test_note_editions as fixtures
import mcp_server
import pdf_store


class TestNotesDelimiters(unittest.TestCase):
    setUp = fixtures.TestNoteEditions.setUp
    book = fixtures.TestNoteEditions.book
    write = staticmethod(fixtures.TestNoteEditions.write)

    def test_fenced_literal_markers_remain_in_editor_markdown_and_pdf_attachment(self):
        doc = self.book("Literal.html.pdf", "HTML samples")
        text = ("Keep this.\n\n````html\n```\n"
                "<!-- My Notes:start -->\n<!-- My Notes:end -->\n````\n\n"
                "Also keep this.")
        self.assertTrue(self.write(doc, text)["ok"])
        self.assertEqual(pdf_store.notes_my_read(doc["id"])["my_notes"], text)
        result = mcp_server.pdf_export_notes(doc=doc["id"], format="annotated_pdf",
                                             open_in="none", include_book_notes=True)
        with pymupdf.open(result["path"]) as actual:
            self.assertEqual(actual.embfile_get(result["attachment"]).decode("utf-8"), text)
        md = pdf_store.markdown_path(doc)
        before = md.read_bytes()
        for bad in ("outside a fence\n<!-- My Notes:end -->\nDo not truncate", "~~~\nunclosed"):
            with self.subTest(bad=bad), self.assertRaisesRegex(pdf_store.PdfError, "Close open"):
                self.write(doc, bad)
            self.assertEqual(md.read_bytes(), before)

    def test_existing_session_with_periods_is_readable(self):
        doc = self.book("Session.pdf", "Periods")
        result = mcp_server.pdf_memory_write(doc=doc["id"], target="session",
                                             title="Chapter 1...3", content="References.")
        title = Path(result["path"]).name
        self.assertIn("...", title)
        loaded = mcp_server.pdf_memory_read(doc=doc["id"], session=title)
        self.assertIn("References.", loaded["session"]["content"])
