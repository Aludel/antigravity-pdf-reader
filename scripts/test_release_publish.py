import importlib.util
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

SCRIPTS = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("stage_pypi", SCRIPTS / "stage-pypi.py")
PYPI = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PYPI)


class PublishSelectionTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.artifacts = self.root / "artifacts"
        self.artifacts.mkdir()
        self.dest = self.root / "dist"
        self.version = "99.0.0"
        self.wheel = self.artifacts / "antigravity_pdf_reader-99.0.0-py3-none-any.whl"
        self.sdist = self.artifacts / "antigravity_pdf_reader-99.0.0.tar.gz"
        self.wheel.write_bytes(b"wheel fixture")
        self.sdist.write_bytes(b"source fixture")
        (self.artifacts / "installer.mcpb").write_bytes(b"not for PyPI")

    def published(self, path):
        return {"filename": path.name, "yanked": False, "digests": {"sha256": PYPI.digest(path)}}

    def stage(self, published):
        return PYPI.stage(self.artifacts, self.dest, self.version, published)

    def test_first_publish_only_stages_python_files(self):
        self.assertEqual(self.stage([]), 2)
        self.assertEqual({p.name for p in self.dest.iterdir()}, {self.wheel.name, self.sdist.name})

    def test_partial_upload_is_recovered_in_either_order(self):
        for exists, missing in ((self.wheel, self.sdist), (self.sdist, self.wheel)):
            with self.subTest(existing=exists.name):
                self.dest = self.root / (exists.name + ".out")
                self.assertEqual(self.stage([self.published(exists)]), 1)
                self.assertEqual(list(self.dest.iterdir()), [self.dest / missing.name])
                self.assertEqual((self.dest / missing.name).read_bytes(), missing.read_bytes())

    def test_complete_upload_is_noop(self):
        self.assertEqual(self.stage([self.published(self.wheel), self.published(self.sdist)]), 0)
        self.assertFalse(list(self.dest.iterdir()))

    def test_yanked_wrong_hash_and_unexpected_file_refuse_to_stage(self):
        exact = self.published(self.wheel)
        for entry in (dict(exact, yanked=True), dict(exact, digests={"sha256": "0" * 64}),
                      dict(exact, filename="unexpected.whl")):
            with self.subTest(entry=entry), self.assertRaises(ValueError):
                self.stage([entry])
            self.assertFalse(self.dest.exists())

    def test_only_http_404_is_treated_as_absent(self):
        for status in (404, 503):
            with self.subTest(status=status), patch.object(PYPI, "urlopen", side_effect=HTTPError(
                "https://pypi.org/", status, "fixture", None, None,
            )):
                if status == 404:
                    self.assertEqual(PYPI.load_release(self.version), [])
                else:
                    with self.assertRaises(HTTPError):
                        PYPI.load_release(self.version)


class RemoteTagTest(unittest.TestCase):
    def test_lightweight_annotated_and_moved_tag(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            def git(*args):
                return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

            git("init", "-q")
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "first", "--allow-empty")
            first = git("rev-parse", "HEAD")
            git("tag", "v1.2.3")
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "tag.gpgSign=false", "tag", "-am", "annotated fixture", "v1.2.4")

            def check(tag):
                return subprocess.run(["bash", SCRIPTS / "check-tag-commit.sh", f"refs/tags/{tag}",
                                       first, root], capture_output=True, text=True)

            self.assertEqual(check("v1.2.3").returncode, 0)
            self.assertEqual(check("v1.2.4").returncode, 0)
            self.assertNotEqual(check("v1.2.5").returncode, 0)
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "second", "--allow-empty")
            git("tag", "-f", "v1.2.3")
            moved = check("v1.2.3")
            self.assertNotEqual(moved.returncode, 0)
            self.assertIn("not event commit", moved.stderr)
