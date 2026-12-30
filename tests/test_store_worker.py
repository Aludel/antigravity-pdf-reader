"""A failed local store process must not crash the reader or replay an uncertain write."""

import json
import os
import re
import select
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from contextlib import suppress
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")


class TestStoreProtocol(unittest.TestCase):
    def test_verify_reader_edition_checks_disk_without_registering_replacement(self):
        import pymupdf

        with patch.object(sys, "path", [str(ROOT / "server"), *sys.path]), tempfile.TemporaryDirectory() as directory:
            import pdf_store

            root = Path(directory)
            book = root / "sample.pdf"
            with pymupdf.open() as pdf:
                pdf.new_page()
                pdf.save(book)
            try:
                with patch.dict(os.environ, PDF_READER_NOTES_DIR=str(root / "notes"),
                                PDF_READER_RUN_DIR=str(root / "run")):
                    pdf_store.refresh_paths()
                    doc = pdf_store.register_doc(str(book))
                    params = {"doc": doc["id"], "verify_fp": doc["fp"]}
                    self.assertEqual(pdf_store._dispatch_rpc("get_doc", params), {"verified_pages": 1})
                    stale = {"verified_pages": None}
                    self.assertEqual(pdf_store._dispatch_rpc("get_doc", {**params, "verify_fp": "0" * 64}), stale)
                    replacement = root / "other.pdf"
                    replacement.write_bytes(book.read_bytes() + b"\n% new edition")
                    replacement.replace(book)
                    self.assertEqual(pdf_store._dispatch_rpc("get_doc", params), stale)
                    book.unlink()
                    self.assertEqual(pdf_store._dispatch_rpc("get_doc", params), stale)
                    self.assertEqual(pdf_store.get_doc(doc["id"])["fp"], doc["fp"])
            finally:
                pdf_store.refresh_paths()

    def test_each_reader_method_has_one_registration(self):
        with patch.object(sys, "path", [str(ROOT / "server"), *sys.path]):
            import pdf_store

        expected = """
            reader_preferences reader_orca_default reader_chat graph_run graph_batch book_index knowledge_mastery
            agent_links knowledge_links knowledge ensure_book_project list_docs get_doc register_doc
            update_doc forget_doc load_doc_bundle load_items upsert_item delete_item save_anchor
            write_markdown export_annotated_pdf read_ocr_cache read_native_annots poll_sigs
            tray_list tray_add tray_update tray_remove tray_clear tray_handoff ai_task_create
            ai_claim_direct ai_revoke_view ai_task_update ai_task_list ai_task_get ai_task_cancel
            ai_task_fail ai_task_expire_stale ai_task_complete notes_my_read notes_my_write
            notes_my_confirm save_upload
        """.split()
        # Check before expansion too: merging dictionaries silently hides duplicate names.
        declared = ["reader_preferences", "reader_orca_default", *pdf_store.pdf_rpc_library.ROUTES,
                    *pdf_store.pdf_rpc_knowledge.ROUTES, *pdf_store.pdf_rpc_tasks.ROUTES]
        self.assertCountEqual(declared, expected)
        self.assertCountEqual(pdf_store._RPC_METHODS, expected)
        for name in expected:
            self.assertTrue(callable(pdf_store._RPC_METHODS[name]), name)

    def test_dispatch_rejects_unregistered_helper_without_calling_it(self):
        with patch.object(sys, "path", [str(ROOT / "server"), *sys.path]):
            import pdf_store

        with patch.object(pdf_store, "refresh_paths") as refresh_paths:
            with self.assertRaisesRegex(pdf_store.PdfError, "^Unknown RPC method: refresh_paths$"):
                pdf_store._dispatch_rpc("refresh_paths", None)
            refresh_paths.assert_not_called()

    def test_unknown_method_cannot_invoke_storage_helpers_or_disrupt_the_next_request(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env = {**os.environ, "PDF_READER_NOTES_DIR": str(root / "notes"),
                   "PDF_READER_RUN_DIR": str(root / "run")}
            requests = [
                {"id": "private", "method": "refresh_paths"},
                {"id": "bad", "method": "reader_preferences", "params": {"seed": {"night": 1}}},
                {"id": "ok", "method": "reader_preferences", "params": {"seed": {"night": False}}},
                {"id": 4, "method": "reader_preferences", "params": []},
            ]
            result = subprocess.run(
                [sys.executable, "-u", ROOT / "server/pdf_store.py", "--stdio-worker"],
                input="".join(json.dumps(r) + "\n" for r in requests), cwd=root, env=env,
                capture_output=True, text=True, check=True, timeout=10,
            )
            saved = {"ok": True, "preferences": {"night": False}}
            self.assertEqual([json.loads(line) for line in result.stdout.splitlines()], [
                {"id": "private", "ok": False, "error": "Unknown RPC method: refresh_paths"},
                {"id": "bad", "ok": False, "error": "Invalid reader preferences"},
                {"id": "ok", "ok": True, "result": saved},
                {"id": 4, "ok": True, "result": saved},
            ])


@unittest.skipUnless(NODE and os.name == "posix", "requires POSIX pipe behavior")
class TestStoreWorker(unittest.TestCase):
    def test_broken_pipe_fails_once_and_late_exit_does_not_poison_recovery(self):
        import pymupdf

        with tempfile.TemporaryDirectory(prefix="reader-store-worker-") as directory:
            root = Path(directory)
            book = root / "book.pdf"
            with pymupdf.open() as pdf:
                pdf.new_page().add_text_annot((100, 100), "local test note")
                pdf.save(book)

            fixture = root / "fault_worker.py"
            fixture.write_text("""
import json
import os
import signal
import sys
import time
from pathlib import Path

run = Path(os.environ["PDF_READER_RUN_DIR"])
first = run / "fixture-first"
second = run / "fixture-restarted"
old_exit = run / "fixture-old-exiting"

def wait_for(file):
    deadline = time.monotonic() + 7
    while not file.exists():
        if time.monotonic() >= deadline:
            raise RuntimeError(f"missing fixture marker: {file.name}")
        time.sleep(.01)

if not first.exists():
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    request = json.loads(sys.stdin.readline())
    print(json.dumps({"id": request["id"], "ok": True, "result": {"docs": []}}), flush=True)
    os.close(sys.stdin.fileno())
    first.touch()
    # Still alive when the replacement starts, as can happen during shutdown.
    wait_for(second)
    sys.stdout.write("{")
    sys.stdout.flush()
    old_exit.touch()
    sys.exit(23)

second.touch()
wait_for(old_exit)
# Let the gateway process the original worker's exit before completing this request.
time.sleep(.15)
os.execv(sys.executable, [sys.executable, *sys.argv[1:]])
""", encoding="utf-8")
            launcher = root / "python-worker"
            command = shlex.join([sys.executable, str(fixture)])
            launcher.write_text(f'#!/bin/sh\nexec {command} "$@"\n', encoding="utf-8")
            launcher.chmod(0o700)
            run = root / "run"
            env = {**os.environ, "PDF_READER_NOTES_DIR": str(root / "notes"), "PDF_READER_RUN_DIR": str(run),
                   "PDF_READER_PYTHON": str(launcher), "PDF_READER_HOST": "standalone"}
            with subprocess.Popen([NODE, ROOT / "sidecars/reader/main.mjs", "--standalone"], cwd=root, env=env,
                                  start_new_session=True, stdout=subprocess.PIPE, text=True) as gateway:
                try:
                    self.assertTrue(select.select([gateway.stdout], [], [], 8)[0], "gateway did not start")
                    stdout = gateway.stdout.readline()
                    url = re.search(r"http://127\.0\.0\.1:\d+", stdout)[0]
                    with urllib.request.urlopen(url + "/preload.js", timeout=3) as response:
                        token = re.search(r"'x-pdf-reader-token': '([a-f0-9]+)'", response.read().decode())[1]

                    def post(path, data):
                        req = urllib.request.Request(url + path, data=json.dumps(data).encode(),
                                                     headers={"x-pdf-reader-token": token, "Content-Type": "application/json"})
                        with urllib.request.urlopen(req, timeout=6) as response:
                            return json.load(response)

                    self.assertTrue(post("/api/library", {})["ok"])
                    marker = run / "fixture-first"
                    deadline = time.monotonic() + 5
                    while not marker.exists() and time.monotonic() < deadline:
                        time.sleep(.01)
                    self.assertTrue(marker.is_file(), "worker did not close its pipe")
                    failed = post("/api/open", {"path": str(book)})
                    self.assertFalse(failed["ok"], failed)
                    self.assertIn("worker", failed["error"])
                    self.assertFalse((run / "fixture-restarted").exists(), "the failed write must not be retried")
                    self.assertIsNone(gateway.poll())
                    self.assertEqual(post("/api/library", {})["docs"], [])
                    self.assertTrue((run / "fixture-old-exiting").is_file())
                    opened = post("/api/open", {"path": str(book)})
                    notes = post("/api/doc/native-annots", {"doc": opened["doc"]["id"], "fp": opened["doc"]["fp"]})
                    self.assertEqual([item["comment"] for item in notes["items"]], ["local test note"])
                finally:
                    with suppress(ProcessLookupError):
                        os.killpg(gateway.pid, signal.SIGKILL)
                    gateway.wait(timeout=5)
