"""Runtime ownership through real local entry points and disposable PDFs."""

import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
SERVER = ROOT / "server" / "mcp_server.py"


@unittest.skipUnless(NODE and os.name == "posix", "requires Node and POSIX process cleanup")
class TestRuntimeScope(unittest.TestCase):
    def setUp(self):
        import pymupdf

        tmp = tempfile.TemporaryDirectory(prefix="reader-runtime-scope-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.books = [self.root / "book-a.pdf", self.root / "book-b.pdf"]
        for index, path in enumerate(self.books):
            with pymupdf.open() as pdf:
                pdf.new_page().insert_text((72, 72), f"Sample document {index}")
                pdf.save(path)
        # Avoid relying on a running personal server, user credentials or a real host.
        self.env = {**os.environ, "HOME": str(self.root), "PDF_READER_HOST": "standalone",
                    "PDF_READER_NODE": NODE, "PDF_READER_PYTHON": sys.executable,
                    "PDF_READER_AI_PROVIDER": "disabled"}
        for key in ("PDF_READER_RUN_DIR", "PDF_READER_GATEWAY_PROTOCOL", "PDF_READER_GATEWAY_RUN_DIR"):
            self.env.pop(key, None)

    def cli(self, env, tool, **args):
        return subprocess.run([sys.executable, SERVER, "--call", tool, "--args", json.dumps(args)],
                              cwd=self.root, env=env, capture_output=True, text=True, timeout=25)

    def result(self, cp):
        self.assertEqual(cp.returncode, 0, cp.stderr)
        return json.loads(cp.stdout)

    def health(self, url):
        with urllib.request.urlopen(url + "/healthz", timeout=2) as response:
            return json.load(response)

    def opened(self, env, book):
        result = self.result(self.cli(env, "pdf_open", path=str(book), launch_browser=False))
        self.assertTrue(result.get("reader_url"), result.get("reader_warning"))
        parsed = urlsplit(result["reader_url"])
        url = f"{parsed.scheme}://{parsed.netloc}"
        health = self.health(url)
        self.addCleanup(os.kill, health["pid"], signal.SIGTERM)
        return url, health

    def test_default_dirs_follow_libraries_and_same_library_hosts_share(self):
        library_a, library_b = self.root / "Notes α", self.root / "Notes β"
        env_a = {**self.env, "PDF_READER_NOTES_DIR": str(library_a)}
        env_b = {**self.env, "PDF_READER_NOTES_DIR": str(library_b)}
        url_a, health_a = self.opened(env_a, self.books[0])
        url_b, health_b = self.opened(env_b, self.books[1])
        self.assertNotEqual(url_a, url_b)
        self.assertNotEqual(health_a["library_scope"], health_b["library_scope"])
        protocol = health_a["gateway_protocol"]
        for notes, health in ((library_a, health_a), (library_b, health_b)):
            runtime = notes / ".pdfnotes" / "run"
            self.assertEqual((runtime / "library-scope" / "owner").read_text(), health["library_scope"])
            self.assertEqual(json.loads((runtime / f"standalone-v{protocol}.json").read_text())["pid"], health["pid"])

        # The same library reached through a symlink must use the same gateway.
        alias = self.root / "same library"
        alias.symlink_to(library_a, target_is_directory=True)
        another_host = {**env_a, "PDF_READER_NOTES_DIR": str(alias), "PDF_READER_HOST": "deepseek-harness"}
        self.assertEqual(self.result(self.cli(another_host, "pdf_current", include_capture=False))["reader_url"], url_a)
        opened = self.result(self.cli(another_host, "pdf_open", path=str(self.books[0]), launch_browser=False))
        self.assertTrue(opened["reader_url"].startswith(url_a + "/"))
        sidecar = {**env_a, "PDF_READER_HOST": "antigravity"}
        self.result(self.cli(sidecar, "pdf_open", path=str(self.books[0]), launch_browser=False))
        self.assertTrue((library_a / ".pdfnotes" / "run" / f"open_request-sidecar-v{protocol}.json").is_file())

    def test_explicit_dir_rejects_a_different_library_and_ignores_legacy_state(self):
        runtime = self.root / "explicit run"
        runtime.mkdir()
        legacy = runtime / "state.json"
        legacy.write_text('{"page": 7}', encoding="utf-8")
        env_a = {**self.env, "PDF_READER_RUN_DIR": str(runtime), "PDF_READER_NOTES_DIR": str(self.root / "notes-a")}
        env_b = {**env_a, "PDF_READER_NOTES_DIR": str(self.root / "notes-b")}
        url, health = self.opened(env_a, self.books[0])
        self.assertIsNone(self.result(self.cli(env_a, "pdf_current", include_capture=False))["page"])
        self.assertEqual(json.loads(legacy.read_text()), {"page": 7})
        owner = (runtime / "library-scope" / "owner").read_text()
        self.assertEqual(owner, health["library_scope"])

        self.assertIsNone(self.result(self.cli(env_b, "pdf_current", include_capture=False))["reader_url"])
        refused = self.cli(env_b, "pdf_open", path=str(self.books[1]), launch_browser=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("Choose a different PDF_READER_RUN_DIR", refused.stderr)
        self.assertFalse(Path(env_b["PDF_READER_NOTES_DIR"]).exists())
        native = subprocess.run([NODE, ROOT / "sidecars" / "reader" / "main.mjs", "--standalone", "--self-test"],
                                cwd=self.root, env=env_b, capture_output=True, text=True, timeout=5)
        self.assertNotEqual(native.returncode, 0)
        self.assertIn("Choose a different PDF_READER_RUN_DIR", native.stderr)
        self.assertEqual((runtime / "library-scope" / "owner").read_text(), owner)
        self.assertEqual(self.health(url), health)
