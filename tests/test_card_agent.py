"""An Agent sees only one reviewed packet and stages, never accepts, a result."""
import contextlib
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

import pdf_card_agent
import pdf_db
import pdf_store
from mcp_server import pdf_graph_batch

SOURCE = "Gradient descent follows the negative gradient; use a suitable step size."
QUOTE = "Gradient descent differs from Newton's method."
ANSWER = "Move against the slope to lower the objective. Use a small enough step to avoid overshooting."


class TestCardAgent(unittest.TestCase):
    def setUp(self):
        import pymupdf

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        env = patch.dict(os.environ, {
            "PDF_READER_NOTES_DIR": str(root / "notes"), "PDF_READER_RUN_DIR": str(root / "run")})
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(env.stop)
        env.start()
        pdf_store.refresh_paths()
        self.path = root / "sample.pdf"
        with pymupdf.open() as book:
            p = book.new_page()
            p.insert_text((36, 74), SOURCE)
            p.insert_text((36, 98), QUOTE)
            book.new_page().insert_text((36, 74), "Gradient descent differs from PRIVATE PAGE.")
            book.save(self.path)
        doc = pdf_store.register_doc(str(self.path))
        self.book = {"doc": doc["id"], "fp": doc["fp"]}
        job = self.rpc("book_index", "start", first=1, last=2)["job"]
        self.rpc("book_index", "advance", token=job["token"], next_page=1)
        self.node = self.rpc("knowledge", "add", revision=0, name="Gradient descent",
                             summary="PRIVATE SUMMARY", quote=SOURCE, page=1)["selected"]
        self.other = self.rpc("knowledge", "add", revision=1, name="Newton's method", page=1)["selected"]
        self.scope = dict(node=self.node, revision=2, first=1, last=1)

    def rpc(self, method, op, **data):
        return pdf_store._dispatch_rpc(method, {**self.book, "op": op, **data})

    def links(self, op, **data):
        return self.rpc("agent_links", op, **{**self.scope, **data})

    def mastery(self, op, **data):
        return self.rpc("knowledge_mastery", op, node_id=self.node, **data)

    def start(self):
        preview = self.links("preview")
        self.assertEqual(preview["budget"]["used"], 0)
        return self.links("start", stamp=preview["stamp"])

    def question(self):
        self.mastery("settings", enabled=True, auto_mark=True)  # legacy preference must not grant Agent writes
        state = self.mastery("read")
        return dict(answer=ANSWER, own_answer=True, context=state["preview"]["context"],
                    generation=state["settings"]["generation"], attempt="ma_" + secrets.token_hex(16))

    def test_bounded_agent_response_approval_receipt_and_undo(self):
        from chatgpt_mcp import pdf_graph_batch as tunnel

        started = self.start()
        token, task = started["token"], started["request"]
        packet = tunnel(token)
        self.assertEqual(packet["phase"], "links")
        self.assertEqual(len(packet["candidates"]), 1)
        self.assertNotIn("PRIVATE", json.dumps(packet))
        self.assertNotIn(task, json.dumps(packet))
        self.assertNotIn(token, json.dumps(packet))
        self.assertEqual(self.links("status", request=task), {"ok": True, "pending": True, "edges": []})
        edge = {"candidate": self.other, "excerpt": packet["candidates"][0]["evidence"][0],
                "relation": "contrasts", "direction": "symmetric", "quote": QUOTE, "reason": "Direct contrast."}
        proposal = {"edges": [edge, {**edge, "quote": "Not in this book."}]}
        for bad in [None, False, 1]:
            with self.assertRaises(pdf_db.PdfError):
                pdf_graph_batch(token, bad, proposal)
        for call in (tunnel, pdf_graph_batch):
            self.assertEqual(call(token, 0, proposal), {"phase": "done", "step": 1})
        self.assertEqual(pdf_graph_batch(token), {"phase": "done", "step": 1})
        with self.assertRaisesRegex(pdf_db.PdfError, "already staged"):
            pdf_graph_batch(token, 0, {"edges": []})
        self.assertEqual(self.rpc("knowledge", "read")["edges"], [])
        self.assertEqual(len(self.links("status", request=task)["edges"]), 1)
        for ids in [[], ["2"], ["1", "1"]]:
            with self.assertRaises(pdf_db.PdfError):
                self.links("accept", request=task, ids=ids)
        graph = self.links("accept", request=task, ids=["1"], edges=[], auto=True)["graph"]
        self.assertEqual(len(graph["edges"]), 1)
        self.assertIn("Direct contrast.", graph["edges"][0]["reason"])
        self.assertEqual([n["stage"] for n in graph["nodes"]], [0, 0])
        receipt = self.links("accept", request=task, ids=["1"])["graph"]
        self.assertTrue(receipt["link_replayed"])
        self.assertEqual(receipt["link_undo"], graph["link_undo"])
        self.assertEqual(self.rpc("knowledge", "undo_link", revision=3, token=receipt["link_undo"])["edges"], [])
        self.assertEqual(self.mastery("read")["budget"]["used"], 1)

    def test_wrong_scope_revoke_expiry_and_changed_graph(self):
        preview = self.links("preview")
        with self.assertRaises(pdf_db.PdfError):
            self.links("start", last=2, stamp=preview["stamp"])
        started = self.start()
        with self.assertRaises(pdf_db.PdfError):
            self.links("status", request=started["token"])
        self.links("revoke", request=started["request"])
        with self.assertRaises(pdf_db.PdfError):
            pdf_card_agent.batch(started["token"])
        stale = self.links("start", stamp=preview["stamp"])
        with patch.object(time, "time", return_value=stale["expires"]):
            with self.assertRaisesRegex(pdf_db.PdfError, "expired"):
                pdf_card_agent.batch(stale["token"])
        self.rpc("knowledge", "learn", id=self.node, revision=2)
        with self.assertRaisesRegex(pdf_db.PdfError, "changed"):
            pdf_card_agent.batch(stale["token"])

    def test_mastery_validates_original_answer_without_storing_it_or_advancing(self):
        fields = self.question()
        issue = self.mastery("handoff", **fields)
        token = issue["token"]
        self.assertFalse(self.mastery("handoff", **fields)["send"])
        packet = pdf_graph_batch(token)
        self.assertEqual(packet["phase"], "mastery")
        self.assertNotIn(ANSWER, json.dumps(packet))
        self.assertEqual(packet["sources"], [{"id": "source_1", "page": 1, "text": SOURCE}])
        result = {"answer": ANSWER,
                  "core": {"status": "covered", "source_id": "source_1",
                           "answer_quote": "Move against the slope", "source_quote": "follows the negative gradient"},
                  "application": {"status": "covered", "source_id": "source_1",
                                  "answer_quote": "Use a small enough step", "source_quote": "use a suitable step size"}}
        with self.assertRaisesRegex(pdf_db.PdfError, "original learner"):
            pdf_graph_batch(token, 0, {**result, "answer": "Agent invented this."})
        with self.assertRaisesRegex(pdf_db.PdfError, "rubric"):
            pdf_graph_batch(token, 0, {**result, "extra": True})
        self.assertEqual(pdf_graph_batch(token, 0, result)["phase"], "done")
        with contextlib.closing(pdf_store._open_ro()) as conn:
            records = [dict(r) for r in conn.execute("SELECT * FROM knowledge_agent_turns")]
            records.extend(dict(r) for r in conn.execute("SELECT * FROM mastery_assessments"))
        self.assertNotIn("Move against the slope", json.dumps(records))
        self.assertNotIn(token, json.dumps(records))
        self.assertTrue(self.mastery("read")["assessment"]["can_apply"])
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 0)
        self.assertTrue(self.mastery("apply", attempt=issue["request"])["changed"])
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 1)
        self.assertTrue(self.mastery("undo", attempt=issue["request"])["changed"])
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 0)

    def test_mastery_stale_preview_does_not_authorize_or_consume_budget(self):
        old = self.question()
        self.mastery("settings", enabled=False, auto_mark=False)
        self.mastery("settings", enabled=True, auto_mark=False)
        with self.assertRaisesRegex(pdf_db.PdfError, "settings changed"):
            self.mastery("handoff", **old)
        self.assertEqual(self.mastery("read")["budget"]["used"], 0)
        fresh = self.mastery("handoff", **self.question())
        self.rpc("knowledge", "learn", id=self.node, revision=2)
        with self.assertRaisesRegex(pdf_db.PdfError, "changed"):
            pdf_card_agent.batch(fresh["token"])
        self.assertFalse(self.mastery("read")["assessment"]["can_apply"])

    def test_mastery_revoked_or_expired_capability_cannot_reappear(self):
        first = self.mastery("handoff", **self.question())
        self.mastery("cancel", attempt=first["request"])
        with self.assertRaises(pdf_db.PdfError):
            pdf_card_agent.batch(first["token"])
        second = self.mastery("handoff", **self.question())
        self.mastery("settings", enabled=False, auto_mark=False)
        self.mastery("settings", enabled=True, auto_mark=False)
        with self.assertRaises(pdf_db.PdfError):
            pdf_card_agent.batch(second["token"])
        third = self.mastery("handoff", **self.question())
        with patch.object(time, "time", return_value=third["expires"]):
            self.assertEqual(self.mastery("read")["assessment"]["status"], "unknown")
            with self.assertRaisesRegex(pdf_db.PdfError, "expired"):
                pdf_card_agent.batch(third["token"])
        self.rpc("knowledge", "remove", id=self.node, revision=2)
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_turns").fetchone()[0], 0)
