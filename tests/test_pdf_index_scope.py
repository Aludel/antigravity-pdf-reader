"""Edition-scoped graph authorization, using real SQLite and synthetic PDFs."""

import contextlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import pdf_graph
import pdf_index
import pdf_ocr_mac
import pdf_store


class TestIndexScope(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        env = patch.dict(os.environ, {
            "PDF_READER_NOTES_DIR": str(root / "notes"),
            "PDF_READER_RUN_DIR": str(root / "run"),
        })
        env.start()
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()
        path = root / "three pages.pdf"
        with pymupdf.open() as pdf:
            for i in range(1, 4):
                pdf.new_page().insert_text((72, 100), f"Native text on physical page {i} of the test book.")
            pdf.save(path)
        doc = pdf_store.register_doc(str(path))
        self.params = {"doc": doc["id"], "fp": doc["fp"]}
        self.doc = doc

    def index(self, op, **fields):
        return pdf_store._dispatch_rpc("book_index", {**self.params, "op": op, **fields})

    def graph_start(self, confirmation, *, use_scope=False, **fields):
        if use_scope:
            fields["index_scope"] = confirmation["index_scope"]
        return pdf_store._dispatch_rpc("graph_run", {
            **self.params, "op": "start", "mode": "host",
            "index_token": confirmation["job"]["token"], **fields,
        })

    def ocr(self, page, text=""):
        # Preserve the production SQLite writes while avoiding a real OCR helper.
        with patch.object(pdf_ocr_mac.sys, "platform", "darwin"), patch.object(
            pdf_ocr_mac, "ensure_vision_binary", return_value=Path("mock-vision")
        ), patch.object(pdf_ocr_mac, "_ocr_single_png", return_value={"text": text, "blocks": []}):
            return self.index("ocr", page=page, force=True)

    def test_graph_stages_and_saves_exact_names_and_edges(self):
        from mcp_server import pdf_graph_batch

        started = self.index("start", first=1, last=1)
        self.index("advance", **started["job"])
        token = self.graph_start(self.index("status"), use_scope=True)["token"]

        def graph(op, **data):
            return pdf_store._dispatch_rpc("knowledge", {**self.params, "op": op, **data})

        for rev, name in enumerate(("Strasse", "Straße", "Transfer rate")):
            graph("add", revision=rev, name=name, page=1)
        quote = "Native text on physical page 1"
        node = dict(page=1, quote=quote, origin="concept")
        edge = dict(page=1, quote=quote, relation="requires", reason="A relationship", weight=2)

        result = pdf_graph_batch(token, 0, {
            "nodes": [dict(node, name=name) for name in ("MB", "Mb")],
            "edges": [
                dict(edge, source="Strasse", target="Transfer rate"),
                dict(edge, source="MB", target="Mb"),
                dict(edge, source="Mb", target="MB"),  # existing proposed path would make a cycle
                dict(edge, source="mB", target="Transfer rate"),  # not the name of either unit
            ],
        })
        self.assertEqual(result["phase"], "review")
        self.assertEqual(result["rejected"], 2)
        self.assertIn("requires_cycle: Mb -> MB", result["batch_rejected"])
        self.assertIn("unknown_endpoint: mB -> Transfer rate", result["batch_rejected"])
        self.assertEqual(pdf_graph_batch(token, 1, {"nodes": [], "edges": []})["phase"], "done")
        preview = pdf_store._dispatch_rpc("graph_run", {**self.params, "op": "status"})
        self.assertEqual([n["name"] for n in preview["nodes"]], ["MB", "Mb"])
        self.assertEqual([(e["source"], e["target"]) for e in preview["edges"]],
                         [("Strasse", "Transfer rate"), ("MB", "Mb")])
        request = dict(revision=3, run=preview["run"], nodes=preview["nodes"])
        with self.assertRaisesRegex(pdf_store.PdfError, "reviewed preview"):
            graph("accept_graph", **request, edges=[dict(preview["edges"][0], source="Straße")])
        self.assertEqual(graph("read")["edges"], [])
        saved = graph("accept_graph", **request, edges=preview["edges"])
        names = {n["id"]: n["name"] for n in saved["nodes"]}
        self.assertEqual([(names[e["source"]], names[e["target"]]) for e in saved["edges"]],
                         [("Strasse", "Transfer rate"), ("MB", "Mb")])

    def test_legacy_staged_name_matching_requires_regeneration(self):
        from mcp_server import pdf_graph_batch

        started = self.index("start", first=1, last=1)
        self.index("advance", **started["job"])
        token = self.graph_start(self.index("status"), use_scope=True)["token"]
        with contextlib.closing(pdf_store._open_rw()) as conn, conn:
            row = conn.execute("SELECT run,payload FROM graph_runs WHERE doc_id=? AND fp=?",
                               tuple(self.params.values())).fetchone()
            legacy = json.loads(row["payload"])
            legacy.pop("name_identity")
            conn.execute("UPDATE graph_runs SET payload=? WHERE run=?", (json.dumps(legacy), row["run"]))
        status = pdf_store._dispatch_rpc("graph_run", {**self.params, "op": "status"})
        self.assertTrue(status["stale"])
        self.assertNotIn("nodes", status)
        with self.assertRaisesRegex(pdf_store.PdfError, "Discard this preview"):
            pdf_graph_batch(token)
        discarded = pdf_store._dispatch_rpc(
            "graph_run", {**self.params, "op": "discard", "run": status["run"]})
        self.assertEqual(discarded["phase"], "idle")
        self.assertEqual(pdf_graph_batch(self.graph_start(self.index("status"))["token"])["phase"], "extract")

    def test_manual_ocr_cannot_enlarge_previously_displayed_graph_scope(self):
        started = self.index("start", first=1, last=1)
        self.index("advance", **started["job"])
        approved = self.index("status")
        self.assertEqual(approved["ranges"], [[1, 1]])

        result = self.ocr(2)
        self.assertTrue(result["index_changed"])
        self.assertFalse(result["recognized"])
        refreshed = self.index("status")
        self.assertEqual(refreshed["ranges"], [[1, 2]])
        for use_scope in (False, True):
            with self.subTest(use_scope=use_scope):
                with self.assertRaisesRegex(pdf_store.PdfError, "Refresh the index"):
                    self.graph_start(approved, use_scope=use_scope)
        # Even a subsequently valid token cannot override a supplied older scope.
        with self.assertRaisesRegex(pdf_store.PdfError, "Refresh the index"):
            self.graph_start(refreshed, index_scope=approved["index_scope"])
        res = self.graph_start(refreshed, use_scope=True, first=1, last=1)
        self.assertEqual([part["page"] for part in pdf_graph.batch(res["token"])["pages"]], [1])

    def test_restart_rejects_unversioned_cursor_but_legacy_client_can_refresh(self):
        started = self.index("start", first=1, last=1)
        self.index("advance", **started["job"])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            old = pdf_index._job(conn, (self.doc["id"], self.doc["fp"]))
        with self.assertRaisesRegex(pdf_store.PdfError, "Refresh the index"):
            self.graph_start({"job": old})
        approved = self.index("status")
        res = self.graph_start(approved)
        self.assertEqual([part["page"] for part in pdf_graph.batch(res["token"])["pages"]], [1])

    def test_ocr_during_advance_cannot_publish_graph_with_working_cursor(self):
        started = self.index("start", first=1, last=1)
        read_page = pdf_index._read_page

        def add_ocr_during_advance(pdf, page):
            if page == 1:
                self.assertTrue(self.ocr(3, "Native text plus OCR on physical page 3.")["recognized"])
                self.assertEqual(self.index("status")["job"]["token"], started["job"]["token"])
                with self.assertRaisesRegex(pdf_store.PdfError, "Finish indexing"):
                    self.graph_start(started)
            return read_page(pdf, page)

        with patch.object(pdf_index, "_read_page", side_effect=add_ocr_during_advance):
            finished = self.index("advance", **started["job"])
        self.assertEqual(finished["job"]["status"], "done")
        self.assertNotEqual(finished["job"]["token"], started["job"]["token"])
        self.assertEqual(finished["ranges"], [[1, 1], [3, 3]])
        with self.assertRaisesRegex(pdf_store.PdfError, "Refresh the index"):
            self.graph_start(started)
        res = self.graph_start(finished, use_scope=True)
        self.assertEqual({part["page"] for part in pdf_graph.batch(res["token"])["pages"]}, {1, 3})

    def test_ocr_before_index_creates_readable_cursor_and_exact_snapshot(self):
        self.assertTrue(self.ocr(2, "OCR evidence on page two.")["recognized"])
        state = self.index("status")
        self.assertEqual(state["ranges"], [[2, 2]])
        self.assertEqual(state["job"]["status"], "done")
        req = dict(signature=state["signature"], index_scope=state["index_scope"],
                   first=1, last=3, **state["job"])
        pages = self.index("pages", **req)["pages"]
        self.assertEqual([page["page"] for page in pages], [2])
        self.assertEqual(pages[0]["ocr"]["text"], "OCR evidence on page two.")
        # No extra index row, but exact modern approval must still be renewed
        # if the evidence layer changes before the user sends it to the Agent.
        self.assertFalse(self.ocr(2, "Corrected OCR evidence.")["index_changed"])
        refreshed = self.index("status")
        self.assertEqual(refreshed["job"]["token"], state["job"]["token"])
        self.assertNotEqual(refreshed["index_scope"], state["index_scope"])
        with self.assertRaisesRegex(pdf_store.PdfError, "Refresh the index"):
            self.index("pages", **req)
        with self.assertRaisesRegex(pdf_store.PdfError, "Refresh the index"):
            self.graph_start(state, use_scope=True)
        res = self.graph_start(refreshed, use_scope=True)
        self.assertEqual({part["page"] for part in pdf_graph.batch(res["token"])["pages"]}, {2})


if __name__ == "__main__":
    unittest.main()
