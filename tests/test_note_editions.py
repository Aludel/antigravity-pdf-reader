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

    def test_markdown_ownership_accepts_comments_and_legacy_omissions(self):
        doc = self.book("Ownership.pdf", "Ownership example")
        did = doc["id"]
        md = pdf_store.markdown_path(doc)
        body = f"{pdf_store.USER_START}\nKeep this note.\n{pdf_store.USER_END}\n"
        for header in (
            "",
            "---\ntitle: Ordinary legacy notes\n---\n",
            "---\n---\n",
            f'\ufeff---\n"doc_id" : "{did.upper()}" # file editor note\n'
            f"source_fp: '{doc['fp']}' # original checksum\n...\n",
            f"---\ndoc_id: {did} # unquoted\nsource_fp: {doc['fp']}\n"
            "other_metadata:\n  doc_id: a description, not the owner\n---\n",
        ):
            with self.subTest(header=header):
                md.write_bytes((header + body).replace("\n", "\r\n").encode("utf-8"))
                read = pdf_store._dispatch_rpc("notes_my_read", {"doc": did})
                self.assertEqual(read["my_notes"], "Keep this note.")
                self.assertEqual(mcp_server.pdf_notes(doc=did)["notes_markdown"], str(md))

    def test_markdown_ownership_conflicts_leave_editor_and_exports_blocked(self):
        doc = self.book("Owner.pdf", "One book")
        other = self.book("Other.pdf", "Another book")
        did = doc["id"]
        md = pdf_store.markdown_path(doc)
        body = f"{pdf_store.USER_START}\nNotes awaiting review.\n{pdf_store.USER_END}\n"
        cases = (
            (f"doc_id: {other['id']} # from the other notebook", "belongs to another PDF"),
            (f"'source_fp': \"{other['fp']}\" # annotated manually", "belongs to another PDF"),
            ("doc_id: unknown # imported from a text editor", "ownership metadata is malformed"),
            ("source_fp: []", "ownership metadata is malformed"),
            (f'doc_id: "{did}\'', "ownership metadata is malformed"),
            (f"doc_id: {did}\n  continued value", "ownership metadata is malformed"),
            (f"doc_id: {did}\ndoc_id: {did}", "ownership metadata is malformed"),
        )
        for metadata, error in cases:
            with self.subTest(metadata=metadata):
                md.write_text(f"---\n{metadata}\n---\n\n{body}", "utf-8")
                before = md.read_bytes()
                self.assertIsNone(mcp_server.pdf_notes(doc=did)["notes_markdown"])
                with self.assertRaisesRegex(pdf_store.PdfError, error):
                    pdf_store._dispatch_rpc("notes_my_read", {"doc": did})
                with self.assertRaisesRegex(pdf_store.PdfError, error):
                    pdf_store._dispatch_rpc("notes_my_write", {
                        "doc": did, "my_notes": "Unrelated edit.",
                        "base_my_notes_version": pdf_store.my_notes_version(""),
                    })
                with self.assertRaisesRegex(pdf_store.PdfError, error):
                    mcp_server.pdf_export_notes(doc=did, format="annotated_pdf",
                                                 include_book_notes=True, open_in="none")
                self.assertEqual(md.read_bytes(), before)

        # The fast path and the full-read path must both reject an incomplete
        # ownership header instead of assuming the fields are absent.
        md.write_text("---\ntitle: " + "a" * 70_000 + "\n---\n" + body, "utf-8")
        self.assertIsNone(mcp_server.pdf_notes(doc=did)["notes_markdown"])
        with self.assertRaisesRegex(pdf_store.PdfError, "incomplete or too large"):
            pdf_store._dispatch_rpc("notes_my_read", {"doc": did})
