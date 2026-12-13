"""Edition-scoped edge mutations and link proposal checks via the worker RPC."""
import json
import os
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

import pdf_db
import pdf_learning_budget
import pdf_store


class TestKnowledgeLinks(unittest.TestCase):
    def setUp(self):
        import pymupdf

        tmp = tempfile.TemporaryDirectory(prefix="pdf-reader-links-")
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        environ = patch.dict(os.environ, {
            "PDF_READER_NOTES_DIR": str(root / "notes"),
            "PDF_READER_RUN_DIR": str(root / "run"), "PDF_READER_HOST": "claude-desktop",
        })
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(environ.stop)
        environ.start()
        pdf_store.refresh_paths()
        self.first_quote = "Matrix multiplication differs from Addition."
        self.second_quote = "A wrong claim would be: Matrix multiplication differs from Scalar multiplication."
        self.second_statement = "Matrix multiplication requires compatibility of dimensions."
        self.path = root / "synthetic.pdf"
        with pymupdf.open() as src:
            p = src.new_page()
            p.insert_text((35, 70), self.first_quote, fontsize=10)
            p.insert_text((35, 95), self.second_quote, fontsize=10)
            p.insert_text((35, 115), self.second_statement, fontsize=10)
            src.new_page().insert_text((35, 70), "Matrix multiplication differs from Division.", fontsize=10)
            src.save(self.path)
        self.document = pdf_store.register_doc(str(self.path))
        self.scope = {"doc": self.document["id"], "fp": self.document["fp"]}
        self.revision = 0

    def graph(self, op, **fields):
        result = pdf_store._dispatch_rpc("knowledge", {
            **self.scope, "revision": self.revision, "op": op, **fields})
        self.revision = result["revision"]
        return result

    def add(self, name, **fields):
        return self.graph("add", name=name, page=1, **fields)["selected"]

    def link(self, a, b, relation, **fields):
        return self.graph("link", source=a, target=b, relation=relation, weight=2, **fields)

    def index(self):
        started = pdf_store._dispatch_rpc("book_index", {
            **self.scope, "op": "start", "first": 1, "last": 2})["job"]
        pdf_store._dispatch_rpc("book_index", {
            **self.scope, "op": "advance", "token": started["token"], "next_page": 1})

    def test_symmetry_legacy_notes_and_transaction_undo(self):
        a, b = self.add("A"), self.add("B")
        conn = pdf_store._open_rw()
        try:
            conn.executemany("""INSERT INTO knowledge_links(doc_id,fp,source,target,relation,weight,reason)
                VALUES (?,?,?,?, 'related', ?, ?)""", [
                    (*self.scope.values(), a, b, 1, "First proof"),
                    (*self.scope.values(), b, a, 3, "Second proof"),
                ])
        finally:
            conn.close()
        edges = self.graph("read")["edges"]
        self.assertEqual(len(edges), 1)
        self.assertEqual((edges[0]["weight"], edges[0]["reason"]), (3, "First proof\nSecond proof"))
        linked = self.link(b, a, "related", reason="Third proof")
        self.assertEqual(len(linked["edges"]), 1)
        self.assertEqual(linked["edges"][0]["reason"], "First proof\nSecond proof\nThird proof")
        undone = self.graph("undo_link", token=linked["link_undo"])
        self.assertEqual(undone["edges"], edges)
        with self.assertRaisesRegex(pdf_db.PdfError, "changed"):
            self.graph("undo_link", token=linked["link_undo"])
        deleted = self.graph("unlink", source=b, target=a, relation="related")
        self.assertFalse(deleted["edges"])
        self.assertEqual(self.graph("undo_link", token=deleted["link_undo"])["edges"], edges)
        import pdf_appendix
        snapshot = self.graph("read")
        exported = list(pdf_appendix._knowledge_entries(snapshot["nodes"], snapshot["edges"]))
        self.assertEqual(sum("相关" in content for _, _, content in exported), 2)

    def test_transitive_cycle_edge_edit_atomic_and_stale_undo(self):
        a, b, c = self.add("A"), self.add("B"), self.add("C")
        self.link(a, b, "requires")
        self.link(b, c, "requires")
        applied = self.link(c, a, "applies")
        before = self.graph("read")
        with self.assertRaisesRegex(pdf_db.PdfError, "C → A → B → C"):
            self.graph("replace_link", source=c, target=a, relation="requires", weight=2,
                       original=dict(source=c, target=a, relation="applies"))
        self.assertEqual(self.graph("read"), before)
        self.graph("edit", id=a, name="A revised", page=1)
        with self.assertRaisesRegex(pdf_db.PdfError, "changed"):
            self.graph("undo_link", token=applied["link_undo"])
        self.assertEqual([n["stage"] for n in self.graph("read")["nodes"]], [0, 0, 0])
        with self.assertRaisesRegex(pdf_db.PdfError, "Unknown concept"):
            self.link(a, "some-other-book-node", "related")

    def test_link_candidate_scope_and_proof_gate(self):
        a = self.add("Addition", summary="Private note must not be sent")
        b = self.add("Scalar multiplication")
        c = self.add("compatibility of dimensions")
        outside = self.add("Division")
        node = self.add("Matrix multiplication")
        self.index()
        fields = {**self.scope, "first": 1, "last": 1, "node": node, "revision": self.revision}
        def rpc(op, **extra):
            receipt = {"commit_id": secrets.token_hex(32)} if op == "commit" else {}
            return pdf_store._dispatch_rpc("knowledge_links", {**fields, "op": op, **receipt, **extra})

        packet = rpc("prepare")
        self.assertEqual({x["id"] for x in packet["candidates"]}, {a, b, c})
        self.assertNotIn(outside, json.dumps(packet))
        self.assertNotIn("Private note", json.dumps(packet))
        self.assertEqual({x["page"] for x in packet["excerpts"]}, {1})

        def proposed(target, quote, relation="contrasts", direction="symmetric"):
            excerpt = next(x["evidence"][0] for x in packet["candidates"] if x["id"] == target)
            return dict(candidate=target, excerpt=excerpt, relation=relation, direction=direction, quote=quote,
                        reason="Model rationale")

        direct = proposed(a, self.first_quote)
        clipped = proposed(b, "Matrix multiplication differs from Scalar multiplication.")
        prereq = proposed(c, self.second_statement, relation="requires", direction="to_new")
        proposed_edges = rpc("validate", packet=packet, proposal=[direct, clipped, prereq])
        self.assertEqual([e["explicit"] for e in proposed_edges], [True, False, False])
        self.assertEqual(proposed_edges[0]["quote"], self.first_quote)
        self.assertEqual((proposed_edges[2]["source"], proposed_edges[2]["target"]), (c, node))
        self.assertEqual(rpc("validate", packet=packet, proposal=[
            {**direct, "quote": "Matrix multiplication is the same as Addition."},
            {**direct, "candidate": outside}, {**direct, "direction": "to_new"},
        ]), [])
        with self.assertRaisesRegex(pdf_db.PdfError, "evidence"):
            rpc("commit", edges=[proposed_edges[1]], auto=True)
        self.assertFalse(self.graph("read")["edges"])
        with self.assertRaisesRegex(pdf_db.PdfError, "Unknown knowledge action"):
            self.graph("commit_link_suggestions", edges=proposed_edges)
        saved = rpc("commit", edges=[proposed_edges[0]], auto=True)
        self.revision = saved["revision"]
        self.assertTrue(saved["link_undo"])
        self.assertIn(self.first_quote, saved["edges"][0]["reason"])
        self.assertNotIn("Model rationale", saved["edges"][0]["reason"])
        self.assertTrue(all(n["stage"] == 0 for n in saved["nodes"]))
        with self.assertRaisesRegex(pdf_db.PdfError, "changed"):
            rpc("commit", edges=[proposed_edges[2]], auto=False)
        self.assertEqual(self.graph("undo_link", token=saved["link_undo"])["edges"], [])

    def test_lost_commit_reply_keeps_durable_result_and_undo(self):
        import pdf_project
        import pdf_relations

        a = self.add("Addition")
        node = self.add("Matrix multiplication")
        self.index()
        edge = dict(id="1", source=node, target=a, relation="contrasts", weight=2,
                    quote=self.first_quote, origin="PDF", page=1, reason="Evidence", explicit=True)
        params = {**self.scope, "node": node, "first": 1, "last": 1, "revision": self.revision,
                  "op": "commit", "edges": [edge], "auto": True, "commit_id": secrets.token_hex(32)}
        with patch.object(pdf_relations, "remember_commit", side_effect=sqlite3.OperationalError("Receipt write failed")):
            with self.assertRaisesRegex(sqlite3.OperationalError, "Receipt write failed"):
                pdf_store._dispatch_rpc("knowledge_links", params)
        # No edge or version advance may survive a failed receipt write.
        self.assertFalse(self.graph("read")["edges"])
        self.assertEqual(self.revision, params["revision"])
        with patch.object(pdf_project, "ensure_book_project",
                          side_effect=sqlite3.OperationalError("Project status is locked")) as refresh:
            first = pdf_store._dispatch_rpc("knowledge_links", params)
            self.assertTrue(first["ok"])
            self.assertEqual(len(first["edges"]), 1)
            self.assertTrue(first["link_undo"])
            refresh.assert_called_once()

            # A new SQLite connection and empty ephemeral proof store simulate
            # retrying with the original pre-commit revision after a lost reply.
            with patch.dict(pdf_relations._undo, clear=True):
                replay = pdf_store._dispatch_rpc("knowledge_links", params)
                self.assertEqual(replay, {**first, "link_replayed": True})
                refresh.assert_called_once()
                with self.assertRaisesRegex(pdf_db.PdfError, "already been committed"):
                    pdf_store._dispatch_rpc("knowledge_links", {**params, "edges": [{**edge, "weight": 3}]})
                self.revision = replay["revision"]
                self.assertFalse(self.graph("undo_link", token=replay["link_undo"])["edges"])
        # The original save did succeed, but replay doesn't resurrect a
        # canceled edge or grant an undo against a later graph version.
        recovered = pdf_store._dispatch_rpc("knowledge_links", params)
        self.assertTrue(recovered["link_replayed"])
        self.assertEqual(recovered["link_committed_revision"], first["revision"])
        self.assertEqual(recovered["revision"], self.revision)
        self.assertFalse(recovered["edges"])
        self.assertNotIn("link_undo", recovered)

    def test_budget_and_pdf_replacement_are_checked_before_sending(self):
        node = self.add("Matrix multiplication")
        fields = {**self.scope, "first": 1, "last": 1, "node": node, "revision": self.revision}
        for used in range(1, pdf_learning_budget.DAILY_LIMIT + 1):
            self.assertEqual(pdf_store._dispatch_rpc("knowledge_links", {**fields, "op": "reserve"})["used"], used)
        with self.assertRaisesRegex(pdf_db.PdfError, "allowance"):
            pdf_store._dispatch_rpc("knowledge_links", {**fields, "op": "reserve"})
        self.path.write_bytes(self.path.read_bytes() + b"\n")
        with self.assertRaisesRegex(pdf_db.PdfError, "Document changed"):
            pdf_store._dispatch_rpc("knowledge_links", {**fields, "op": "prepare"})
