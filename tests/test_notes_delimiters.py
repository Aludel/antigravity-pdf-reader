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

    def test_comments_with_marker_examples_do_not_hide_the_book_notes(self):
        doc = self.book("examples.pdf", "Markdown syntax examples")
        did = doc["id"]
        # Both the editor's own saves and edited originals round trip.
        inner = ("First paragraph.\n\n"
                 "An inline code example: `<!--` is the opening token.\n\n"
                 "> ```html\n> <!--\n> ```\n\n"
                 "<!-- example hidden in the reader\n"
                 "~~~\n"
                 "<!-- My Notes:start -->\nLiteral example, not the opening marker.\n<!-- My Notes:end -->\n"
                 "-->\n\n"
                 "Last paragraph.")
        self.assertTrue(pdf_store._dispatch_rpc("notes_my_write", {
            "doc": did, "my_notes": inner,
            "base_my_notes_version": pdf_store.my_notes_version(""),
        })["ok"])
        md = pdf_store.markdown_path(doc)
        source = md.read_text("utf-8")
        hidden_example = (
            "Example follows <!-- editor's hidden instructions\n"
            "<!-- My Notes:start -->\nThis is an example, not the saved notebook.\n<!-- My Notes:end -->\n-->\n\n"
        )
        md.write_text(source.replace(pdf_store.USER_START, hidden_example + pdf_store.USER_START, 1), "utf-8")
        result = pdf_store._dispatch_rpc("notes_my_read", {"doc": did})
        self.assertFalse(result["markers_missing"])
        self.assertEqual(result["my_notes"], inner)
        exported = mcp_server.pdf_export_notes(doc=did, format="annotated_pdf",
                                               open_in="none", include_book_notes=True)
        with pymupdf.open(exported["path"]) as actual:
            self.assertEqual(actual.embfile_get(exported["attachment"]).decode("utf-8"), inner)

        clean = pdf_store._dispatch_rpc("notes_my_write", {
            "doc": did, "my_notes": inner + "\n\nMore study notes.",
            "base_my_notes_version": result["my_notes_version"],
            "expected_draft_version": result["draft_version"],
        })
        self.assertTrue(clean["ok"])
        reviewed = pdf_store._dispatch_rpc("notes_my_read", {"doc": did})
        self.assertEqual(reviewed["my_notes"], inner)
        self.assertEqual(reviewed["draft_text"], inner + "\n\nMore study notes.")
        self.assertIn(hidden_example, md.read_text("utf-8"))

    def test_rebase_keeps_capture_examples_in_html_comments(self):
        marker = "  ![Captured region](.pdfnotes/captures/ar_demo.png)\n"
        hidden = "<!-- example in Markdown source\n" + marker + "-->\n"
        md = (hidden + f"{pdf_store.USER_START}\nNotes.\n{pdf_store.USER_END}\n\n"
              "## Page 1\n\n" + marker)
        rewritten = pdf_store.rewrite_markdown_image_paths(md, self.root / "export")
        self.assertTrue(rewritten.startswith(hidden))
        self.assertTrue(rewritten.endswith("  ![Captured region](../notes/.pdfnotes/captures/ar_demo.png)\n"))

    def test_front_matter_text_is_not_a_markdown_comment(self):
        doc = self.book("Front matter.pdf", "YAML examples")
        self.write(doc, "True book notes.")
        md = pdf_store.markdown_path(doc)
        original = md.read_text("utf-8").replace('title: "Front matter"', 'title: "Example token <!--"')
        md.write_text(original, "utf-8")
        notes = pdf_store._dispatch_rpc("notes_my_read", {"doc": doc["id"]})
        self.assertFalse(notes["markers_missing"])
        self.assertEqual(notes["my_notes"], "True book notes.")
