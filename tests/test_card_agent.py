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


def strong_rubric(core="Move against the slope", application="Use a small enough step"):
    return {"core": {"status": "covered", "source_id": "source_1",
                     "answer_quote": core, "source_quote": "follows the negative gradient"},
            "application": {"status": "covered", "source_id": "source_1",
                            "answer_quote": application, "source_quote": "use a suitable step size"}}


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

    @contextlib.contextmanager
    def extra_book(self, name, text="Scheduling refers to the method of deciding which task to run first."):
        import pymupdf
        path = self.path.parent / (name + ".pdf")
        with pymupdf.open() as book:
            book.new_page().insert_text((36, 74), text)
            book.save(path)
        previous = self.book, self.node, self.path
        doc = pdf_store.register_doc(str(path))
        self.book = {"doc": doc["id"], "fp": doc["fp"]}
        self.path = path
        job = self.rpc("book_index", "start", first=1, last=1)["job"]
        self.rpc("book_index", "advance", token=job["token"], next_page=1)
        self.node = self.rpc("knowledge", "add", revision=0, name=text.split()[0], page=1, quote=text)["selected"]
        try:
            yield
        finally:
            self.book, self.node, self.path = previous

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
            rejected = self.links("accept", request=task, ids=ids)
            self.assertFalse(rejected["ok"])
            self.assertTrue(rejected["transaction_rejected"])
            self.assertEqual(self.rpc("knowledge", "read")["edges"], [])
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
        fresh = self.links("start", stamp=preview["stamp"])
        self.rpc("knowledge", "learn", id=self.node, revision=2)
        with self.assertRaisesRegex(pdf_db.PdfError, "changed"):
            pdf_card_agent.batch(fresh["token"])

    def test_mastery_releases_exact_answer_only_while_authorized_and_never_advances(self):
        fields = self.question()
        issue = self.mastery("handoff", **fields)
        token = issue["token"]
        self.assertFalse(self.mastery("handoff", **fields)["send"])
        packet = pdf_graph_batch(token)
        self.assertEqual(packet["phase"], "mastery")
        self.assertEqual(packet["answer"], ANSWER)
        self.assertNotIn(token, json.dumps(packet))
        with contextlib.closing(pdf_store._open_ro()) as conn:
            sealed = conn.execute("SELECT ciphertext FROM knowledge_agent_answers").fetchone()[0]
        self.assertIsInstance(sealed, bytes)
        self.assertNotIn(ANSWER.encode(), sealed)
        for path in (pdf_store.DB_FILE, Path(str(pdf_store.DB_FILE) + "-wal")):
            if path.exists():
                self.assertNotIn(ANSWER.encode(), path.read_bytes())
                self.assertNotIn(token.encode(), path.read_bytes())
        self.assertEqual(packet["sources"], [{"id": "source_1", "page": 1, "text": SOURCE}])
        result = strong_rubric()
        with self.assertRaisesRegex(pdf_db.PdfError, "do not return the learner answer"):
            pdf_graph_batch(token, 0, {**result, "answer": ANSWER})
        with self.assertRaisesRegex(pdf_db.PdfError, "rubric"):
            pdf_graph_batch(token, 0, {**result, "extra": True})
        self.assertEqual(pdf_graph_batch(token, 0, result)["phase"], "done")
        self.assertEqual(pdf_graph_batch(token), {"phase": "done", "step": 1})
        self.assertEqual(pdf_graph_batch(token, 0, result), {"phase": "done", "step": 1})
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)
            records = [dict(r) for r in conn.execute("SELECT * FROM knowledge_agent_turns")]
            records.extend(dict(r) for r in conn.execute("SELECT * FROM mastery_assessments"))
        self.assertNotIn("Move against the slope", json.dumps(records))
        self.assertNotIn("Use a small enough step", json.dumps(records))
        self.assertNotIn(token, json.dumps(records))
        assessment = self.mastery("read")["assessment"]
        self.assertTrue(assessment["can_apply"])
        self.assertEqual(assessment["result"], {"verdict": "strong", "criteria": {
            "core": {"status": "covered", "page": 1}, "application": {"status": "covered", "page": 1}}})
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 0)
        self.assertTrue(self.mastery("apply", attempt=issue["request"])["changed"])
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 1)
        self.assertTrue(self.mastery("undo", attempt=issue["request"])["changed"])
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 0)

    def test_cancel_retires_a_staged_unapplied_result_without_refund_or_cache_reuse(self):
        fields = self.question()
        issued = self.mastery("handoff", **fields)
        token, attempt = issued["token"], issued["request"]
        rubric = strong_rubric()
        self.assertEqual(pdf_graph_batch(token, 0, rubric)["phase"], "done")
        before = self.mastery("read", attempt=attempt)["assessment"]
        self.assertTrue(before["can_apply"])

        # The Cancel button can have rendered from the prior pending snapshot.
        for _ in range(2):
            cancelled = self.mastery("cancel", attempt=attempt)
            self.assertEqual(cancelled["assessment"]["status"], "stale")
            self.assertEqual(cancelled["assessment"]["result"], before["result"])
            self.assertFalse(cancelled["assessment"]["can_apply"])
            self.assertEqual(cancelled["budget"]["used"], 1)
        with self.assertRaisesRegex(pdf_db.PdfError, "revoked"):
            pdf_graph_batch(token, 0, rubric)
        with self.assertRaisesRegex(pdf_db.PdfError, "can no longer advance"):
            self.mastery("apply", attempt=attempt)
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 0)
        replay = self.mastery("handoff", **fields)
        self.assertFalse(replay["send"])
        self.assertEqual(replay["assessment"]["status"], "stale")
        fresh = self.mastery("handoff", **self.question())
        self.assertNotEqual(fresh["request"], attempt)
        self.assertIn("token", fresh)
        self.assertEqual(fresh["budget"]["used"], 2)

    def test_cancel_after_confirmed_progress_does_not_undo_learning(self):
        issued = self.mastery("handoff", **self.question())
        attempt = issued["request"]
        pdf_graph_batch(issued["token"], 0, strong_rubric())
        self.assertTrue(self.mastery("apply", attempt=attempt)["changed"])
        cancelled = self.mastery("cancel", attempt=attempt)
        self.assertEqual(cancelled["assessment"]["status"], "done")
        self.assertEqual(cancelled["assessment"]["applied_stage"], 1)
        self.assertEqual(cancelled["undo"], attempt)
        self.assertEqual(cancelled["budget"]["used"], 1)
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 1)

    def test_manual_review_rollback_cannot_reenable_an_old_unapplied_result(self):
        import pdf_mastery

        earlier = self.mastery("handoff", **self.question())
        pdf_graph_batch(earlier["token"], 0, strong_rubric())
        self.assertTrue(self.mastery("apply", attempt=earlier["request"])["changed"])
        with patch.object(time, "time", return_value=time.time() + pdf_mastery.REVIEW_DELAY_SECONDS + 1):
            answer = "In a bumpy landscape, follow the steepest decline. Shorten the step if a trial raises the error."
            staged = self.mastery("handoff", **{**self.question(), "answer": answer})
            pdf_graph_batch(staged["token"], 0, strong_rubric("follow the steepest decline", "Shorten the step"))
            self.assertTrue(self.mastery("read", attempt=staged["request"])["assessment"]["can_apply"])
            reviewed = self.rpc("knowledge", "review", id=self.node, revision=3)
            rolled_back = self.rpc("knowledge", "review_rollback", id=self.node, expected_stage=2,
                                   revision=reviewed["revision"])
            self.assertEqual(rolled_back["nodes"][0]["stage"], 1)
            after = self.mastery("read", attempt=staged["request"])
            self.assertFalse(after["assessment"]["can_apply"])
            self.assertEqual(after["undo"], earlier["request"])
            self.assertFalse(after["preview"]["review_window"]["practice_only"])
            with self.assertRaisesRegex(pdf_db.PdfError, "can no longer advance"):
                self.mastery("apply", attempt=staged["request"])
            self.assertEqual(self.mastery("read")["budget"]["used"], 1)
            fresh = self.mastery("handoff", **{**self.question(), "answer": answer})
            self.assertIn("token", fresh)
            self.assertEqual(fresh["budget"]["used"], 2)

    def test_mastery_stale_preview_does_not_authorize_or_consume_budget(self):
        old = self.question()
        self.mastery("settings", enabled=False, auto_mark=False)
        self.mastery("settings", enabled=True, auto_mark=False)
        with self.assertRaisesRegex(pdf_db.PdfError, "settings changed"):
            self.mastery("handoff", **old)
        self.assertEqual(self.mastery("read")["budget"]["used"], 0)
        fresh = self.mastery("handoff", **self.question())
        self.rpc("knowledge", "learn", id=self.node, revision=2)
        with self.assertRaisesRegex(pdf_db.PdfError, "revoked"):
            pdf_card_agent.batch(fresh["token"])
        assessment = self.mastery("read")["assessment"]
        self.assertEqual(assessment["status"], "stale")
        self.assertFalse(assessment["can_apply"])

    def test_mastery_revoked_or_expired_capability_cannot_reappear(self):
        first = self.mastery("handoff", **self.question())
        self.mastery("cancel", attempt=first["request"])
        with self.assertRaises(pdf_db.PdfError):
            pdf_card_agent.batch(first["token"])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)
        second = self.mastery("handoff", **self.question())
        self.mastery("settings", enabled=False, auto_mark=False)
        self.mastery("settings", enabled=True, auto_mark=False)
        with self.assertRaises(pdf_db.PdfError):
            pdf_card_agent.batch(second["token"])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)
        third = self.mastery("handoff", **self.question())
        with patch.object(time, "time", return_value=third["expires"]):
            self.assertEqual(self.mastery("read")["assessment"]["status"], "unknown")
            with self.assertRaisesRegex(pdf_db.PdfError, "expired"):
                pdf_card_agent.batch(third["token"])
            with contextlib.closing(pdf_store._open_ro()) as conn:
                self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)
        self.rpc("knowledge", "remove", id=self.node, revision=2)
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_turns").fetchone()[0], 0)

    def test_forgetting_book_removes_the_sealed_answer(self):
        issued = self.mastery("handoff", **self.question())
        self.assertTrue(pdf_store.forget_doc(self.book["doc"]))
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)
        with self.assertRaises(pdf_db.PdfError):
            pdf_card_agent.batch(issued["token"])

    def test_missing_encryption_dependency_fails_closed_and_does_not_spend_an_attempt(self):
        fields = self.question()
        with patch.dict(sys.modules, {"cryptography.hazmat.primitives.ciphers.aead": None}):
            with self.assertRaisesRegex(pdf_db.PdfError, "current PDF Reader dependencies"):
                self.mastery("handoff", **fields)
        self.assertEqual(self.mastery("read")["budget"]["used"], 0)
        self.assertIsNone(self.mastery("read")["assessment"])

    def test_housekeeping_removes_expired_ciphertext_without_an_mcp_call(self):
        issued = self.mastery("handoff", **self.question())
        pdf_card_agent.cleanup_expired(issued["expires"] - 1)
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 1)
        pdf_card_agent.cleanup_expired(issued["expires"])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)

    def test_housekeeping_leaves_a_fresh_library_unmodified(self):
        self.addCleanup(pdf_store.refresh_paths)
        with patch.dict(os.environ, {"PDF_READER_NOTES_DIR": str(self.path.parent / "new-notes")}):
            pdf_store.refresh_paths()
            self.assertIsNone(pdf_store._open_ro())
            pdf_card_agent.cleanup_expired()
            self.assertFalse(pdf_store.DB_FILE.exists())

    def test_forgetting_book_releases_the_shared_pending_slot(self):
        first = self.book["doc"]
        self.mastery("handoff", **self.question())
        with self.extra_book("another-book"):
            fields = self.question()
            with self.assertRaisesRegex(pdf_db.PdfError, "already in progress"):
                self.mastery("handoff", **fields)
            self.assertTrue(pdf_store.forget_doc(first))
            later = self.mastery("handoff", **fields)
            self.assertEqual(later["budget"]["used"], 2)
            with contextlib.closing(pdf_store._open_ro()) as conn:
                self.assertEqual(conn.execute(
                    "SELECT status FROM mastery_assessments WHERE doc_id=?", (first,)).fetchone()[0], "stale")
                self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 1)

    def test_unrelated_card_edit_releases_only_the_stale_attempt(self):
        first = self.mastery("handoff", **self.question())
        self.rpc("knowledge", "edit", revision=2, id=self.other, name="Newton update", page=1)
        self.assertEqual(self.mastery("read")["assessment"]["status"], "stale")
        with self.assertRaisesRegex(pdf_db.PdfError, "revoked"):
            pdf_card_agent.batch(first["token"])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM knowledge_agent_answers").fetchone()[0], 0)
        self.assertEqual(self.mastery("handoff", **self.question())["budget"]["used"], 2)

    def test_edition_replacement_does_not_block_other_books(self):
        import pymupdf
        first = self.mastery("handoff", **self.question())
        replacement = self.path.with_name("replacement.pdf")
        with pymupdf.open() as book:
            book.new_page().insert_text((36, 74), "A new edition appeared on disk.")
            book.save(replacement)
        replacement.replace(self.path)
        with self.extra_book("unaffected-book"):
            self.assertEqual(self.mastery("handoff", **self.question())["budget"]["used"], 2)
            with self.assertRaisesRegex(pdf_db.PdfError, "revoked"):
                pdf_card_agent.batch(first["token"])

    def test_mastery_cache_keeps_meaningful_case_changes_distinct(self):
        text = "A megabyte equals eight megabits; MB means megabytes. Mb means megabits."
        with self.extra_book("data-units", text):
            correct = "A byte has eight bits, so when comparing transfer rates 1 MB = 8 Mb."
            changed = correct.replace("MB = 8 Mb", "Mb = 8 MB")
            issued = self.mastery("handoff", **{**self.question(), "answer": correct})
            result = {
                "core": {"status": "covered", "source_id": "source_1",
                         "source_quote": "A megabyte equals eight megabits", "answer_quote": "A byte has eight bits"},
                "application": {"status": "covered", "source_id": "source_1",
                                "source_quote": "MB means megabytes", "answer_quote": "1 MB = 8 Mb"},
            }
            self.assertEqual(pdf_card_agent.batch(issued["token"], 0, result)["phase"], "done")
            cached = self.mastery("handoff", **{**self.question(), "answer": correct})
            self.assertFalse(cached["send"])
            self.assertTrue(cached["assessment"]["can_apply"])
            revised = self.mastery("handoff", **{**self.question(), "answer": changed})
            self.assertEqual(revised["budget"]["used"], 2)
            self.assertEqual(pdf_card_agent.batch(revised["token"])["answer"], changed)

            pdf_card_agent.batch(revised["token"], 0, result)
            assessment = self.mastery("read")["assessment"]
            self.assertFalse(assessment["can_apply"], "The quoted answer reversed the meaning of MB and Mb")
            self.assertEqual(assessment["result"]["criteria"]["application"]["status"], "unknown")

            altered = {**result, "application": {**result["application"], "source_quote": "Mb means megabytes"}}
            attempt = self.mastery("handoff", **{**self.question(), "answer": correct + " Convert before comparing."})
            pdf_card_agent.batch(attempt["token"], 0, altered)
            assessment = self.mastery("read")["assessment"]
            self.assertFalse(assessment["can_apply"], "The source never defined Mb as megabytes")
            self.assertEqual(assessment["result"]["criteria"]["application"]["status"], "unknown")

    def test_mastery_preview_does_not_verify_case_changed_pdf_excerpt(self):
        text = "MB means megabytes. Mb means megabits."
        with self.extra_book("data-units", text):
            self.rpc("knowledge", "edit", revision=1, id=self.node, name="Data units",
                     page=1, quote="Mb means megabytes")
            self.mastery("settings", enabled=True, auto_mark=False)
            self.assertEqual(self.mastery("read")["preview"]["sources"], [])
            self.rpc("knowledge", "edit", revision=2, id=self.node, name="Data units",
                     page=1, quote="MB means\nmegabytes")
            self.assertEqual(self.mastery("read")["preview"]["sources"],
                             [{"id": "source_1", "page": 1, "text": "MB means megabytes"}])

    def test_old_unconfirmed_rubric_result_must_be_reviewed_again(self):
        import pdf_mastery

        with patch.object(pdf_mastery, "RUBRIC_VERSION", pdf_mastery.RUBRIC_VERSION - 1):
            started = self.mastery("handoff", **self.question())
            pdf_card_agent.batch(started["token"], 0, strong_rubric())
            self.assertTrue(self.mastery("read")["assessment"]["can_apply"])
        stale = self.mastery("read", attempt=started["request"])["assessment"]
        self.assertEqual(stale["status"], "stale")
        self.assertFalse(stale["can_apply"])
        with self.assertRaisesRegex(pdf_db.PdfError, "can no longer advance"):
            self.mastery("apply", attempt=started["request"])
        self.assertEqual(self.rpc("knowledge", "read")["nodes"][0]["stage"], 0)
        self.assertIn("token", self.mastery("handoff", **self.question()))

    def test_simultaneous_suggestions_do_not_form_a_prerequisite_cycle(self):
        text = "Topic A is needed before Topic B. Topic B is needed before Topic X. Topic X is needed before Topic A."
        with self.extra_book("prerequisite-practice", text):
            # The extra book's first card is "Topic"; use distinct named concepts here.
            x = self.rpc("knowledge", "add", revision=1, name="Topic X", page=1)["selected"]
            a = self.rpc("knowledge", "add", revision=2, name="Topic A", page=1)["selected"]
            b = self.rpc("knowledge", "add", revision=3, name="Topic B", page=1)["selected"]
            self.rpc("knowledge", "link", revision=4, source=a, target=b, relation="requires", weight=2)
            scope = dict(node=x, revision=5, first=1, last=1)
            preview = self.links("preview", **scope)
            started = self.links("start", **scope, stamp=preview["stamp"])
            packet = pdf_card_agent.batch(started["token"])
            by_id = {c["id"]: c["evidence"][0] for c in packet["candidates"]}
            proposal = {"edges": [
                {"candidate": a, "relation": "requires", "direction": "from_new", "excerpt": by_id[a],
                 "quote": "Topic X is needed before Topic A.", "reason": "Topic X precedes Topic A."},
                {"candidate": b, "relation": "requires", "direction": "to_new", "excerpt": by_id[b],
                 "quote": "Topic B is needed before Topic X.", "reason": "Topic B precedes Topic X."},
            ]}
            pdf_card_agent.batch(started["token"], 0, proposal)
            staged = self.links("status", request=started["request"])["edges"]
            self.assertEqual([(e["source"], e["target"]) for e in staged], [(x, a)])
            accepted = self.links("accept", request=started["request"], ids=[staged[0]["id"]])
            self.assertTrue(accepted["ok"])
            self.assertEqual(len(accepted["graph"]["edges"]), 2)
