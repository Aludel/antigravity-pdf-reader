#!/usr/bin/env python3
"""End-to-end and static-safety test suite for `pdf_reader_mcp` v2 (`server/mcp_server.py`).

Exercises all 14 declared MCP tools:
  1.  pdf_current
  2.  pdf_open
  3.  pdf_navigate
  4.  pdf_set_page_offset
  5.  pdf_read
  6.  pdf_search
  7.  pdf_outline
  8.  pdf_page_image
  9.  pdf_crop_image
  10. pdf_ocr
  11. pdf_notes
  12. pdf_add_note
  13. pdf_edit_note
  14. pdf_export_notes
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
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVER_DIR = REPO_ROOT / "server"
SERVER_PATH = SERVER_DIR / "mcp_server.py"
SERVER_MODULES = ("mcp_server", "pdf_store", "pdf_layout", "pdf_ocr_mac")
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

ALL_TOOL_NAMES = (
    "pdf_current",
    "pdf_open",
    "pdf_navigate",
    "pdf_set_page_offset",
    "pdf_read",
    "pdf_search",
    "pdf_outline",
    "pdf_page_image",
    "pdf_crop_image",
    "pdf_ocr",
    "pdf_notes",
    "pdf_add_note",
    "pdf_edit_note",
    "pdf_export_notes",
)

READ_ONLY_TOOLS = {
    "pdf_current",
    "pdf_read",
    "pdf_search",
    "pdf_outline",
    "pdf_page_image",
    "pdf_crop_image",
    "pdf_notes",
}

DESTRUCTIVE_TOOLS = {
    "pdf_edit_note",
    "pdf_export_notes",
}

NON_DESTRUCTIVE_WRITE_TOOLS = {
    "pdf_open",
    "pdf_navigate",
    "pdf_set_page_offset",
    "pdf_ocr",
    "pdf_add_note",
}

NON_IDEMPOTENT_TOOLS = {
    "pdf_add_note",
}


def _png_dimensions(data: bytes) -> tuple[int, int]:
    """Return (width, height) parsed from a valid PNG header."""
    assert data.startswith(b"\x89PNG\r\n\x1a\n"), "Not a PNG image"
    assert len(data) >= 24, "Truncated PNG header"
    return struct.unpack(">II", data[16:24])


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


def _build_two_column_pdf(dest: Path) -> Path:
    """Build a 5-page synthetic 2-column academic PDF with repeating header/footer and nested TOC."""
    import pymupdf

    doc = pymupdf.open()
    for i in range(1, 6):
        page = doc.new_page(width=595, height=842)
        # Repeating header inside top 8.5% (y < 71.5)
        page.insert_text((180, 35), f"Proceedings of ICML 2026 - Page {i}", fontsize=9)
        # Repeating footer inside bottom 8.5% (y > 770.4)
        page.insert_text((210, 815), f"Confidential Preprint {i}", fontsize=9)

        if i == 1:
            # Full-width spanning title (> 62% page width)
            page.insert_textbox(
                pymupdf.Rect(50, 95, 545, 145),
                "A Comprehensive Study on Dual-Column Academic Layout Extraction and Denoising",
                fontsize=14,
            )

        # Left column blocks (x1 <= 0.53 * 595 = 315)
        left_y_positions = [170, 290, 410, 530]
        for b_idx, y0 in enumerate(left_y_positions, start=1):
            page.insert_textbox(
                pymupdf.Rect(45, y0, 275, y0 + 95),
                (
                    f"LEFT_COL_P{i}_B{b_idx}: Left column paragraph {b_idx} on page {i}. "
                    f"This narrow left column explains rotary positional encoding and spectral normalization "
                    f"across sequential transformer layers in rigorous mathematical detail."
                ),
                fontsize=10,
            )

        # Right column blocks (x0 >= 0.47 * 595 = 279.6)
        right_y_positions = [170, 290, 410, 530]
        for b_idx, y0 in enumerate(right_y_positions, start=1):
            extra = (
                " Exact target phrase: quantum flash attention kernel."
                if (i == 3 and b_idx == 2)
                else ""
            )
            page.insert_textbox(
                pymupdf.Rect(315, y0, 550, y0 + 95),
                (
                    f"RIGHT_COL_P{i}_B{b_idx}: Right column paragraph {b_idx} on page {i}. "
                    f"This narrow right column analyzes empirical benchmark throughput and memory bandwidth "
                    f"for hardware-aware matrix tiling.{extra}"
                ),
                fontsize=10,
            )

    doc.set_metadata({"title": "Dual Column Benchmark Paper", "author": "Verifier"})
    doc.set_toc(
        [
            [1, "Section 1 Introduction", 1],
            [2, "1.1 Dual Column Theory", 2],
            [2, "1.2 Flash Attention Analysis", 3],
            [1, "Section 2 Experiments", 4],
        ]
    )
    doc.save(str(dest))
    doc.close()
    return dest


def _build_native_annot_pdf(dest: Path) -> Path:
    """Build a 2-page PDF containing native PyMuPDF Highlight, Text, and Square annotations."""
    import pymupdf

    doc = pymupdf.open()
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((72, 120), "Scaled dot-product attention is the core building block.", fontsize=12)
    quads = p1.search_for("Scaled dot-product attention")
    hl = p1.add_highlight_annot(quads)
    hl.set_colors(stroke=(1.0, 0.9, 0.0))
    hl.set_info(content="Native yellow highlight comment")
    hl.update()

    note = p1.add_text_annot((420, 120), "Native sticky note on page 1")
    note.update()

    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((72, 120), "Page 2 diagram area for native square annotation.", fontsize=12)
    sq = p2.add_rect_annot(pymupdf.Rect(68, 105, 360, 145))
    sq.set_colors(stroke=(0.2, 0.5, 1.0))
    sq.set_info(content="Native blue box on page 2")
    sq.update()

    doc.save(str(dest))
    doc.close()
    return dest


def _build_scanned_pdf(dest: Path) -> Path:
    """Build a 1-page image-only PDF (zero native text layer) with crisp rendered text for OCR."""
    import pymupdf

    src = pymupdf.open()
    sp = src.new_page(width=595, height=400)
    sp.insert_text((60, 140), "ATTENTION MECHANISM 2026", fontsize=28)
    sp.insert_text((60, 210), "SCANNED DOCUMENT OCR TEST", fontsize=22)
    pix = sp.get_pixmap(dpi=200)
    img_bytes = pix.tobytes("png")
    src.close()

    scanned = pymupdf.open()
    p = scanned.new_page(width=595, height=400)
    p.insert_image(p.rect, stream=img_bytes)
    scanned.save(str(dest))
    scanned.close()
    return dest


def _build_multi_module_ast() -> tuple[
    dict[str, ast.Module],
    dict[str, dict[str, ast.AST]],
    dict[str, dict[str, list[ast.AST]]],
    dict[str, dict[str, str]],
    dict[str, dict[str, tuple[str, str]]],
]:
    """Parse all server Python modules and build call-graph lookup tables."""
    trees: dict[str, ast.Module] = {}
    mod_funcs: dict[str, dict[str, ast.AST]] = {}
    mod_classes: dict[str, dict[str, list[ast.AST]]] = {}
    mod_import_aliases: dict[str, dict[str, str]] = {}
    mod_from_imports: dict[str, dict[str, tuple[str, str]]] = {}

    for mod_name in SERVER_MODULES:
        path = SERVER_DIR / f"{mod_name}.py"
        if not path.exists():
            continue
        tree = ast.parse(path.read_text("utf-8"), filename=str(path))
        trees[mod_name] = tree
        funcs: dict[str, ast.AST] = {}
        classes: dict[str, list[ast.AST]] = {}
        imp_aliases: dict[str, str] = {}
        from_imps: dict[str, tuple[str, str]] = {}

        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                funcs[node.name] = node
            elif isinstance(node, ast.ClassDef):
                methods = [
                    n for n in node.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                ]
                classes[node.name] = methods
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    imp_aliases[alias.asname or alias.name.split(".")[0]] = alias.name
            elif isinstance(node, ast.ImportFrom) and node.module:
                for alias in node.names:
                    if alias.name == "*":
                        from_imps[f"*:{node.module}"] = (node.module, "*")
                    else:
                        from_imps[alias.asname or alias.name] = (node.module, alias.name)

        mod_funcs[mod_name] = funcs
        mod_classes[mod_name] = classes
        mod_import_aliases[mod_name] = imp_aliases
        mod_from_imports[mod_name] = from_imps

    return trees, mod_funcs, mod_classes, mod_import_aliases, mod_from_imports


class TestMcpStaticSafety(unittest.TestCase):
    """Verify AST-level tool annotations, stdlib-only store, and cross-module handler purity."""

    def setUp(self) -> None:
        self.source = SERVER_PATH.read_text("utf-8")
        self.tree = ast.parse(self.source, filename=str(SERVER_PATH))

    def test_all_14_tools_declare_four_boolean_hints(self) -> None:
        found: dict[str, dict[str, bool]] = {}
        for node in self.tree.body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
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
                                if (
                                    isinstance(k_node, ast.Constant)
                                    and isinstance(v_node, ast.Constant)
                                    and isinstance(v_node.value, bool)
                                ):
                                    hints[str(k_node.value)] = v_node.value
                    found[node.name] = hints

        self.assertEqual(set(found.keys()), set(ALL_TOOL_NAMES))
        required_keys = {"readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"}
        for name, hints in found.items():
            self.assertEqual(
                set(hints.keys()),
                required_keys,
                f"{name} missing hints: {required_keys - set(hints.keys())}",
            )
            self.assertIs(hints["readOnlyHint"], name in READ_ONLY_TOOLS, f"readOnlyHint mismatch on {name}")
            self.assertIs(hints["destructiveHint"], name in DESTRUCTIVE_TOOLS, f"destructiveHint mismatch on {name}")
            self.assertIs(
                hints["idempotentHint"],
                name not in NON_IDEMPOTENT_TOOLS,
                f"idempotentHint mismatch on {name}",
            )
            self.assertFalse(hints["openWorldHint"], f"openWorldHint must be False on local tool {name}")

    def test_pdf_store_top_level_imports_are_stdlib_only(self) -> None:
        store_path = SERVER_DIR / "pdf_store.py"
        self.assertTrue(store_path.exists(), "server/pdf_store.py must exist")
        store_tree = ast.parse(store_path.read_text("utf-8"), filename=str(store_path))
        forbidden_top_level = {"mcp", "pydantic", "pymupdf", "fitz", "pdf_layout", "pdf_ocr_mac"}
        for node in store_tree.body:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    self.assertNotIn(
                        top,
                        forbidden_top_level,
                        f"pdf_store.py must not import {top} at top level",
                    )
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                self.assertNotIn(
                    top,
                    forbidden_top_level,
                    f"pdf_store.py must not import from {top} at top level",
                )

    def test_read_only_and_non_destructive_call_graphs_across_server_modules(self) -> None:
        trees, mod_funcs, mod_classes, mod_import_aliases, mod_from_imports = _build_multi_module_ast()
        for mod_name in SERVER_MODULES:
            self.assertIn(mod_name, trees, f"Expected server/{mod_name}.py to exist")

        forbidden_attrs = {
            "write_text",
            "write_bytes",
            "unlink",
            "rmdir",
            "mkdir",
            "Popen",
            "urlopen",
            "save",
            "saveIncr",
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
            ("subprocess", "check_output"),
            ("subprocess", "check_call"),
            ("shutil", "rmtree"),
            ("shutil", "move"),
        }
        forbidden_helpers = {
            "FileLock",
            "write_text_atomic",
            "write_json_atomic",
            "write_bytes_atomic",
            "save_library",
            "save_items",
            "write_markdown",
            "register_doc",
            "update_doc",
            "forget_doc",
            "append_item",
            "upsert_item",
            "modify_item",
            "delete_item",
            "save_anchor",
            "save_capture_png",
            "save_upload",
            "export_annotated_pdf",
            "ocr_pages",
            "ensure_standalone_reader",
            "_open_target",
        }

        def reachable_calls(root_tool: str) -> tuple[set[str], set[str], set[tuple[str, str]]]:
            seen_nodes: set[tuple[str, str]] = set()
            reached_names: set[str] = set()
            attrs: set[str] = set()
            qualified: set[tuple[str, str]] = set()
            stack: list[tuple[str, str, ast.AST]] = []

            root_node = mod_funcs["mcp_server"].get(root_tool)
            if root_node is not None:
                stack.append(("mcp_server", root_tool, root_node))

            def enqueue_symbol(target_mod: str, target_name: str) -> None:
                reached_names.add(target_name)
                if target_mod not in trees:
                    return
                if target_name in mod_funcs[target_mod]:
                    key = (target_mod, target_name)
                    if key not in seen_nodes:
                        stack.append((target_mod, target_name, mod_funcs[target_mod][target_name]))
                elif target_name in mod_classes[target_mod]:
                    for meth in mod_classes[target_mod][target_name]:
                        mkey = (target_mod, f"{target_name}.{meth.name}")
                        if mkey not in seen_nodes:
                            stack.append((target_mod, f"{target_name}.{meth.name}", meth))

            while stack:
                cur_mod, cur_name, cur_ast = stack.pop()
                key = (cur_mod, cur_name)
                if key in seen_nodes:
                    continue
                seen_nodes.add(key)
                reached_names.add(cur_name.split(".")[-1])

                # Collect module-level + function-local imports
                local_aliases = dict(mod_import_aliases.get(cur_mod, {}))
                local_from = dict(mod_from_imports.get(cur_mod, {}))
                for sub in ast.walk(cur_ast):
                    if isinstance(sub, ast.Import):
                        for alias in sub.names:
                            local_aliases[alias.asname or alias.name.split(".")[0]] = alias.name
                    elif isinstance(sub, ast.ImportFrom) and sub.module:
                        for alias in sub.names:
                            if alias.name != "*":
                                local_from[alias.asname or alias.name] = (sub.module, alias.name)

                star_mods = [
                    m for k, (m, sym) in local_from.items() if sym == "*" and m in trees
                ]

                for sub in ast.walk(cur_ast):
                    if not isinstance(sub, ast.Call):
                        continue
                    if isinstance(sub.func, ast.Name):
                        callee = sub.func.id
                        reached_names.add(callee)
                        if callee in local_from:
                            tmod, tsym = local_from[callee]
                            if tmod in trees:
                                enqueue_symbol(tmod, tsym)
                            else:
                                qualified.add((tmod.split(".")[0], tsym))
                        elif callee in mod_funcs.get(cur_mod, {}) or callee in mod_classes.get(cur_mod, {}):
                            enqueue_symbol(cur_mod, callee)
                        else:
                            for sm in star_mods:
                                if callee in mod_funcs.get(sm, {}) or callee in mod_classes.get(sm, {}):
                                    enqueue_symbol(sm, callee)
                    elif isinstance(sub.func, ast.Attribute):
                        attr = sub.func.attr
                        attrs.add(attr)
                        if isinstance(sub.func.value, ast.Name):
                            base = sub.func.value.id
                            real_mod = local_aliases.get(base, base)
                            qualified.add((real_mod.split(".")[0], attr))
                            if real_mod in trees:
                                enqueue_symbol(real_mod, attr)
                            elif base in trees:
                                enqueue_symbol(base, attr)

            return reached_names, attrs, qualified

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

        for non_destructive_write in NON_DESTRUCTIVE_WRITE_TOOLS:
            called_funcs, called_attrs, called_qual = reachable_calls(non_destructive_write)
            self.assertNotIn("delete_item", called_funcs, f"{non_destructive_write} must not reach delete_item")
            self.assertNotIn("modify_item", called_funcs, f"{non_destructive_write} must not reach modify_item")
            self.assertNotIn("forget_doc", called_funcs, f"{non_destructive_write} must not reach forget_doc")
            self.assertNotIn("unlink", called_attrs, f"{non_destructive_write} must not call .unlink()")
            self.assertNotIn(("os", "unlink"), called_qual, f"{non_destructive_write} must not call os.unlink")
            self.assertNotIn(("os", "remove"), called_qual, f"{non_destructive_write} must not call os.remove")


class TestMcpEndToEnd(unittest.TestCase):
    """Run all 14 v2 tools end-to-end against temporary notes/run directories."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = Path(self._tmp.name)
        self.base = base
        self.notes_dir = base / "notes"
        self.run_dir = base / "run"
        self.pdf_path = _build_sample_pdf(base / "attention-paper.pdf")

        os.environ["PDF_READER_NOTES_DIR"] = str(self.notes_dir)
        os.environ["PDF_READER_RUN_DIR"] = str(self.run_dir)
        os.environ["PDF_READER_HOST"] = "antigravity"
        os.environ["PDF_READER_RATE_LIMIT"] = "500"

        import pdf_store
        import pdf_layout
        import pdf_ocr_mac
        import mcp_server

        self.store = importlib.reload(pdf_store)
        self.layout = importlib.reload(pdf_layout)
        self.ocr_mod = importlib.reload(pdf_ocr_mac)
        self.srv = importlib.reload(mcp_server)

    def _attr(self, name: str):
        if hasattr(self.srv, name):
            return getattr(self.srv, name)
        return getattr(self.store, name)

    def test_fastmcp_runtime_tool_annotations(self) -> None:
        if not self.srv.FastMCP:
            self.skipTest("mcp package not installed")
        tools = asyncio.run(self.srv.mcp.list_tools())
        by_name = {t.name: t for t in tools}
        self.assertEqual(set(by_name.keys()), set(ALL_TOOL_NAMES))
        for name, tool in by_name.items():
            ann = tool.annotations
            self.assertIsNotNone(ann, f"{name} missing runtime ToolAnnotations")
            self.assertIs(ann.readOnlyHint, name in READ_ONLY_TOOLS, f"runtime readOnlyHint mismatch on {name}")
            self.assertIs(ann.destructiveHint, name in DESTRUCTIVE_TOOLS, f"runtime destructiveHint mismatch on {name}")
            self.assertIs(
                ann.idempotentHint,
                name not in NON_IDEMPOTENT_TOOLS,
                f"runtime idempotentHint mismatch on {name}",
            )
            self.assertIs(ann.openWorldHint, False, f"runtime openWorldHint mismatch on {name}")

    def test_read_only_tools_leave_zero_files_on_disk(self) -> None:
        cur0 = self.srv.pdf_current()
        self.assertIsInstance(cur0, dict)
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

        rendered = self.srv.pdf_page_image(page=1, doc=str(self.pdf_path), dpi=90)
        if isinstance(rendered, list):
            self.assertIn("page 1", rendered[0].lower())
            self.assertTrue(rendered[1].data.startswith(b"\x89PNG\r\n\x1a\n"))
        else:
            self.assertIn("page 1", rendered.lower())

        cropped = self.srv.pdf_crop_image(
            bbox=[0.05, 0.08, 0.8, 0.2],
            page=1,
            doc=str(self.pdf_path),
            dpi=140,
        )
        if isinstance(cropped, list):
            w, h = _png_dimensions(cropped[1].data)
            self.assertGreater(w, 20)
            self.assertGreater(h, 20)
        else:
            self.assertIn("page 1", cropped.lower())

        notes = self.srv.pdf_notes(doc=str(self.pdf_path), include_native=True)
        self.assertEqual(notes["items"], [])

        # Confirm zero side-effect files or directories were created in notes_dir or run_dir!
        self.assertFalse(self.notes_dir.exists(), "Read-only tools must not create NOTES_DIR")
        self.assertFalse(self.run_dir.exists(), "Read-only tools must not create RUN_DIR")

    def test_dual_column_layout_reorder_and_header_footer_denoising(self) -> None:
        two_col_pdf = _build_two_column_pdf(self.base / "two-col.pdf")
        clean_text = self.srv.pdf_read(pages="1-5", doc=str(two_col_pdf), clean_layout=True, max_chars=50000)

        # Repeated header & footer must be denoised away
        self.assertNotIn("Proceedings of ICML 2026", clean_text)
        self.assertNotIn("Confidential Preprint", clean_text)

        # On every page, all left-column blocks must precede all right-column blocks
        for i in range(1, 6):
            left_last = clean_text.find(f"LEFT_COL_P{i}_B4")
            right_first = clean_text.find(f"RIGHT_COL_P{i}_B1")
            left_first = clean_text.find(f"LEFT_COL_P{i}_B1")
            right_last = clean_text.find(f"RIGHT_COL_P{i}_B4")
            self.assertGreater(left_first, -1, f"Missing LEFT_COL_P{i}_B1")
            self.assertGreater(left_last, left_first, f"Left blocks out of order on page {i}")
            self.assertGreater(right_first, left_last, f"Right column interleaved before left column on page {i}")
            self.assertGreater(right_last, right_first, f"Right blocks out of order on page {i}")

        # Raw mode (clean_layout=False) retains header/footer text
        raw_text = self.srv.pdf_read(pages="1", doc=str(two_col_pdf), clean_layout=False)
        self.assertIn("Proceedings of ICML 2026", raw_text)

    def test_book_page_offset_across_tools(self) -> None:
        two_col_pdf = _build_two_column_pdf(self.base / "textbook.pdf")
        opened = self.srv.pdf_open(path=str(two_col_pdf), page=1, launch_browser=False)
        doc_id = opened["doc_id"]

        # Physical page 3 corresponds to Book page 1 -> pdf_offset = 2
        res = self.srv.pdf_set_page_offset(pdf_page_for_book_page_1=3, doc=doc_id)
        self.assertEqual(res["pdf_offset"], 2)
        self.assertEqual(self._attr("get_doc")(doc_id)["pdf_offset"], 2)

        # pdf_read with use_book_pages=True: book pages 1-2 => physical pages 3-4
        text = self.srv.pdf_read(pages="1-2", doc=doc_id, use_book_pages=True)
        self.assertIn("=== Page 3 (Book p. 1) ===", text)
        self.assertIn("=== Page 4 (Book p. 2) ===", text)
        self.assertIn("LEFT_COL_P3_B1", text)
        self.assertIn("LEFT_COL_P4_B1", text)

        # pdf_open with use_book_page=True: book page 2 => physical page 4
        reopened = self.srv.pdf_open(path=str(two_col_pdf), page=2, use_book_page=True, launch_browser=False)
        self.assertEqual(reopened["page"], 4)

        # pdf_navigate with use_book_page=True: book page 3 => physical page 5
        nav = self.srv.pdf_navigate(page=3, use_book_page=True, doc=doc_id)
        self.assertEqual(nav["page"], 5)
        nav_req = json.loads((self.run_dir / "nav_request.json").read_text("utf-8"))
        self.assertEqual(nav_req["page"], 5)

        # pdf_page_image with use_book_page=True: book page 2 => physical page 4
        img = self.srv.pdf_page_image(page=2, doc=doc_id, dpi=90, use_book_page=True)
        caption = img[0] if isinstance(img, list) else img
        self.assertIn("4", caption)

        # pdf_crop_image with use_book_page=True: book page 2 => physical page 4
        crop = self.srv.pdf_crop_image(bbox=[0.1, 0.2, 0.4, 0.2], page=2, doc=doc_id, dpi=140, use_book_page=True)
        crop_cap = crop[0] if isinstance(crop, list) else crop
        self.assertIn("4", crop_cap)
        if isinstance(crop, list):
            w, h = _png_dimensions(crop[1].data)
            self.assertGreater(w, 10)
            self.assertGreater(h, 10)

        # pdf_add_note with use_book_page=True: book page 2 => physical page 4
        nt = self.srv.pdf_add_note(page=2, comment="Book page 2 note", use_book_page=True, doc=doc_id)
        self.assertEqual(nt["page"], 4)

        # Reset offset back to 0 by passing pdf_page_for_book_page_1=1
        reset = self.srv.pdf_set_page_offset(pdf_page_for_book_page_1=1, doc=doc_id)
        self.assertEqual(reset["pdf_offset"], 0)

    def test_pdf_crop_image_bounds_and_max_dimension(self) -> None:
        cropped = self.srv.pdf_crop_image(
            bbox=[0.1, 0.1, 0.4, 0.2],
            page=1,
            doc=str(self.pdf_path),
            dpi=200,
        )
        self.assertIsInstance(cropped, list)
        w, h = _png_dimensions(cropped[1].data)
        self.assertGreater(w, 50)
        self.assertGreater(h, 50)
        self.assertLessEqual(max(w, h), 2400)

        # High DPI full-page crop must clamp longest side <= 2400px
        clamped = self.srv.pdf_crop_image(
            bbox=[0.0, 0.0, 1.0, 1.0],
            page=1,
            doc=str(self.pdf_path),
            dpi=400,
        )
        self.assertIsInstance(clamped, list)
        cw, ch = _png_dimensions(clamped[1].data)
        self.assertLessEqual(max(cw, ch), 2400)

        # Invalid bbox raises PdfError
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_crop_image(bbox=[0.1, 0.1], page=1, doc=str(self.pdf_path))
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_crop_image(bbox=[0.5, 0.5, 0.0, 0.2], page=1, doc=str(self.pdf_path))

    def test_pdf_current_returns_inline_capture_image(self) -> None:
        opened = self.srv.pdf_open(path=str(self.pdf_path), page=1, launch_browser=False)
        doc_id = opened["doc_id"]

        # Create a real valid PNG via pdf_crop_image or PyMuPDF
        crop_res = self.srv.pdf_crop_image(bbox=[0.1, 0.1, 0.5, 0.2], page=1, doc=doc_id, dpi=120)
        png_bytes = crop_res[1].data
        capture_path = self.run_dir / "context_capture.png"
        capture_path.parent.mkdir(parents=True, exist_ok=True)
        capture_path.write_bytes(png_bytes)

        self._attr("write_json_atomic")(
            self._attr("STATE_FILE"),
            {
                "updated_at": self._attr("local_iso")(),
                "mode": "sidecar",
                "doc_id": doc_id,
                "page": 1,
                "book_page": "1",
                "pdf_offset": 0,
                "visible_pages": [1],
                "selection": None,
                "active_context": {
                    "kind": "area",
                    "doc_id": doc_id,
                    "page": 1,
                    "book_page": "1",
                    "quote": "",
                    "bbox": [0.1, 0.1, 0.5, 0.2],
                    "capture_path": str(capture_path),
                    "updated_at": self._attr("local_iso")(),
                },
            },
        )

        cur_with_img = self.srv.pdf_current(include_capture=True)
        if self.srv.Image is not None:
            self.assertIsInstance(cur_with_img, list)
            payload = json.loads(cur_with_img[0])
            self.assertEqual(payload["doc"]["doc_id"], doc_id)
            self.assertEqual(payload["active_context"]["kind"], "area")
            self.assertTrue(cur_with_img[1].data.startswith(b"\x89PNG\r\n\x1a\n"))

        cur_no_img = self.srv.pdf_current(include_capture=False)
        self.assertIsInstance(cur_no_img, dict)
        self.assertEqual(cur_no_img["active_context"]["kind"], "area")

        outside = self.pdf_path.with_name("outside.png")
        outside.write_bytes(png_bytes)
        capture_path.unlink()
        try:
            capture_path.symlink_to(outside)
        except (NotImplementedError, OSError) as exc:
            self.skipTest(f"Symlink unavailable: {exc}")
        self.assertIsInstance(self.srv.pdf_current(include_capture=True), dict)

    def test_file_lock_times_out_with_live_owner_and_recovers_after_exit(self) -> None:
        target = self.run_dir / "shared.json"
        script = (
            "import sys, time; from pathlib import Path; from pdf_store import FileLock; "
            "lock = FileLock(Path(sys.argv[1])); lock.__enter__(); "
            "print('locked', flush=True); time.sleep(60)"
        )
        with subprocess.Popen(
            [sys.executable, "-c", script, str(target)],
            cwd=SERVER_DIR,
            stdout=subprocess.PIPE,
            text=True,
        ) as holder:
            try:
                self.assertEqual(holder.stdout.readline().strip(), "locked")
                with self.assertRaisesRegex(self.srv.PdfError, "Timed out waiting for lock"):
                    with self.srv.FileLock(target, timeout=0.1):
                        self.fail("Acquired an active lock")
            finally:
                holder.kill()
                holder.wait(timeout=5)
        with self.srv.FileLock(target, timeout=0.1):
            self.assertTrue(target.with_suffix(".json.lockfile").exists())

    def test_capture_cleanup_preserves_files_when_references_cannot_be_read(self) -> None:
        store = self.srv.pdf_store
        capture = store.CAPTURES_DIR / "ar_example.png"
        capture.parent.mkdir(parents=True, exist_ok=True)
        capture.write_bytes(b"capture")
        state_file = store.STATE_FILE
        state_file.parent.mkdir(parents=True, exist_ok=True)
        broken_doc = store.doc_file("abcdef")
        broken_doc.parent.mkdir(parents=True, exist_ok=True)

        state_file.write_text("{", encoding="utf-8")
        with patch("sys.stderr") as stderr:
            self.assertEqual(store.cleanup_orphan_captures(min_age_seconds=0), 0)
            self.assertIn(str(state_file), stderr.write.call_args_list[0].args[0])
        self.assertTrue(capture.exists())

        store.write_json_atomic(state_file, {"active_context": {"capture_path": str(capture)}})
        self.assertEqual(store.cleanup_orphan_captures(min_age_seconds=0), 0)
        self.assertTrue(capture.exists())

        store.write_json_atomic(state_file, {})
        broken_doc.write_text("{", encoding="utf-8")
        with patch("sys.stderr") as stderr:
            self.assertEqual(store.cleanup_orphan_captures(min_age_seconds=0), 0)
            self.assertIn(str(broken_doc), stderr.write.call_args_list[0].args[0])
        self.assertTrue(capture.exists())

        broken_doc.unlink()
        self.assertEqual(store.cleanup_orphan_captures(min_age_seconds=0), 1)
        self.assertFalse(capture.exists())

    def test_pdf_navigate_writes_nav_request_cleanly(self) -> None:
        opened = self.srv.pdf_open(path=str(self.pdf_path), page=1, launch_browser=False)
        doc_id = opened["doc_id"]

        r1 = self.srv.pdf_navigate(
            page=2,
            quote="Multi-head projections",
            bbox=[0.1, 0.15, 0.7, 0.08],
            doc=doc_id,
        )
        self.assertTrue(r1["ok"])
        nav_path = self.run_dir / "nav_request.json"
        self.assertTrue(nav_path.exists())
        req1 = json.loads(nav_path.read_text("utf-8"))
        self.assertEqual(req1["doc_id"], doc_id)
        self.assertEqual(req1["page"], 2)
        self.assertEqual(req1["quote"], "Multi-head projections")
        self.assertEqual(req1["bbox"], [0.1, 0.15, 0.7, 0.08])
        self.assertTrue(req1.get("spotlight"))

        r2 = self.srv.pdf_navigate(page=1, doc=doc_id)
        self.assertTrue(r2["ok"])
        req2 = json.loads(nav_path.read_text("utf-8"))
        self.assertGreater(req2["seq"], req1["seq"])
        self.assertEqual(req2["page"], 1)

    def test_pdf_search_bm25_ranking_toc_section_and_multidoc(self) -> None:
        two_col_pdf = _build_two_column_pdf(self.base / "two-col-search.pdf")
        doc1 = self.srv.pdf_open(path=str(self.pdf_path), page=1, launch_browser=False)["doc_id"]
        doc2 = self.srv.pdf_open(path=str(two_col_pdf), page=1, launch_browser=False)["doc_id"]

        # Exact phrase on page 3 should rank #1 with nested TOC section path
        res = self.srv.pdf_search(query="quantum flash attention kernel", doc=doc2, scope="current")
        self.assertGreaterEqual(res["total_hits"], 1)
        top = res["hits"][0]
        self.assertEqual(top["page"], 3)
        self.assertGreater(top.get("score", 0), 0)
        self.assertIn("1.2 Flash Attention Analysis", top.get("section", ""))
        self.assertIn("Section 1 Introduction", top.get("section", ""))

        # Multi-doc scope="all" finds hits across both registered PDFs for shared term "attention"
        multi = self.srv.pdf_search(query="attention", scope="all", max_results=20)
        self.assertGreaterEqual(multi["total_hits"], 2)
        hit_docs = {h.get("doc_id") for h in multi["hits"]}
        self.assertIn(doc1, hit_docs)
        self.assertIn(doc2, hit_docs)

    def test_native_annotations_read_and_readonly_protection(self) -> None:
        native_pdf = _build_native_annot_pdf(self.base / "native-annots.pdf")
        doc_id = self.srv.pdf_open(path=str(native_pdf), page=1, launch_browser=False)["doc_id"]

        listed = self.srv.pdf_notes(doc=doc_id, include_native=True)
        native_items = [it for it in listed["items"] if it.get("source") == "pdf_native"]
        self.assertGreaterEqual(len(native_items), 3)
        self.assertTrue(all(str(it["note_id"]).startswith("pdf_p") for it in native_items))
        comments = " ".join(str(it.get("comment") or "") for it in native_items)
        self.assertIn("Native yellow highlight comment", comments)
        self.assertIn("Native sticky note on page 1", comments)
        self.assertIn("Native blue box on page 2", comments)

        listed_no_native = self.srv.pdf_notes(doc=doc_id, include_native=False)
        self.assertEqual(listed_no_native["items"], [])

        # pdf_edit_note must reject native pdf_* IDs on both edit and delete
        native_id = native_items[0]["note_id"]
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_edit_note(note_id=native_id, comment="Cannot edit native", doc=doc_id)
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_edit_note(note_id=native_id, delete=True, doc=doc_id)

    def test_area_note_capture_and_legacy_qa_compatibility(self) -> None:
        opened = self.srv.pdf_open(path=str(self.pdf_path), page=1, launch_browser=False)
        doc_id = opened["doc_id"]

        area = self.srv.pdf_add_note(
            page=1,
            bbox=[0.1, 0.14, 0.6, 0.12],
            comment="Core scaled dot-product equation",
            color="blue",
            doc=doc_id,
        )
        self.assertTrue(area["ok"])
        self.assertEqual(area["kind"], "area")
        self.assertTrue(area["note_id"].startswith("ar_"))

        items = self._attr("load_items")(doc_id)
        self.assertEqual(len(items), 1)
        ar_item = items[0]
        self.assertEqual(ar_item["kind"], "area")
        self.assertTrue(ar_item.get("image", "").startswith(".pdfnotes/captures/"))
        cap_file = self.notes_dir / ar_item["image"]
        self.assertTrue(cap_file.exists(), f"Expected area capture PNG at {cap_file}")
        w, h = _png_dimensions(cap_file.read_bytes())
        self.assertGreater(w, 20)
        self.assertGreater(h, 20)

        # Inject legacy kind="qa" item to verify v1 backward compatibility
        qa_id = "qa_20261202_110000_abcd"
        legacy_qa = self._attr("sanitize_item")(
            {
                "id": qa_id,
                "kind": "qa",
                "page": 2,
                "quote": "Multi-head projections",
                "question": "Why multiple heads?",
                "answer": "Each head attends to a distinct representation subspace.",
                "answer_status": "done",
            }
        )
        self._attr("save_items")(doc_id, items + [legacy_qa])

        # Preserve handwritten My Notes section across export
        md_file = Path(area["notes_markdown"])
        md_text = md_file.read_text("utf-8")
        self.assertIn(ar_item["image"], md_text)
        self.assertIn("Core scaled dot-product equation", md_text)

        md_text = md_text.replace(
            f"{self._attr('USER_START')}\n\n{self._attr('USER_END')}",
            f"{self._attr('USER_START')}\nHandwritten summary kept safe!\n{self._attr('USER_END')}",
        )
        md_file.write_text(md_text, "utf-8")

        exported = self.srv.pdf_export_notes(doc=doc_id, format="markdown", open_in="none")
        self.assertTrue(exported["ok"])
        synced_md = Path(exported["path"]).read_text("utf-8")
        self.assertIn("Handwritten summary kept safe!", synced_md)
        self.assertIn("Why multiple heads?", synced_md)
        self.assertIn("distinct representation subspace", synced_md)
        self.assertIn(ar_item["image"], synced_md)

        listed = self.srv.pdf_notes(doc=doc_id, include_native=False)
        kinds = {it["kind"] for it in listed["items"]}
        self.assertEqual(kinds, {"area", "qa"})

    def test_export_annotated_pdf_copy_and_source_protection(self) -> None:
        import pymupdf

        opened = self.srv.pdf_open(path=str(self.pdf_path), page=1, launch_browser=False)
        doc_id = opened["doc_id"]
        before_sha = hashlib.sha256(self.pdf_path.read_bytes()).hexdigest()

        self.srv.pdf_add_note(
            page=1,
            quote="Scaled dot-product attention",
            comment="Highlight comment",
            color="yellow",
            doc=doc_id,
        )
        self.srv.pdf_add_note(
            page=1,
            bbox=[0.1, 0.2, 0.5, 0.15],
            comment="Area crop comment",
            color="blue",
            doc=doc_id,
        )
        self.srv.pdf_add_note(
            page=2,
            comment="Page 2 summary note",
            doc=doc_id,
        )

        exported = self.srv.pdf_export_notes(doc=doc_id, format="annotated_pdf", open_in="none")
        self.assertTrue(exported["ok"])
        out_path = Path(exported["path"])
        self.assertTrue(out_path.exists())
        self.assertNotEqual(out_path.resolve(), self.pdf_path.resolve())

        # Source PDF must remain byte-for-byte identical
        after_sha = hashlib.sha256(self.pdf_path.read_bytes()).hexdigest()
        self.assertEqual(before_sha, after_sha)

        # Exported copy must be a valid PDF containing annotations
        with pymupdf.open(out_path) as pdf:
            self.assertEqual(len(pdf), 2)
            p1_annots = list(pdf[0].annots() or [])
            p2_annots = list(pdf[1].annots() or [])
            self.assertGreaterEqual(len(p1_annots), 2)
            self.assertGreaterEqual(len(p2_annots), 1)

        # Attempting to overwrite the source PDF must fail with PdfError
        with self.assertRaises(self.srv.PdfError):
            self.srv.pdf_export_notes(
                doc=doc_id,
                format="annotated_pdf",
                output_path=str(self.pdf_path),
                open_in="none",
            )

    def test_pdf_ocr_non_macos_graceful_error_and_macos_smoke(self) -> None:
        scanned_pdf = _build_scanned_pdf(self.base / "scanned.pdf")
        doc_id = self.srv.pdf_open(path=str(scanned_pdf), page=1, launch_browser=False)["doc_id"]

        # Verify read on scanned page without cache hints pdf_ocr / pdf_page_image
        before_read = self.srv.pdf_read(pages="1", doc=doc_id)
        self.assertTrue(
            "pdf_ocr" in before_read or "pdf_page_image" in before_read,
            f"Expected scan hint in pdf_read output, got: {before_read!r}",
        )

        # Verify graceful error when running on non-macOS platform
        with patch.object(self.ocr_mod.sys, "platform", "linux"):
            with self.assertRaises(self.srv.PdfError) as ctx:
                self.srv.pdf_ocr(pages="1", doc=doc_id)
            self.assertRegex(str(ctx.exception).lower(), r"macos|darwin|vision|unsupported|not supported")

        # On macOS with swiftc installed, run real Vision OCR smoke test
        if sys.platform == "darwin" and Path("/usr/bin/swiftc").exists():
            ocr_res = self.srv.pdf_ocr(pages="1", doc=doc_id, lang="en-US")
            combined = json.dumps(ocr_res, ensure_ascii=False) if isinstance(ocr_res, dict) else str(ocr_res)
            self.assertIn("ATTENTION", combined.upper())
            cache_file = self._attr("CACHE_DIR") / f"ocr_{doc_id}.json"
            self.assertTrue(cache_file.exists(), "Expected OCR cache file to be written")

            # Subsequent read-only pdf_read picks up cached OCR text
            after_read = self.srv.pdf_read(pages="1", doc=doc_id)
            self.assertIn("ATTENTION", after_read.upper())

    def test_incremental_copy_and_legacy_notes(self) -> None:
        import pymupdf

        with pymupdf.open(self.pdf_path) as pdf:
            pdf.embfile_add("padding", os.urandom(300000))
            pdf.saveIncr()
        original = self.pdf_path.read_bytes()
        legacy_id = hashlib.sha1(original[:262144]).hexdigest()[:12]
        doc = self._attr("register_doc")(str(self.pdf_path))
        doc.update(id=legacy_id, fp=legacy_id)
        self._attr("save_library")({"docs": {legacy_id: doc}})
        self.srv.pdf_add_note(doc=legacy_id, page=1, comment="original only")

        copy = self.pdf_path.with_name("revision.pdf")
        copy.write_bytes(original)
        with pymupdf.open(copy) as pdf:
            pdf.new_page()
            pdf.saveIncr()
        self.assertIn("=== Page 3 ===", self.srv.pdf_read(doc=str(copy), pages="3"))
        revision = self.srv.pdf_open(str(copy), launch_browser=False)
        self.assertNotEqual(revision["doc_id"], legacy_id)
        self.assertEqual(revision["notes"], 0)
        reopened = self.srv.pdf_open(str(self.pdf_path), launch_browser=False)
        self.assertEqual(reopened["doc_id"], legacy_id)
        self.assertEqual(reopened["notes"], 1)
        self.assertEqual(self._attr("get_doc")(legacy_id)["fp"], hashlib.sha256(original).hexdigest())

    def test_page_count_after_in_place_edits(self) -> None:
        import pymupdf

        path = str(self.pdf_path)
        doc_id = self.srv.pdf_open(path, launch_browser=False)["doc_id"]
        with pymupdf.open(path) as pdf:
            pdf.new_page().insert_text((72, 72), "New page")
            pdf.saveIncr()
        self.assertIn("New page", self.srv.pdf_read(doc=doc_id, pages="3"))
        self.assertEqual(self.srv.pdf_open(path, page=3, launch_browser=False)["page"], 3)
        with pymupdf.open(path) as pdf:
            pdf.delete_page(2)
            pdf.saveIncr()
        self.assertEqual(self.srv.pdf_open(path, page=3, launch_browser=False)["page"], 2)
        self.assertEqual(self._attr("get_doc")(doc_id)["pages"], 2)

    def test_standalone_origin_and_shared_document_identity(self) -> None:
        url = self.srv.ensure_standalone_reader()
        self.assertTrue(url)
        info = json.loads(self._attr("STANDALONE_FILE").read_text())
        self.addCleanup(os.kill, info["pid"], signal.SIGTERM)

        def request(path, headers, payload=None):
            conn = http.client.HTTPConnection("127.0.0.1", info["port"], timeout=8)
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
        self.assertEqual(self.srv.pdf_open(str(self.pdf_path), launch_browser=False)["doc_id"], doc["id"])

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
        self.assertEqual(self._attr("load_items")(doc["id"])[0]["anchor_fp"], updated["fp"])

        # A failed metadata refresh must leave the old library signature unacknowledged.
        before = post("poll", libSig="")
        self.assertEqual(before["doc"]["id"], doc["id"])
        self.assertTrue(post("forget")["ok"])
        self.assertIsNone(self._attr("get_doc")(doc["id"]))
        for _ in range(2):
            missing = post("poll", libSig=before["libSig"])
            self.assertNotIn("doc", missing)
            self.assertNotIn("libSig", missing)

        # Forgotten doc restoration retains notes and lets polling acknowledge the new signature.
        restored = self.srv.pdf_open(str(self.pdf_path), launch_browser=False)
        self.assertEqual(restored["doc_id"], doc["id"])
        self.assertEqual(restored["notes"], 1)
        refreshed = post("poll", libSig=before["libSig"])
        self.assertEqual(refreshed["doc"]["id"], doc["id"])
        self.assertNotEqual(refreshed["libSig"], before["libSig"])
        self.assertTrue(post("forget")["ok"])
        reopened = post("open", path=str(self.pdf_path))["doc"]
        self.assertEqual(reopened["id"], doc["id"])
        self.assertEqual(reopened["counts"]["highlights"], 1)

    def test_full_lifecycle_highlight_edit_and_delete_cleanup(self) -> None:
        opened = self.srv.pdf_open(path=str(self.pdf_path), page=2, launch_browser=False)
        doc_id = opened["doc_id"]
        self.assertEqual(opened["pages"], 2)
        self.assertEqual(opened["page"], 2)
        self.assertIn("sidecar://pdf-reader/reader/", opened["link"])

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

        edited = self.srv.pdf_edit_note(note_id=hl["note_id"], comment="Updated comment", color="green", doc=doc_id)
        self.assertEqual(edited["note"]["color"], "green")
        self.assertEqual(edited["note"]["comment"], "Updated comment")

        md_file = Path(hl["notes_markdown"])
        self.assertTrue(md_file.exists())

        for item_id in (hl["note_id"], nt["note_id"]):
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
