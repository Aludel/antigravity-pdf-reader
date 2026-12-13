"""Exercise brief writes through the public MCP entry point."""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import mcp_server
import pdf_project
import pdf_store


class TestBriefSections(unittest.TestCase):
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
        self.brief = pdf_project.project_dir_for(self.doc) / "BOOK_BRIEF.md"

    def write(self, title, content):
        return mcp_server.pdf_memory_write(doc=self.doc["id"], target="brief", title=title, content=content)

    def test_fenced_headings_are_not_targets_or_section_boundaries(self):
        for fence, inner_fence in (("~~~", "~~~~"), ("````", "```")):
            with self.subTest(fence=fence):
                # Longer opening fences cannot close on a shorter fence; a
                # marker with a nonblank info string isn't a close either.
                example = (
                    f"# Intro\n\n{fence}markdown\n{inner_fence}text\n## Plan\n"
                    f"sample\n{fence}\n\nManual notes outside the fence.\n\n"
                )
                preceding = example + "<!--\n## Plan\nComment sample.\n-->\n\n"
                following = "Details\n-------\n\nDo not change this section.\n"
                initial = preceding + f"## Plan\n\n{fence}md\n## Embedded\n{fence}\n\nold body\n\n" + following
                self.brief.write_text(initial, encoding="utf-8")
                self.assertTrue(self.write("Plan", "New plan.")["ok"])
                result = self.brief.read_text("utf-8")
                self.assertTrue(result.startswith(preceding))
                self.assertTrue(result.endswith(following))
                self.assertIn("New plan.", result)
                self.assertNotIn("old body", result)
                self.assertNotIn("## Embedded", result)

    def test_code_sample_without_matching_target_is_preserved(self):
        source = "# Intro\n\n```markdown\n## Syntax\nexample\n```\n\nUser text.\n"
        self.brief.write_text(source, encoding="utf-8")
        self.assertTrue(self.write("Syntax", "Actual section.")["ok"])
        self.assertTrue(self.brief.read_text("utf-8").startswith(source + "\n## Syntax\n"))

    def test_duplicate_headings_and_unclosed_fences_never_replace(self):
        for source, body, error in (
            ("## Plan\n\nFirst.\n\n## Plan ###\n\nSecond.\n", "Update.", "more than one section"),
            ("## Plan\n\n````html\n```\n## Example\n", "Update.", "Close the Markdown"),
            ("## Plan\n\nOriginal.\n", "~~~\nUpdate.", "Close the Markdown"),
        ):
            with self.subTest(error=error, source=source):
                self.brief.write_text(source, encoding="utf-8")
                with self.assertRaisesRegex(pdf_store.PdfError, error):
                    self.write("Plan", body)
                self.assertEqual(self.brief.read_text("utf-8"), source)

    def test_template_preserves_user_text_added_to_uninitialized_overview(self):
        source = self.brief.read_text("utf-8") + "\nHandwritten overview paragraph.\n"
        self.brief.write_text(source, encoding="utf-8")
        self.assertTrue(self.write("New section", "New notes.")["ok"])
        result = self.brief.read_text("utf-8")
        self.assertIn("Handwritten overview paragraph.", result)
        self.assertIn("## Overview & Reading Plan", result)
        self.assertIn("## New section", result)
        self.assertNotIn(pdf_project.BRIEF_TEMPLATE_MARKER, result)
