#!/usr/bin/env python3
"""End-to-end and static-safety test suite for `pdf_reader_mcp` (`server/mcp_server.py`).

Exercises all 11 declared MCP tools:
  - pdf_current
  - pdf_open
  - pdf_read
  - pdf_search
  - pdf_outline
  - pdf_page_image
  - pdf_notes
  - pdf_add_note
  - pdf_edit_note
  - pdf_save_answer
  - pdf_export_notes
"""

from __future__ import annotations

import ast
import asyncio
import hashlib
import http.client
import importlib
import json
import os
import re
import signal
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVER_PATH = REPO_ROOT / "server" / "mcp_server.py"
if str(REPO_ROOT / "server") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "server"))

ALL_TOOL_NAMES = (
    "pdf_current",
    "pdf_open",
    "pdf_read",
    "pdf_search",
    "pdf_outline",
    "pdf_page_image",
    "pdf_notes",
    "pdf_add_note",
    "pdf_edit_note",
    "pdf_save_answer",
    "pdf_export_notes",
)

READ_ONLY_TOOLS = {
    "pdf_current",
    "pdf_read",
    "pdf_search",
    "pdf_outline",
    "pdf_page_image",
    "pdf_notes",
}

DESTRUCTIVE_TOOLS = {
    "pdf_edit_note",
    "pdf_save_answer",
    "pdf_export_notes",
}


def _build_sample_pdf(dest: Path) -> Path:
    """Generate a valid 2-page PDF with text and bookmarks using PyMuPDF."""
    import pymupdf

    doc = pymupdf.open()
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((72, 100), "Chapter 1: Attention Is All You Need", fontsize=16)
    p1.insert_text((72, 140), "Scaled dot-product attention computes softmax(QK^T / sqrt(d_k))V.", fontsize=11)
    p1.insert_text((72, 165), "Self-atten-\ntion connects all positions in constant sequential steps.", fontsize=11)

    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((72, 100), "Chapter 2: Multi-Head Representation", fontsize=16)
    p2.insert_text((72, 140), "Multi-head projections allow joint focus across subspaces.", fontsize=11)

    doc.set_metadata({"title": "Transformer Notes", "author": "Aludel", "subject": "Deep Learning"})
    doc.set_toc([[1, "Chapter 1: Attention Is All You Need", 1], [1, "Chapter 2: Multi-Head Representation", 2]])
    doc.save(str(dest))
    doc.close()
    return dest


