import importlib.util
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("check_release", ROOT / "scripts" / "check-release.py")
RELEASE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RELEASE)


class ReleaseVersionTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        for name in ("pyproject.toml", *RELEASE.MANIFESTS):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, path)
        self.version = RELEASE.check(self.root)
        self.other = "99.0.0" if self.version != "99.0.0" else "100.0.0"

    def test_accepts_matching_candidate_and_actual_tag(self):
        self.assertEqual(RELEASE.check(self.root, expected=self.version), self.version)
        self.assertEqual(RELEASE.check(self.root, ref=f"refs/tags/v{self.version}"), self.version)

    def test_rejects_wrong_candidate_wrong_tag_and_branch(self):
        with self.assertRaisesRegex(ValueError, "pyproject.toml: expected"):
            RELEASE.check(self.root, expected=self.other)
        for ref in (f"refs/tags/v{self.other}", "refs/heads/main"):
            with self.subTest(ref=ref), self.assertRaisesRegex(ValueError, "release ref: expected"):
                RELEASE.check(self.root, ref=ref)

    def test_reports_independent_manifest_and_registry_errors(self):
        package = self.root / "package.json"
        data = json.loads(package.read_text())
        data["version"] = self.other
        package.write_text(json.dumps(data))
        server = self.root / "server.json"
        data = json.loads(server.read_text())
        next(p for p in data["packages"] if p["registryType"] == "mcpb")["identifier"] += ".wrong"
        server.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, r"package\.json:.*\nserver\.json: MCPB package"):
            RELEASE.check(self.root)
