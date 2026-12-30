"""The reader's private default is separate from ordinary preferences and chat history."""

import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SERVER = Path(__file__).resolve().parents[1] / "server"
SCOPE = "1" * 64
TARGET = {"agent": "dsh", "agentName": "DeepSeek Harness",
          "model": '["deepseek-account","deepseek-flash"]', "modelLabel": "DeepSeek Flash (Account)",
          "effort": "off", "effortLabel": "Off", "workspace": "项目"}
EMPTY = {"version": None, "target": None}
WRITE = {"op": "set", "scope": SCOPE, "version": None, "identity": "2" * 64, "target": TARGET}


class TestOrcaDefaults(unittest.TestCase):
    def setUp(self):
        with patch.object(sys, "path", [str(SERVER), *sys.path]):
            import pdf_store
        self.store = pdf_store
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.addCleanup(pdf_store.refresh_paths)
        env = patch.dict(os.environ, PDF_READER_NOTES_DIR=str(self.root / "notes"),
                         PDF_READER_RUN_DIR=str(self.root / "run"))
        env.start()
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()

    def rpc(self, **changes):
        return self.store._dispatch_rpc("reader_orca_default", {"op": "get", "scope": SCOPE, **changes})

    def test_isolated_private_record_and_conditional_replacement(self):
        self.assertEqual(self.rpc(), EMPTY)
        saved = self.rpc(**WRITE)
        self.assertRegex(saved["version"], r"^[0-9a-f]{64}$")
        self.assertEqual(saved["target"], TARGET)
        self.assertEqual(self.rpc(), saved)
        self.assertEqual(self.rpc(scope="3" * 64), EMPTY)
        with patch.dict(os.environ, PDF_READER_NOTES_DIR=str(self.root / "other")):
            self.store.refresh_paths()
            self.assertEqual(self.rpc(), EMPTY)
        self.store.refresh_paths()
        path, = self.store.DATA_DIR.rglob("*.json")
        self.assertNotIn(str(self.root), path.read_text("utf-8"))
        if os.name != "nt":
            for file in path.parent.iterdir():
                self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600, file.name)
        self.assertEqual(self.rpc(**WRITE), {"code": "conflict"})
        replaced = self.rpc(**{**WRITE, "version": saved["version"]})
        self.assertNotEqual(replaced["version"], saved["version"])
        self.assertEqual(self.rpc(op="clear", version=saved["version"]), {"code": "conflict"})
        self.assertEqual(self.rpc(), replaced)
        cleared = self.rpc(op="clear", version=replaced["version"])
        self.assertRegex(cleared["version"], r"^[0-9a-f]{64}$")
        self.assertNotEqual(cleared["version"], replaced["version"])
        self.assertEqual(cleared, {"version": cleared["version"], "target": None})
        self.assertEqual(set(json.loads(path.read_bytes())), {"format", "nonce", "version"})
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(self.rpc(**WRITE), {"code": "conflict"})
        self.assertEqual(self.rpc(), cleared)
        self.assertEqual(self.rpc(**{**WRITE, "version": cleared["version"]})["target"], TARGET)

    def test_damage_and_failed_replacement_do_not_disclose_or_replace_prior_data(self):
        saved = self.rpc(**WRITE)
        path, = self.store.DATA_DIR.rglob("*.json")
        before = path.read_bytes()

        def fail(source, destination):
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE(Path(source).stat().st_mode), 0o600)
            raise OSError("private path")

        files = set(path.parent.iterdir())
        with patch("os.replace", side_effect=fail):
            self.assertEqual(self.rpc(**{**WRITE, "version": saved["version"]}), {"code": "storage"})
            self.assertEqual(self.rpc(op="clear", version=saved["version"]), {"code": "storage"})
        self.assertEqual(files, set(path.parent.iterdir()))
        self.assertEqual(self.rpc(), saved)
        for damaged in (b"{", before.replace(b"DeepSeek Flash", b"wrong model"), b"[]" * 50000):
            path.write_bytes(damaged)
            self.assertEqual(self.rpc(), {"code": "storage"})
            self.assertEqual(self.rpc(**WRITE), {"code": "storage"})
            self.assertEqual(self.rpc(op="clear", version=saved["version"]), {"code": "storage"})
            self.assertEqual(path.read_bytes(), damaged)

    @unittest.skipIf(os.name == "nt", "requires POSIX symlinks")
    def test_foreign_or_linked_records_are_not_returned_or_overwritten(self):
        saved = self.rpc(**WRITE)
        path, = self.store.DATA_DIR.rglob("*.json")
        other = self.rpc(**{**WRITE, "scope": "3" * 64})
        foreign, = set(self.store.DATA_DIR.rglob("*.json")) - {path}
        path.write_bytes(foreign.read_bytes())
        self.assertEqual(self.rpc(), {"code": "storage"})
        path.unlink()
        path.symlink_to(foreign)
        self.assertEqual(self.rpc(), {"code": "storage"})
        self.assertEqual(self.rpc(op="clear", version=saved["version"]), {"code": "storage"})
        self.assertEqual(self.rpc(scope="3" * 64), other)

    def test_multiple_workers_cannot_both_replace_the_same_version(self):
        saved = self.rpc(**WRITE)
        update = {**WRITE, "version": saved["version"]}
        clear = {"op": "clear", "scope": SCOPE, "version": saved["version"]}
        children = []
        try:
            for params in [update, clear]:
                child = subprocess.Popen([sys.executable, "-u", SERVER / "pdf_store.py", "--stdio-worker"],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         encoding="utf-8")
                children.append(child)
                child.stdin.write(json.dumps({"id": 1, "method": "reader_orca_default", "params": params}) + "\n")
                child.stdin.flush()
            replies = [json.loads(child.communicate(timeout=10)[0])["result"] for child in children]
        finally:
            for child in children:
                if child.poll() is None:
                    child.kill()
                    child.communicate()
        self.assertEqual(replies.count({"code": "conflict"}), 1)
        self.assertIn(self.rpc(), replies)

    def test_private_rpc_refuses_unrecognized_fields_and_unsafe_strings(self):
        for changes in ({"scope": "../file"}, {"version": ""}, {"identity": "/project"},
                        {"target": {**TARGET, "question": "secret"}},
                        {"target": {**TARGET, "workspace": "QA /private/project"}},
                        {"target": {**TARGET, "modelLabel": "orca_session_id:secret"}},
                        {"target": {**TARGET, "effort": None}}):
            self.assertEqual(self.rpc(**{**WRITE, **changes}), {"code": "storage"})
        self.assertEqual(self.rpc(), EMPTY)