class TestMcpStaticSafety(unittest.TestCase):
    """Verify AST-level tool annotations, zero outbound HTTP, and read-only handler purity."""

    def setUp(self) -> None:
        self.source = SERVER_PATH.read_text("utf-8")
        self.tree = ast.parse(self.source, filename=str(SERVER_PATH))

    def test_all_11_tools_declare_four_boolean_hints(self) -> None:
        found: dict[str, dict[str, bool]] = {}
        for node in self.tree.body:
            if not isinstance(node, ast.FunctionDef):
                continue
            for dec in node.decorator_list:
                if (
                    isinstance(dec, ast.Call)
                    and isinstance(dec.func, ast.Attribute)
                    and dec.func.attr == "tool"
                ):
                    hints: dict[str, bool] = {}
                    for kw in dec.keywords:
                        if kw.arg == "annotations" and isinstance(kw.value, ast.Dict):
                            for k_node, v_node in zip(kw.value.keys, kw.value.values):
                                if isinstance(k_node, ast.Constant) and isinstance(v_node, ast.Constant) and isinstance(v_node.value, bool):
                                    hints[str(k_node.value)] = v_node.value
                    found[node.name] = hints

        self.assertEqual(set(found.keys()), set(ALL_TOOL_NAMES))
        required_keys = {"readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"}
        for name, hints in found.items():
            self.assertEqual(set(hints.keys()), required_keys, f"{name} missing hints: {required_keys - set(hints.keys())}")
            self.assertIs(hints["readOnlyHint"], name in READ_ONLY_TOOLS, f"readOnlyHint mismatch on {name}")
            self.assertIs(hints["destructiveHint"], name in DESTRUCTIVE_TOOLS, f"destructiveHint mismatch on {name}")
            self.assertFalse(hints["openWorldHint"], f"openWorldHint must be False on local tool {name}")

    def test_read_only_tool_call_graphs_have_no_writes_deletes_or_subprocesses(self) -> None:
        funcs: dict[str, ast.FunctionDef] = {
            n.name: n for n in self.tree.body if isinstance(n, ast.FunctionDef)
        }
        forbidden_attrs = {
            "write_text",
            "write_bytes",
            "unlink",
            "rmdir",
            "mkdir",
            "Popen",
            "urlopen",
        }
        forbidden_qualified = {
            ("os", "replace"),
            ("os", "remove"),
            ("os", "unlink"),
            ("os", "mkdir"),
            ("os", "makedirs"),
            ("os", "rmdir"),
            ("os", "startfile"),
            ("subprocess", "run"),
            ("subprocess", "Popen"),
            ("shutil", "rmtree"),
            ("shutil", "move"),
        }
        forbidden_helpers = {
            "write_text_atomic",
            "write_json_atomic",
            "save_library",
            "save_items",
            "write_markdown",
            "register_doc",
            "append_item",
            "modify_item",
            "delete_item",
            "ensure_standalone_reader",
            "_open_target",
        }

        def reachable_calls(root_name: str) -> tuple[set[str], set[str], set[tuple[str, str]]]:
            seen_funcs: set[str] = set()
            attrs: set[str] = set()
            qualified: set[tuple[str, str]] = set()
            stack = [root_name]
            while stack:
                cur = stack.pop()
                if cur in seen_funcs or cur not in funcs:
                    continue
                seen_funcs.add(cur)
                for sub in ast.walk(funcs[cur]):
                    if isinstance(sub, ast.Call):
                        if isinstance(sub.func, ast.Name):
                            callee = sub.func.id
                            if callee in funcs and callee not in seen_funcs:
                                stack.append(callee)
                        elif isinstance(sub.func, ast.Attribute):
                            attrs.add(sub.func.attr)
                            if isinstance(sub.func.value, ast.Name):
                                qualified.add((sub.func.value.id, sub.func.attr))
            return seen_funcs, attrs, qualified

        for tool_name in READ_ONLY_TOOLS:
            called_funcs, called_attrs, called_qual = reachable_calls(tool_name)
            self.assertFalse(
                called_funcs & forbidden_helpers,
                f"{tool_name} reaches mutating helper(s): {called_funcs & forbidden_helpers}",
            )
            self.assertFalse(
                called_attrs & forbidden_attrs,
                f"{tool_name} reaches mutating method(s): {called_attrs & forbidden_attrs}",
            )
            self.assertFalse(
                called_qual & forbidden_qualified,
                f"{tool_name} reaches mutating stdlib call(s): {called_qual & forbidden_qualified}",
            )

        for non_destructive_write in ("pdf_open", "pdf_add_note"):
            called_funcs, called_attrs, called_qual = reachable_calls(non_destructive_write)
            self.assertNotIn("delete_item", called_funcs)
            self.assertNotIn("modify_item", called_funcs)
            self.assertNotIn("unlink", called_attrs)
            self.assertNotIn(("os", "unlink"), called_qual)
            self.assertNotIn(("os", "remove"), called_qual)


