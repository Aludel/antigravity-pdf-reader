"""Synthetic tests for evidence-bound mastery and shared AI allowance."""
import contextlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import pdf_learning_budget
import pdf_mastery
import pdf_store

SOURCE = "Gradient descent reduces an objective by following the negative gradient; use a suitable step size."
ANSWER = "Move against the slope to lower the objective. Use a small enough step to avoid jumping across the valley."
REVIEW = "If a bowl-shaped loss increases, shorten the step before moving down the slope again. A downhill direction does not guarantee a good jump."


def grade(answer=ANSWER, valid=True):
    parts = (("Move against the slope", "Use a small enough step") if answer == ANSWER else
             ("moving down the slope again", "shorten the step"))
    return json.dumps({
        "core": {"status": "covered", "source_id": "source_1",
                 "source_quote": "following the negative gradient" if valid else "absent from the source",
                 "answer_quote": parts[0]},
        "application": {"status": "covered", "source_id": "source_1",
                        "source_quote": "use a suitable step size", "answer_quote": parts[1]},
    })


class TestPdfMastery(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = patch.dict(os.environ, {"PDF_READER_NOTES_DIR": str(self.root / "notes"),
                                          "PDF_READER_RUN_DIR": str(self.root / "run")})
        self.env.start()
        self.addCleanup(self.restore)
        pdf_store.refresh_paths()
        self.doc, self.node = self.book("practice")
        self.clock = 3 * 86400 + 100

    def restore(self):
        self.env.stop()
        pdf_store.refresh_paths()

    def book(self, name):
        import pymupdf
        file = self.root / (name + ".pdf")
        with pymupdf.open() as d:
            page = d.new_page()
            page.insert_text((50, 60), SOURCE)
            page.insert_text((50, 100), name)
            d.save(file)
        doc = pdf_store.register_doc(str(file))
        base = {"doc": doc["id"], "fp": doc["fp"]}
        started = pdf_store._dispatch_rpc("book_index", {**base, "op": "start", "first": 1, "last": 1})
        pdf_store._dispatch_rpc("book_index", {**base, "op": "advance", "token": started["job"]["token"], "next_page": 1})
        graph = pdf_store._dispatch_rpc("knowledge", {**base, "op": "add", "revision": 0, "page": 1,
            "name": "Gradient descent", "origin": "method", "quote": SOURCE})
        return doc, graph["selected"]

    def req(self, op, **fields):
        doc, nid = fields.pop("book", (self.doc, self.node))
        read = op == "read"
        with contextlib.closing(pdf_store._open_ro() if read else pdf_store._open_rw()) as conn:
            return pdf_mastery.request(conn, doc, dict(op=op, node_id=nid, **fields),
                                       verify=pdf_store._verified_book, now=self.clock)

    def question(self, digit, answer=ANSWER, *, book=None):
        book_fields = {} if book is None else {"book": book}
        preview = self.req("read", **book_fields)["preview"]
        return dict(attempt="ma_" + digit * 32, answer=answer, own_answer=True,
                    destination="fixture-provider", context=preview["context"] if preview else "",
                    **book_fields)

    def stage(self):
        graph = pdf_store._dispatch_rpc("knowledge", {"doc": self.doc["id"],
            "fp": self.doc["fp"], "op": "read"})
        return graph["nodes"][0]["stage"]

    def test_off_preview_cache_manual_confirmation_and_undo(self):
        read = self.req("read")
        self.assertFalse(read["settings"]["enabled"])
        self.assertIsNone(read["preview"])
        with self.assertRaisesRegex(pdf_store.PdfError, "off"):
            self.req("start", **self.question("1"))
        self.assertEqual(self.req("read")["budget"]["used"], 0)
        self.req("settings", enabled=True, auto_mark=False)
        self.assertEqual(self.req("read")["preview"]["sources"], [{"id": "source_1", "page": 1, "text": SOURCE}])
        req = self.question("2")
        with self.assertRaisesRegex(pdf_store.PdfError, "own answer"):
            self.req("start", **{**req, "own_answer": False})
        self.assertTrue(self.req("start", **req)["send"])
        self.assertFalse(self.req("start", **req)["send"])
        result = self.req("finish", **req, response=grade())
        self.assertEqual(result["assessment"]["result"]["verdict"], "strong")
        self.assertTrue(result["assessment"]["can_apply"])
        self.assertEqual(self.stage(), 0)
        cached = self.req("start", **{**req, "attempt": "ma_" + "3" * 32})
        self.assertFalse(cached["send"])
        self.assertEqual(cached["assessment"]["id"], req["attempt"])
        self.assertEqual(cached["budget"]["used"], 1)
        self.assertTrue(self.req("apply", attempt=req["attempt"])["changed"])
        self.assertEqual(self.stage(), 1)
        self.assertFalse(self.req("start", **req)["send"])
        self.assertTrue(self.req("undo", attempt=req["attempt"])["changed"])
        self.assertEqual(self.stage(), 0)
        self.assertFalse(self.req("read")["assessment"]["can_apply"])

    def test_auto_uses_valid_quotes_then_distinct_later_review(self):
        self.req("settings", enabled=True, auto_mark=True)
        bad = self.question("4")
        self.req("start", **bad)
        weak = self.req("finish", **bad, response=grade(valid=False))
        self.assertEqual(weak["assessment"]["result"]["verdict"], "insufficient")
        self.assertEqual(self.stage(), 0)
        ans = ANSWER + " This is why a step can overshoot."
        good = self.question("5", ans)
        self.req("start", **good)
        result = self.req("finish", **good, response=grade())
        self.assertTrue(result["changed"])
        self.assertEqual(self.stage(), 1)
        early = self.question("6", REVIEW)
        self.req("start", **early)
        graded = self.req("finish", **early, response=grade(REVIEW))
        self.assertFalse(graded["assessment"]["can_apply"])
        self.assertEqual(self.stage(), 1)
        self.clock += pdf_mastery.REVIEW_DELAY_SECONDS
        self.assertFalse(self.req("read", attempt=early["attempt"])["assessment"]["can_apply"])
        with self.assertRaisesRegex(pdf_store.PdfError, "can no longer advance"):
            self.req("apply", attempt=early["attempt"])
        same = self.question("7", ans)
        self.req("start", **same)
        self.assertFalse(self.req("finish", **same, response=grade())["assessment"]["can_apply"])
        later = self.question("8", REVIEW + " Try a smaller learning rate.")
        self.req("start", **later)
        self.assertTrue(self.req("finish", **later, response=grade(REVIEW))["assessment"]["can_apply"])
        self.assertEqual(self.stage(), 1)
        self.req("apply", attempt=later["attempt"])
        self.assertEqual(self.stage(), 2)

    def test_untyped_primary_word_mention_is_not_enough_for_assessment(self):
        self.req("settings", enabled=True, auto_mark=True)
        update = {"doc": self.doc["id"], "fp": self.doc["fp"], "id": self.node,
                  "op": "edit", "revision": 1, "name": "Gradient descent", "page": 1,
                  "quote": "Gradient descent"}
        pdf_store._dispatch_rpc("knowledge", update)
        self.assertFalse(self.req("read")["preview"]["sources"])
        with self.assertRaisesRegex(pdf_store.PdfError, "No verified source"):
            self.req("start", **self.question("e"))
        self.assertEqual(self.req("read")["budget"]["used"], 0)

    def test_failed_attempts_share_budget_and_preference_revokes_pending_apply(self):
        other = self.book("second volume")
        self.req("settings", enabled=True, auto_mark=True)
        self.req("settings", enabled=True, auto_mark=False, book=other)
        awaiting = self.question("9")
        self.req("start", **awaiting)
        self.req("settings", enabled=False, auto_mark=False)
        self.req("settings", enabled=True, auto_mark=True)
        self.assertEqual(self.req("finish", **awaiting, response=grade())["assessment"]["status"], "stale")
        self.assertEqual(self.stage(), 0)
        # Real link RPC in this book spends the same allowance as self-check
        # in another book. Both call the shared UTC-day counter.
        edgedoc, edgenode = other
        scope = {"doc": edgedoc["id"], "fp": edgedoc["fp"]}
        revision = pdf_store._dispatch_rpc("knowledge", {**scope, "op": "read"})["revision"]
        with patch.object(pdf_learning_budget.time, "time", return_value=self.clock):
            for used in range(2, pdf_learning_budget.DAILY_LIMIT):
                quota = pdf_store._dispatch_rpc("knowledge_links", {**scope, "op": "reserve",
                    "first": 1, "last": 1, "node": edgenode, "revision": revision})
                self.assertEqual(quota["used"], used)
        second = self.question("a", book=other)
        self.req("start", **second)
        result = self.req("finish", **second, response=None)
        self.assertEqual(result["assessment"]["status"], "error")
        self.assertEqual(result["budget"]["remaining"], 0)
        with self.assertRaisesRegex(pdf_store.PdfError, "used up"):
            self.req("start", **self.question("b"))
        self.clock += 86400
        self.assertEqual(self.req("read")["budget"]["remaining"], pdf_learning_budget.DAILY_LIMIT)

    def test_stale_edition_and_executed_request_timeout_never_auto_resend(self):
        self.req("settings", enabled=True, auto_mark=True)
        req = self.question("c")
        self.req("start", **req)
        self.clock += pdf_mastery.PENDING_SECONDS
        self.assertEqual(self.req("read", attempt=req["attempt"])["assessment"]["status"], "unknown")
        self.assertFalse(self.req("start", **req)["send"])
        self.assertEqual(self.req("finish", response=grade(), **req)["assessment"]["status"], "unknown")
        self.assertEqual(self.stage(), 0)
        another = self.question("d", ANSWER + " More details.")
        self.req("start", **another)
        other, _ = self.book("replacement")
        Path(self.doc["path"]).write_bytes(Path(other["path"]).read_bytes())
        with self.assertRaisesRegex(pdf_store.PdfError, "Document changed"):
            pdf_store._dispatch_rpc("knowledge_mastery", {"doc": self.doc["id"], "fp": self.doc["fp"],
                                                         "node_id": self.node, "op": "read"})
