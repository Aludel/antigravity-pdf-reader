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

    def book(self, name, text=SOURCE):
        import pymupdf
        file = self.root / (name + ".pdf")
        with pymupdf.open() as d:
            page = d.new_page()
            page.insert_text((50, 60), text)
            page.insert_text((50, 100), name)
            d.save(file)
        doc = pdf_store.register_doc(str(file))
        base = {"doc": doc["id"], "fp": doc["fp"]}
        started = pdf_store._dispatch_rpc("book_index", {**base, "op": "start", "first": 1, "last": 1})
        pdf_store._dispatch_rpc("book_index", {**base, "op": "advance", "token": started["job"]["token"], "next_page": 1})
        graph = pdf_store._dispatch_rpc("knowledge", {**base, "op": "add", "revision": 0, "page": 1,
            "name": "Gradient descent", "origin": "method", "quote": text})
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

    def test_manual_stage_rollback_is_scoped_revision_checked_and_persistent(self):
        doc, node = self.doc, self.node
        base = {"doc": doc["id"], "fp": doc["fp"], "id": node, "delta": True}
        rpc = lambda op, **fields: pdf_store._dispatch_rpc("knowledge", {**base, "op": op, **fields})
        extra = rpc("add", revision=1, page=1, name="Unaffected")["selected"]
        rpc("learn", revision=2)
        rpc("review", revision=3)
        rpc("mention", revision=4)
        for stage in (True, "2", 0, 3, None):
            with self.subTest(stage=stage), self.assertRaisesRegex(pdf_store.PdfError, "roll back"):
                rpc("review_rollback", revision=5, expected_stage=stage)
        with self.assertRaisesRegex(pdf_store.PdfError, "invalid learning stage"):
            rpc("review_rollback", revision=5, expected_stage=1)
        result = rpc("review_rollback", revision=5, expected_stage=2)
        self.assertEqual((result["revision"], result["selected"]), (6, node))
        self.assertEqual((result["changed_node"]["stage"], result["changed_node"]["mentions"]), (1, 1))
        with self.assertRaisesRegex(pdf_store.PdfError, "changed in another window"):
            rpc("review_rollback", revision=5, expected_stage=2)
        self.assertEqual(rpc("review_rollback", revision=6, expected_stage=1)["changed_node"]["stage"], 0)
        reread = rpc("read")  # a fresh SQLite connection after both commits
        self.assertEqual([(n["id"], n["stage"], n["mentions"]) for n in reread["nodes"]],
                         [(node, 0, 1), (extra, 0, 0)])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertFalse(pdf_mastery._has_events(conn))

    def test_manual_stage_rollback_retires_affected_ai_proof_without_spending_quota(self):
        doc, node = self.doc, self.node
        base = {"doc": doc["id"], "fp": doc["fp"], "id": node}
        rpc = lambda op, **fields: pdf_store._dispatch_rpc("knowledge", {**base, "op": op, **fields})

        self.req("settings", enabled=True, auto_mark=True)
        learned = self.question("1")
        self.req("start", **learned)
        self.assertTrue(self.req("finish", **learned, response=grade())["changed"])
        opens = self.clock + pdf_mastery.REVIEW_DELAY_SECONDS
        self.clock = opens
        reviewed = self.question("2", REVIEW)
        self.req("start", **reviewed)
        self.req("finish", **reviewed, response=grade(REVIEW))
        self.req("apply", attempt=reviewed["attempt"])
        pending = self.question("3", REVIEW + " Use a smaller step in a steep valley.")
        self.req("start", **pending, practice=True)
        used = self.req("read")["budget"]["used"]
        revision = rpc("read")["revision"]
        with patch.object(pdf_mastery, "invalidate_progress", side_effect=pdf_store.PdfError("fixture rollback")):
            with self.assertRaisesRegex(pdf_store.PdfError, "fixture rollback"):
                rpc("review_rollback", revision=revision, expected_stage=2)
        self.assertEqual(self.stage(), 2)
        self.assertEqual(self.req("read", attempt=pending["attempt"])["assessment"]["status"], "pending")
        result = rpc("review_rollback", revision=revision, expected_stage=2)
        self.assertTrue(self.req("read", attempt=reviewed["attempt"])["assessment"]["undone"])
        self.assertEqual(self.req("finish", **pending, response=grade(REVIEW))["assessment"]["status"], "stale")
        self.assertEqual(self.req("read")["preview"]["review_window"],
                         {"not_before": opens, "practice_only": False})
        rpc("review_rollback", revision=result["revision"], expected_stage=1)
        self.assertTrue(self.req("read", attempt=learned["attempt"])["assessment"]["undone"])
        self.assertFalse(self.req("read", attempt=reviewed["attempt"])["assessment"]["can_apply"])
        self.assertEqual(self.req("read")["budget"]["used"], used)
        # Marking learned manually later must not inherit a discarded AI review window.
        rpc("learn", revision=result["revision"] + 1)
        self.assertEqual(self.req("read")["preview"]["review_window"],
                         {"not_before": None, "practice_only": True})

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

    def test_completed_assessment_does_not_cache_meaningful_case_changes(self):
        source = "A megabyte equals eight megabits; MB means megabytes. Mb means megabits."
        book = self.book("data-units", source)
        self.req("settings", enabled=True, auto_mark=False, book=book)
        correct = "A byte has eight bits, so when comparing transfer rates 1 MB = 8 Mb."
        changed = correct.replace("MB = 8 Mb", "Mb = 8 MB")
        self.assertEqual(pdf_mastery._canon(correct), pdf_mastery._canon(changed))
        first = self.question("1", correct, book=book)
        self.assertTrue(self.req("start", **first)["send"])
        with self.assertRaisesRegex(pdf_store.PdfError, "different request"):
            self.req("start", **{**first, "answer": changed})
        rubric = json.dumps({
            "core": {"status": "covered", "source_id": "source_1",
                     "source_quote": "A megabyte equals eight megabits", "answer_quote": "A byte has eight bits"},
            "application": {"status": "covered", "source_id": "source_1",
                            "source_quote": "MB means megabytes", "answer_quote": "1 MB = 8 Mb"},
        })
        self.assertTrue(self.req("finish", **first, response=rubric)["assessment"]["can_apply"])
        self.assertFalse(self.req("start", **self.question("2", correct, book=book))["send"])
        revised = self.req("start", **self.question("3", changed, book=book))
        self.assertTrue(revised["send"])
        self.assertEqual(revised["packet"]["answer"], changed)
        self.assertEqual(self.req("read", book=book)["budget"]["used"], 2)

    def test_preupgrade_pending_finishes_but_cannot_populate_exact_cache(self):
        self.req("settings", enabled=True, auto_mark=False)
        attempt = self.question("1")
        doc, node = self.doc, self.node
        generation = self.req("read")["settings"]["generation"]
        with contextlib.closing(pdf_store._open_rw()) as conn, conn:
            conn.execute(pdf_mastery._TABLE.replace(" answer_exact_hash TEXT,", ""))
            conn.execute("""INSERT INTO mastery_assessments
                (id,doc_id,fp,node_id,context_hash,answer_hash,destination,stage,mentions,generation,auto_mark,status,created_at)
                VALUES (?,?,?,?,?,?,?,0,0,?,0,'pending',?)""",
                         (attempt["attempt"], doc["id"], doc["fp"], node, attempt["context"],
                          pdf_mastery._hash(pdf_mastery._canon(ANSWER)), attempt["destination"], generation, self.clock))
        self.assertEqual(self.req("read")["assessment"]["status"], "pending")
        self.assertFalse(self.req("start", **attempt)["send"])
        self.assertTrue(self.req("finish", **attempt, response=grade())["assessment"]["can_apply"])
        first = self.req("start", **self.question("2"))
        self.assertTrue(first["send"], "No exact digest exists to cache the predecessor's grade")
        with contextlib.closing(pdf_store._open_ro()) as conn:
            rows = list(conn.execute("SELECT answer_exact_hash FROM mastery_assessments ORDER BY rowid"))
        self.assertEqual([r[0] for r in rows], [None, pdf_mastery._exact_answer_hash(ANSWER)])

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
        opens = self.clock + pdf_mastery.REVIEW_DELAY_SECONDS
        self.clock = opens - 1
        preview = self.req("read")["preview"]
        self.assertEqual(preview["review_window"], {"not_before": opens, "practice_only": True})
        early = self.question("6", REVIEW)
        used = self.req("read")["budget"]["used"]
        with self.assertRaisesRegex(pdf_store.PdfError, "Confirm a practice attempt"):
            self.req("start", **early)
        self.assertEqual(self.req("read")["budget"]["used"], used)
        self.assertTrue(self.req("start", **early, practice=True)["send"])
        # A provider returning after the window opens does not make an
        # answer submitted before the window a later retrieval.
        self.clock = opens
        graded = self.req("finish", **early, response=grade(REVIEW))
        self.assertEqual(graded["assessment"]["result"]["verdict"], "strong")
        self.assertFalse(graded["assessment"]["can_apply"])
        self.assertEqual(graded["preview"]["review_window"], {"not_before": opens, "practice_only": False})
        self.assertEqual(self.stage(), 1)
        self.assertFalse(self.req("read", attempt=early["attempt"])["assessment"]["can_apply"])
        with self.assertRaisesRegex(pdf_store.PdfError, "can no longer advance"):
            self.req("apply", attempt=early["attempt"])
        same = self.question("7", ans)
        self.req("start", **same)
        self.assertFalse(self.req("finish", **same, response=grade())["assessment"]["can_apply"])
        later = self.question("8", REVIEW)
        self.assertTrue(self.req("start", **later)["send"])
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

    def test_filler_does_not_turn_copied_rubric_support_into_a_strong_answer(self):
        self.req("settings", enabled=True, auto_mark=True)
        core = "Gradient descent reduces an objective by following the negative gradient"
        tail = "This additional sentence comments on study habits without explaining the method. " * 4
        answer = f"As I write it here, {core}; use a suitable step size. {tail}"
        request = self.question("e", answer)
        rubrics = json.dumps({
            "core": {"status": "covered", "source_id": "source_1",
                     "source_quote": "following the negative gradient", "answer_quote": f"As I write it here, {core}"},
            "application": {"status": "covered", "source_id": "source_1",
                            "source_quote": "use a suitable step size", "answer_quote": "use a suitable step size"},
        })
        self.assertTrue(self.req("start", **request)["send"])
        result = self.req("finish", **request, response=rubrics)
        self.assertEqual(result["assessment"]["result"]["verdict"], "insufficient")
        self.assertFalse(result["changed"])
        self.assertEqual(self.stage(), 0)
        self.assertTrue(pdf_mastery._copied(
            "我在这里加一句话。梯度下降通过沿负梯度方向更新来降低目标函数值。",
            [{"text": "梯度下降通过沿负梯度方向更新来降低目标函数值。"}],
            ["我在这里加一句话。梯度下降通过沿负梯度方向更新来降低目标函数值"]))
        self.assertFalse(pdf_mastery._copied(ANSWER, [{"text": SOURCE}], ["Move against the slope"]))

    def test_mention_only_main_quote_and_mislabeled_pin_are_not_sent(self):
        quote = "Gradient descent is mentioned in this chapter, alongside a number of other topics."
        book = self.book("mention-only", quote)
        doc, node_id = book
        self.req("settings", enabled=True, auto_mark=True, book=book)
        self.assertFalse(self.req("read", book=book)["preview"]["sources"])
        pdf_store._dispatch_rpc("knowledge", {"doc": doc["id"], "fp": doc["fp"], "id": node_id,
            "op": "pin", "revision": 1, "page": 1, "quote": quote, "role": "definition"})
        self.assertFalse(self.req("read", book=book)["preview"]["sources"])
        with self.assertRaisesRegex(pdf_store.PdfError, "No verified source"):
            self.req("start", **self.question("e", book=book))
        self.assertEqual(self.req("read", book=book)["budget"]["used"], 0)
        for excerpt in ("梯度下降是本章提到的一种优化算法。", "本节仅提及梯度下降与牛顿法。",
                        "梯度下降是一种会在第三章介绍的方法。",
                        "This chapter describes gradient descent in section two.",
                        "Gradient descent is a method mentioned in Chapter 2."):
            with self.subTest(excerpt=excerpt):
                self.assertFalse(pdf_mastery._substantive_quote(excerpt))
        self.assertTrue(pdf_mastery._substantive_quote("梯度下降是通过沿负梯度更新参数来降低目标函数的方法。"))
        self.assertTrue(pdf_mastery._substantive_quote("Gradient descent is an iterative method for minimizing a differentiable objective."))
        self.assertTrue(pdf_mastery._substantive_quote("Gradient descent is mentioned above; it reduces the objective by following the negative gradient."))

    def test_verifies_pins_after_stale_first_twelve(self):
        doc = self.doc
        params = {"doc": doc["id"], "fp": doc["fp"], "id": self.node, "page": 1}
        pdf_store._dispatch_rpc("knowledge", {**params, "op": "edit", "revision": 1,
                                             "name": "Gradient descent", "quote": ""})
        for i in range(13):
            pdf_store._dispatch_rpc("knowledge", {**params, "op": "pin", "revision": 2 + i,
                "quote": f"Gradient descent reduces objective number {i} by this invented condition.",
                "role": "definition"})
        pdf_store._dispatch_rpc("knowledge", {**params, "op": "pin", "revision": 15,
                                             "quote": SOURCE, "role": "definition"})
        self.req("settings", enabled=True, auto_mark=False)
        sources = self.req("read")["preview"]["sources"]
        self.assertEqual(sources, [{"id": "source_1", "page": 1, "text": SOURCE}])

    def test_card_deletion_uses_same_transaction_and_keeps_unrelated_attempts_and_budget(self):
        empty_doc, empty_id = self.book("no assessment storage yet")
        pdf_store._dispatch_rpc("knowledge", {"doc": empty_doc["id"], "fp": empty_doc["fp"],
                                              "op": "remove", "id": empty_id, "revision": 1})
        with contextlib.closing(pdf_store._open_ro()) as conn:
            self.assertFalse(pdf_mastery._has_events(conn))
        second = self.book("keep unrelated assessment")
        self.req("settings", enabled=True, auto_mark=False)
        self.req("settings", enabled=True, auto_mark=False, book=second)
        first = self.question("e")
        other = self.question("f", book=second)
        self.req("start", **first)
        self.req("finish", **first, response=grade())
        self.req("start", **other)
        self.req("finish", **other, response=grade())
        params = {"doc": self.doc["id"], "fp": self.doc["fp"], "id": self.node, "op": "remove", "revision": 1}
        with patch.object(pdf_mastery, "purge_card_assessments", side_effect=pdf_store.PdfError("fixture rollback")):
            with self.assertRaisesRegex(pdf_store.PdfError, "fixture rollback"):
                pdf_store._dispatch_rpc("knowledge", params)
        self.assertEqual(self.req("read")["assessment"]["id"], first["attempt"])
        self.assertEqual(pdf_store._dispatch_rpc("knowledge", params)["nodes"], [])
        with contextlib.closing(pdf_store._open_ro()) as conn:
            ids = [r["id"] for r in conn.execute("SELECT id FROM mastery_assessments")]
            self.assertEqual(ids, [other["attempt"]])
        self.assertEqual(self.req("read", book=second)["budget"]["used"], 2)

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

    def test_valid_assessment_json_can_quote_markdown_code_fences(self):
        self.req("settings", enabled=True, auto_mark=False)
        application = "Use a small enough step, as in:\n```\nx -= gradient\n```"
        answer = ANSWER.replace("Use a small enough step", application)
        req = self.question("a", answer)
        self.assertTrue(self.req("start", **req)["send"])
        proposal = json.loads(grade())
        proposal["application"]["answer_quote"] = application
        raw = json.dumps(proposal)
        res = self.req("finish", **req, response=raw)
        self.assertEqual(res["assessment"]["result"]["verdict"], "strong")

    def test_copied_bytearray_mark_and_fenced_json_and_ocr_only_evidence(self):
        # A single 24+ char phrase inside a much longer original explanation must NOT trigger _copied
        # (previously b"\\x01" * block.size inflated sum(copied) by 261x and returned True).
        long_original = (
            "In optimization we adjust weights iteratively by following the negative gradient "
            "while choosing a learning schedule that stays well below the curvature bound so the iterates "
            "converge smoothly toward a stationary basin without oscillating across steep ridges."
        )
        self.assertFalse(pdf_mastery._copied(long_original, [{"text": SOURCE}], []))

        # Fenced JSON grading response should parse cleanly.
        self.req("settings", enabled=True, auto_mark=False)
        req = self.question("f")
        self.assertTrue(self.req("start", **req)["send"])
        fenced = f"Assessment result:\n```json\n{grade()}\n```"
        res = self.req("finish", **req, response=fenced)
        self.assertEqual(res["assessment"]["result"]["verdict"], "strong")

        # Evidence on a scan-only page (empty native text, populated ocr_pages) must still verify.
        import pymupdf
        scan_pdf = self.root / "scan_only.pdf"
        with pymupdf.open() as d:
            d.new_page()
            d.save(scan_pdf)
        scan_doc = pdf_store.register_doc(str(scan_pdf))
        base = {"doc": scan_doc["id"], "fp": scan_doc["fp"]}
        started = pdf_store._dispatch_rpc("book_index", {**base, "op": "start", "first": 1, "last": 1})
        pdf_store._dispatch_rpc("book_index", {**base, "op": "advance", "token": started["job"]["token"], "next_page": 1})
        pdf_store.save_ocr_pages(
            scan_doc["id"], scan_doc["fp"], "zh-Hans,en-US",
            {1: {"text": SOURCE, "blocks": [], "lang": "zh-Hans,en-US"}},
        )
        graph = pdf_store._dispatch_rpc("knowledge", {**base, "op": "add", "revision": 0, "page": 1,
            "name": "Gradient descent", "origin": "method", "quote": SOURCE})
        scan_book = (scan_doc, graph["selected"])
        self.req("settings", enabled=True, auto_mark=False, book=scan_book)
        preview = self.req("read", book=scan_book)["preview"]
        self.assertEqual(preview["sources"], [{"id": "source_1", "page": 1, "text": SOURCE}])