class TestMcpEndToEnd(unittest.TestCase):
    """Run all 11 tools end-to-end against temporary notes/run directories."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.notes_dir = base / "notes"
        self.run_dir = base / "run"
        self.pdf_path = _build_sample_pdf(base / "attention-paper.pdf")

        os.environ["PDF_READER_NOTES_DIR"] = str(self.notes_dir)
        os.environ["PDF_READER_RUN_DIR"] = str(self.run_dir)
        os.environ["PDF_READER_HOST"] = "antigravity"
        os.environ["PDF_READER_RATE_LIMIT"] = "500"

        import mcp_server

        self.srv = importlib.reload(mcp_server)

    def test_incremental_copy_and_legacy_notes(self) -> None:
        import pymupdf

        with pymupdf.open(self.pdf_path) as pdf:
            pdf.embfile_add("padding", os.urandom(300000))
            pdf.saveIncr()
        original = self.pdf_path.read_bytes()
        legacy_id = hashlib.sha1(original[:262144]).hexdigest()[:12]
        doc = self.srv.register_doc(str(self.pdf_path))
        doc.update(id=legacy_id, fp=legacy_id)
        self.srv.save_library({"docs": {legacy_id: doc}})
        self.srv.pdf_add_note(doc=legacy_id, page=1, comment="original only")

        copy = self.pdf_path.with_name("revision.pdf")
        copy.write_bytes(original)
        with pymupdf.open(copy) as pdf:
            pdf.new_page()
            pdf.saveIncr()
        self.assertIn("=== Page 3 ===", self.srv.pdf_read(doc=str(copy), pages="3"))
        revision = self.srv.pdf_open(str(copy))
        self.assertNotEqual(revision["doc_id"], legacy_id)
        self.assertEqual(revision["notes"], 0)
        reopened = self.srv.pdf_open(str(self.pdf_path))
        self.assertEqual(reopened["doc_id"], legacy_id)
        self.assertEqual(reopened["notes"], 1)
        self.assertEqual(self.srv.get_doc(legacy_id)["fp"], hashlib.sha256(original).hexdigest())

    def test_page_count_after_in_place_edits(self) -> None:
        import pymupdf

        path = str(self.pdf_path)
        doc_id = self.srv.pdf_open(path)["doc_id"]
        with pymupdf.open(path) as pdf:
            pdf.new_page().insert_text((72, 72), "New page")
            pdf.saveIncr()
        self.assertIn("New page", self.srv.pdf_read(doc=doc_id, pages="3"))
        self.assertEqual(self.srv.pdf_open(path, page=3)["page"], 3)
        with pymupdf.open(path) as pdf:
            pdf.delete_page(2)
            pdf.saveIncr()
        self.assertEqual(self.srv.pdf_open(path, page=3)["page"], 2)
        self.assertEqual(self.srv.get_doc(doc_id)["pages"], 2)

    def test_content_cache_and_page_bounds(self) -> None:
        import pymupdf

        path = self.pdf_path
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((72, 72), "Alpha")
            path.write_bytes(pdf.tobytes(deflate=False))
        doc = self.srv.register_doc(str(path))
        stat = path.stat()
        pages = self.srv.page_texts_readonly(doc)
        self.assertIn("Alpha", pages[0])
        self.srv.write_json_atomic(self.srv.CACHE_DIR / (doc["id"] + ".json"), {
            "fp": doc["fp"], "size": stat.st_size, "mtime_ns": stat.st_mtime_ns,
            "pages": pages, "engine": self.srv._engine(),
        })
        raw = path.read_bytes()
        before = b"Alpha".hex().encode()
        self.assertIn(before, raw.lower())
        path.write_bytes(re.sub(before, b"Bravo".hex().encode(), raw, flags=re.I))
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        self.assertIn("Bravo", self.srv.page_texts_readonly(doc)[0])
        self.assertIn("Bravo", self.srv.pdf_read(doc=doc["id"], pages="1"))
        self.srv.write_json_atomic(self.srv.STATE_FILE, {"doc_id": doc["id"], "page": 9})
        rendered = self.srv.pdf_page_image(doc=doc["id"])
        self.assertIn("page 1 rendered", rendered[0] if isinstance(rendered, list) else rendered)
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_page_image(doc=doc["id"], page=9)

    def test_zero_page_count_and_count_failure(self) -> None:
        doc = self.srv.register_doc(str(self.pdf_path))
        self.srv._page_count_and_sync(doc)
        with patch.object(self.srv, "_open_fitz", side_effect=ValueError("invalid")):
            with self.assertRaises(self.srv.PdfError):
                self.srv._page_count_and_sync(doc)
        self.assertEqual(self.srv.get_doc(doc["id"])["pages"], 2)
        with patch.object(self.srv, "_page_count_readonly", return_value=0):
            self.srv._page_count_and_sync(doc)
        self.assertEqual(self.srv.get_doc(doc["id"])["pages"], 0)

    def test_standalone_origin_and_shared_document_identity(self) -> None:
        url = self.srv.ensure_standalone_reader()
        self.assertTrue(url)
        info = json.loads(self.srv.STANDALONE_FILE.read_text())
        self.addCleanup(os.kill, info["pid"], signal.SIGTERM)

        def request(path, headers, payload=None):
            conn = http.client.HTTPConnection("127.0.0.1", info["port"], timeout=5)
            try:
                body = json.dumps(payload) if payload is not None else None
                conn.request("POST" if body else "GET", path, body, headers)
                response = conn.getresponse()
                return response.status, response.read().decode()
            finally:
                conn.close()

        self.assertEqual(request("/preload.js", {"Host": "example.org"})[0], 403)
        status, js = request("/preload.js", {})
        self.assertEqual(status, 200)
        token = re.search(r"'x-pdf-reader-token': '([a-f0-9]+)'", js).group(1)
        headers = {"x-pdf-reader-token": token, "Origin": url}
        self.assertEqual(request("/api/library", {**headers, "Origin": "https://example.org"}, {})[0], 403)
        self.assertEqual(request("/api/library", {}, {})[0], 403)
        status, result = request("/api/open", headers, {"path": str(self.pdf_path)})
        self.assertEqual(status, 200)
        doc = json.loads(result)["doc"]
        digest = hashlib.sha256(self.pdf_path.read_bytes()).hexdigest()
        self.assertEqual(doc["fp"], digest)
        self.assertEqual(doc["id"], digest[:24])
        self.assertEqual(self.srv.pdf_open(str(self.pdf_path))["doc_id"], doc["id"])

        import pymupdf

        with pymupdf.open(self.pdf_path) as pdf:
            pdf.new_page()
            pdf.saveIncr()
        status, result = request("/api/open", headers, {"doc": doc["id"]})
        self.assertEqual(status, 200)
        updated = json.loads(result)["doc"]
        self.assertEqual(updated["id"], doc["id"])
        self.assertNotEqual(updated["fp"], doc["fp"])
        self.assertEqual(updated["pages"], 0)
        self.assertIsNone(self.srv.save_doc_page_count(doc["id"], 2, digest))

        def post(route, **fields):
            status, body = request("/api/" + route, headers, {"doc": doc["id"], **fields})
            self.assertEqual(status, 200)
            return json.loads(body)

        self.assertFalse(post("doc/meta", fp=digest, pages=2)["ok"])
        self.assertTrue(post("doc/meta", fp=updated["fp"], pages=3)["ok"])
        note = self.srv.pdf_add_note(doc=doc["id"], page=1, quote="Attention")
        geometry = {"id": note["note_id"], "rects": [[0.1, 0.1, 0.3, 0.1]]}
        self.assertFalse(post("annot/anchor", fp=digest, **geometry)["ok"])
        self.assertTrue(post("annot/anchor", fp=updated["fp"], **geometry)["ok"])
        self.assertEqual(self.srv.load_items(doc["id"])[0]["anchor_fp"], updated["fp"])

        # The stable ID now differs from the new content hash.
        self.assertTrue(post("forget")["ok"])
        self.assertIsNone(self.srv.get_doc(doc["id"]))
        restored = self.srv.pdf_open(str(self.pdf_path))
        self.assertEqual(restored["doc_id"], doc["id"])
        self.assertEqual(restored["notes"], 1)
        self.assertTrue(post("forget")["ok"])
        reopened = post("open", path=str(self.pdf_path))["doc"]
        self.assertEqual(reopened["id"], doc["id"])
        self.assertEqual(reopened["counts"]["highlights"], 1)

    def test_fastmcp_runtime_tool_annotations(self) -> None:
        if not self.srv.FastMCP:
            self.skipTest("mcp package not installed")
        tools = asyncio.run(self.srv.mcp.list_tools())
        by_name = {t.name: t for t in tools}
        self.assertEqual(set(by_name.keys()), set(ALL_TOOL_NAMES))
        for name, tool in by_name.items():
            ann = tool.annotations
            self.assertIsNotNone(ann, f"{name} missing runtime ToolAnnotations")
            self.assertIsInstance(ann.readOnlyHint, bool)
            self.assertIsInstance(ann.destructiveHint, bool)
            self.assertIsInstance(ann.idempotentHint, bool)
            self.assertIsInstance(ann.openWorldHint, bool)

    def test_read_only_tools_leave_zero_files_on_disk(self) -> None:
        cur0 = self.srv.pdf_current()
        self.assertIsNone(cur0["doc"])

        outline = self.srv.pdf_outline(doc=str(self.pdf_path))
        self.assertEqual(outline["pages"], 2)
        self.assertEqual(outline["metadata"].get("title"), "Transformer Notes")
        self.assertEqual(len(outline["toc"]), 2)

        text = self.srv.pdf_read(pages="1-2", doc=str(self.pdf_path))
        self.assertIn("=== Page 1 ===", text)
        self.assertIn("Attention Is All You Need", text)
        self.assertIn("=== Page 2 ===", text)

        hits = self.srv.pdf_search(query="self attention", doc=str(self.pdf_path))
        self.assertGreaterEqual(hits["total_hits"], 1)
        self.assertEqual(hits["hits"][0]["page"], 1)

        fallback_hits = self.srv.pdf_search(query="Chapter subspaces", doc=str(self.pdf_path))
        self.assertEqual(fallback_hits["total_hits"], 0)
        self.assertIn(2, fallback_hits.get("pages_with_all_words", []))

        rendered = self.srv.pdf_page_image(page=1, doc=str(self.pdf_path), dpi=90)
        if isinstance(rendered, list):
            self.assertIn("page 1 rendered", rendered[0])
            self.assertTrue(rendered[1].data.startswith(b"\x89PNG\r\n\x1a\n"))
        else:
            self.assertIn("page 1 rendered", rendered)

        notes = self.srv.pdf_notes(doc=str(self.pdf_path))
        self.assertEqual(notes["items"], [])

        # Confirm zero side-effect files were created in notes_dir or run_dir!
        self.assertFalse(self.notes_dir.exists(), "Read-only tools must not create NOTES_DIR")
        self.assertFalse(self.run_dir.exists(), "Read-only tools must not create RUN_DIR")

    def test_full_lifecycle_all_write_and_note_tools(self) -> None:
        opened = self.srv.pdf_open(path=str(self.pdf_path), page=2, launch_browser=False)
        doc_id = opened["doc_id"]
        self.assertEqual(opened["pages"], 2)
        self.assertEqual(opened["page"], 2)
        self.assertIn("sidecar://pdf-reader/reader/", opened["link"])

        # Simulate active state + pending_qa from standalone/sidecar reader
        qa_id = "qa_20261202_110000_abcd"
        self.srv.save_items(
            doc_id,
            [
                self.srv.sanitize_item(
                    {
                        "id": qa_id,
                        "kind": "qa",
                        "page": 1,
                        "quote": "softmax(QK^T / sqrt(d_k))V",
                        "question": "Why divide by sqrt(d_k)?",
                        "answer_status": "pending",
                    }
                )
            ],
        )
        self.srv.write_json_atomic(
            self.srv.STATE_FILE,
            {
                "mode": "sidecar",
                "doc_id": doc_id,
                "page": 1,
                "visible_pages": [1, 2],
                "updated_at": self.srv.local_iso(),
                "pending_qa": {"qa_id": qa_id, "doc_id": doc_id, "page": 1},
            },
        )

        cur = self.srv.pdf_current()
        self.assertEqual(cur["doc"]["doc_id"], doc_id)
        self.assertEqual(cur["pending_qa"]["qa_id"], qa_id)

        # Add highlight and page note via pdf_add_note
        hl = self.srv.pdf_add_note(
            page=2,  # intentionally wrong page: auto-relocates to page 1!
            quote="Scaled dot-product attention computes",
            comment="Core formula",
            color="yellow",
            doc=doc_id,
        )
        self.assertTrue(hl["ok"])
        self.assertEqual(hl["page"], 1)
        self.assertIsNotNone(hl["warning"])

        nt = self.srv.pdf_add_note(
            page=2,
            comment="Review multi-head concat projection matrix W^O",
            doc=doc_id,
        )
        self.assertEqual(nt["kind"], "note")

        # Archive Q&A answer via pdf_save_answer
        saved_qa = self.srv.pdf_save_answer(
            answer="Dividing by $\\sqrt{d_k}$ prevents large dot products from saturating softmax.",
            qa_id=qa_id,
            doc=doc_id,
        )
        self.assertTrue(saved_qa["ok"])
        self.assertIsNone(self.srv.pdf_current()["pending_qa"])

        # List notes via pdf_notes
        listed = self.srv.pdf_notes(doc=doc_id)
        self.assertEqual(listed["counts"], {"highlights": 1, "notes": 1, "questions": 1})

        # Preserve handwritten My Notes section across pdf_export_notes
        md_file = Path(hl["notes_markdown"])
        md_text = md_file.read_text("utf-8")
        md_text = md_text.replace(
            f"{self.srv.USER_START}\n\n{self.srv.USER_END}",
            f"{self.srv.USER_START}\nHandwritten summary kept safe!\n{self.srv.USER_END}",
        )
        md_file.write_text(md_text, "utf-8")

        exported = self.srv.pdf_export_notes(doc=doc_id, open_in="none")
        self.assertTrue(exported["ok"])
        self.assertIn("Handwritten summary kept safe!", Path(exported["path"]).read_text("utf-8"))

        # Edit highlight color & comment via pdf_edit_note
        edited = self.srv.pdf_edit_note(note_id=hl["note_id"], comment="Updated comment", color="green", doc=doc_id)
        self.assertEqual(edited["note"]["color"], "green")
        self.assertEqual(edited["note"]["comment"], "Updated comment")

        # Clear handwritten section and delete all 3 items -> Markdown file cleanly unlinked
        clean_md = Path(exported["path"]).read_text("utf-8").replace("Handwritten summary kept safe!", "")
        Path(exported["path"]).write_text(clean_md, "utf-8")
        for item_id in (hl["note_id"], nt["note_id"], qa_id):
            res = self.srv.pdf_edit_note(note_id=item_id, delete=True, doc=doc_id)
            self.assertTrue(res["ok"])
        self.assertFalse(md_file.exists(), "Empty auto-generated Markdown file should be removed on final delete")

    def test_rate_limiter_blocks_excess_burst(self) -> None:
        self.srv._rate_bucket[0] = 2.0
        self.srv.pdf_current()
        self.srv.pdf_current()
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_current()


if __name__ == "__main__":
    unittest.main()
