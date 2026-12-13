"""Install into a disposable home, never update a developer's host configuration."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BASH = shutil.which("bash")


@unittest.skipUnless(BASH and os.name == "posix", "requires Bash installer")
class TestInstallers(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="reader-installer-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / "home"
        self.host = self.home / ".dsh"
        self.source = self.root / "reader # original"
        for rel in ("bin", "skills", "sidecars/reader/vendor/katex"):
            shutil.copytree(ROOT / rel, self.source / rel)
        self.env = {**os.environ, "HOME": str(self.home), "XDG_CONFIG_HOME": str(self.home / ".config"),
                    "DSH_HOME": str(self.host), "PATH": os.pathsep.join((str(Path(sys.executable).parent), os.environ["PATH"]))}

    def install(self, target):
        return subprocess.run([BASH, self.source / "bin/install.sh", "--target", target],
                              cwd=self.root, env=self.env, capture_output=True, text=True, timeout=20)

    def assert_installed(self, target):
        result = self.install(target)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_installs_both_complete_skill_trees_in_each_host(self):
        self.assert_installed("claude-desktop")
        self.assert_installed("deepseek-harness")
        for dest in (self.home / ".claude/skills", self.host / "skills", self.home / ".agents/skills"):
            for skill in ("pdf-reader", "pdf-init"):
                origin = self.source / "skills" / skill
                for path in origin.rglob("*"):
                    if path.is_file():
                        self.assertEqual((dest / skill / path.relative_to(origin)).read_bytes(), path.read_bytes())

    def test_reinstall_relocates_legacy_cordis_entry_and_keeps_settings(self):
        (self.host).mkdir(parents=True)
        cordis = self.host / "cordis.patch.yml"
        before = "# My other tools\n- insert:\n    - id: keep-this\n      name: fixture.other\n"
        cordis.write_text(before + """
- insert:
    - id: pdf-reader-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pdf_reader_mcp
        transport: stdio
        command: node
        args:
          - /old checkout with spaces/bin/mcp-launcher.mjs
        env:
          PDF_READER_HOST: deepseek-harness
          PDF_READER_NOTES_DIR: /my notes
""", encoding="utf-8")
        mcp = self.host / "mcp.json"
        mcp.write_text(json.dumps({"mcpServers": {"pdf_reader_mcp": {"env": {"PDF_READER_NOTES_DIR": "/my notes"}},
                                                  "keep-this": {"command": "true"}}}))
        for source in (self.source, self.root / "reader # relocated"):
            if source != self.source:
                self.source.rename(source)
                self.source = source
            self.assert_installed("deepseek-harness")
            text = cordis.read_text("utf-8")
            self.assertTrue(text.startswith(before))
            self.assertEqual(text.count("id: pdf-reader-mcp"), 1)
            self.assertIn("PDF_READER_NOTES_DIR: /my notes", text)
            scalar = re.search(r"(?m)^          - (.+)$", text).group(1)
            launcher = str(source / "bin/mcp-launcher.mjs")
            # JSON string literals are safe YAML double-quoted scalars.
            self.assertEqual(json.loads(scalar), launcher)
            servers = json.loads(mcp.read_text())["mcpServers"]
            self.assertEqual(servers["pdf_reader_mcp"]["args"], [launcher])
            self.assertEqual(servers["pdf_reader_mcp"]["env"]["PDF_READER_NOTES_DIR"], "/my notes")
            self.assertEqual(servers["keep-this"]["command"], "true")
        self.assertTrue(list(self.host.glob("cordis.patch.yml.bak.*")))

    def test_custom_cordis_entry_is_not_rewritten_or_duplicated(self):
        self.host.mkdir(parents=True)
        cordis = self.host / "cordis.patch.yml"
        custom = "- insert:\n    - id: pdf-reader-mcp\n      name: custom-reader\n"
        cordis.write_text(custom)
        refused = self.install("deepseek-harness")
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("update its launcher path manually", refused.stderr)
        self.assertEqual(cordis.read_text(), custom)
        self.assertFalse((self.host / "mcp.json").exists())
