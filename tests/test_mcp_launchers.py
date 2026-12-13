"""Launcher regressions with isolated distribution metadata, never the user's PDFs or notes."""
import hashlib
import json
import os
import re
import shlex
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
BASH = shutil.which("bash")


class TestLaunchers(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = {
            **os.environ,
            "HOME": str(self.home),
            "PYTHONPATH": str(self.home),
            "PDF_READER_PYTHON": sys.executable,
            "PDF_READER_NOTES_DIR": str(self.home / "notes"),
            "PDF_READER_RUN_DIR": str(self.home / "run"),
        }
        self.env.pop("PDF_READER_ENGINE", None)
        if os.name == "posix":
            # Keep host uv out of the test, even if a probe fails unexpectedly.
            (self.home / "dirname").symlink_to(shutil.which("dirname"))
            self.env["PATH"] = str(self.home)
        for name in ("mcp", "pymupdf", "pypdf"):
            (self.home / f"{name}.py").touch()

    def install(self, name, version):
        info = self.home / f"{name}-1.dist-info"
        info.mkdir(exist_ok=True)
        (info / "METADATA").write_text(f"Name: {name}\nVersion: {version}\n", encoding="utf-8")

    def run_cli(self, *cmd):
        return subprocess.run(cmd, env=self.env, cwd=self.home, capture_output=True, text=True, timeout=15)

    def test_probe_accepts_post_releases_but_enforces_bounds(self):
        for mcp, pymupdf, engine in (
            ("1.26.post1", "1.25.0.post2+local", "pymupdf"),
            ("1.26.0", "1.24.9.post5", "pypdf"),
            ("1.26.0", "invalid", "pypdf"),
            ("1.25.9.post1", "1.25.0", None),
            ("2.0.0.post1", "1.25.0", None),
            ("1.27.0rc1", "1.25.0", None),
        ):
            with self.subTest(mcp=mcp, pymupdf=pymupdf):
                self.install("mcp", mcp)
                self.install("pymupdf", pymupdf)
                result = self.run_cli(sys.executable, ROOT / "bin/check-python.py")
                self.assertEqual(result.returncode == 0, engine is not None, result.stderr)
                self.assertEqual(result.stdout.strip(), engine or "")

    @unittest.skipUnless(os.name == "posix" and NODE and BASH, "requires Node and Bash")
    def test_launchers_read_with_pypdf_despite_importable_old_pymupdf(self):
        self.install("mcp", "1.26.0")
        self.install("pymupdf", "1.24.9")
        (self.home / "pypdf.py").write_text(
            "class PdfReader:\n"
            "    is_encrypted = False\n"
            "    def __init__(self, path): self.pages = [self]\n"
            "    def extract_text(self): return 'read via pypdf'\n", encoding="utf-8",
        )
        pdf = self.home / "sample.pdf"
        pdf.write_bytes(b"%PDF-1.7\n%%EOF")
        for binary, launcher in ((NODE, "mcp-launcher.mjs"), (BASH, "run-mcp-server.sh")):
            with self.subTest(launcher=launcher):
                result = self.run_cli(binary, ROOT / "bin" / launcher, "--call", "pdf_read",
                                      "--args", json.dumps({"doc": str(pdf), "pages": "1"}))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("read via pypdf", result.stdout)

    @unittest.skipUnless(os.name == "posix" and NODE and BASH, "requires Node and Bash")
    def test_setup_commands_find_packaged_requirements_outside_plugin(self):
        self.install("mcp", "2.0.0")
        plugin = self.home / "reader's $plugin"
        shutil.copytree(ROOT / "bin", plugin / "bin")
        requirements = plugin / "requirements.txt"
        shutil.copyfile(ROOT / "requirements.txt", requirements)
        for binary, script, args in (
            (NODE, "mcp-launcher.mjs", []),
            (BASH, "run-mcp-server.sh", []),
            (BASH, "install.sh", ["--target", "antigravity", "--dry-run"]),
        ):
            with self.subTest(script=script):
                result = self.run_cli(binary, plugin / "bin" / script, *args)
                self.assertEqual(result.returncode, 0 if args else 1, result.stderr)
                output = result.stdout if args else result.stderr
                self.assertIn("pip install -r ", output)
                self.assertEqual(
                    [str(Path(p).resolve()) for p in shlex.split(output.split("pip install -r ")[-1])],
                    [str(requirements.resolve())],
                )



@unittest.skipUnless(os.name == "posix" and NODE and BASH and shutil.which("which"), "requires Node and POSIX launchers")
class TestGatewayInterpreter(unittest.TestCase):
    def test_both_launchers_use_the_validated_fallback_in_the_worker(self):
        import pymupdf

        with tempfile.TemporaryDirectory(prefix="reader-gateway-python-") as path:
            root = Path(path)
            fixtures = root / "bin"
            fixtures.mkdir()
            for name in ("dirname", "which"):
                (fixtures / name).symlink_to(shutil.which(name))
            (fixtures / "python3").symlink_to(sys.executable)
            bad_python = fixtures / "invalid-python3"
            bad_python.write_text("#!/bin/sh\nexit 73\n", encoding="utf-8")
            bad_python.chmod(0o700)
            pdf_path = root / "sample.pdf"
            with pymupdf.open() as book:
                book.new_page().add_text_annot((96, 96), "Fixture native comment")
                book.save(pdf_path)
            for binary, entry in ((NODE, "mcp-launcher.mjs"), (BASH, "run-mcp-server.sh")):
                with self.subTest(entry=entry):
                    env = {**os.environ, "HOME": str(root), "PATH": str(fixtures),
                           "PDF_READER_PYTHON": str(bad_python), "PDF_READER_NODE": NODE,
                           "PDF_READER_NOTES_DIR": str(root / entry / "notes"),
                           "PDF_READER_RUN_DIR": str(root / entry / "run"), "PDF_READER_HOST": "standalone"}
                    args = {"path": str(pdf_path), "launch_browser": False}
                    result = subprocess.run([binary, ROOT / "bin" / entry, "--call", "pdf_open", "--args", json.dumps(args)],
                                            cwd=root, env=env, capture_output=True, text=True, timeout=25)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    opened = json.loads(result.stdout)
                    self.assertTrue(opened["reader_url"], opened.get("reader_warning"))
                    uri = urlsplit(opened["reader_url"])
                    url = f"{uri.scheme}://{uri.netloc}"
                    with urllib.request.urlopen(url + "/healthz", timeout=4) as response:
                        pid = json.load(response)["pid"]
                    try:
                        with urllib.request.urlopen(url + "/preload.js", timeout=4) as response:
                            token = re.search(r"'x-pdf-reader-token': '([a-f0-9]+)'", response.read().decode()).group(1)
                        request = urllib.request.Request(url + "/api/doc/native-annots",
                                                         data=json.dumps({"doc": opened["doc_id"],
                                                                          "fp": hashlib.sha256(pdf_path.read_bytes()).hexdigest()}).encode(),
                                                         headers={"x-pdf-reader-token": token, "Content-Type": "application/json"})
                        with urllib.request.urlopen(request, timeout=4) as response:
                            data = json.load(response)
                        self.assertEqual([item["comment"] for item in data.get("items", [])], ["Fixture native comment"], data)
                    finally:
                        os.kill(pid, signal.SIGTERM)
