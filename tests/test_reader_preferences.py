"""Reader library preferences shared by independent gateways."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import pdf_store


class TestReaderPreferences(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        env = patch.dict(os.environ, PDF_READER_NOTES_DIR=str(root / "notes"),
                         PDF_READER_RUN_DIR=str(root / "run"))
        env.start()
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(env.stop)
        pdf_store.refresh_paths()
        self.path = pdf_store.DATA_DIR / "preferences.json"
        self.path.parent.mkdir(parents=True)

    def preferences(self, **params):
        result = pdf_store._dispatch_rpc("reader_preferences", params)
        self.assertTrue(result["ok"])
        return result["preferences"]

    def test_seed_recovers_broken_entries_without_overwriting_usable_values(self):
        original = {
            "lang": {"value": "zh"}, "night": False, "color": {"value": "red", "revision": None},
            "defaultZoom": None, "autoHideBar": {"value": 1}, "unknown": {"future": 4},
        }
        self.path.write_text(json.dumps(original), "utf-8")
        self.assertEqual(self.preferences(seed={
            "lang": "en", "night": True, "color": "blue", "defaultZoom": "page-fit", "autoHideBar": False,
        }), {"lang": "zh", "night": False, "color": "red", "defaultZoom": "page-fit", "autoHideBar": False})
        saved = json.loads(self.path.read_text("utf-8"))
        for key in ("lang", "night", "color", "unknown"):
            self.assertEqual(saved[key], original[key])
        self.assertEqual(saved["defaultZoom"], {"value": "page-fit", "revision": 0})

    def test_explicit_update_repairs_invalid_revisions_and_preserves_extensions(self):
        for revision in (None, "later", True, -1, 2.5):
            with self.subTest(revision=revision):
                record = {"value": "en", "revision": revision, "metadata": ["future"]}
                self.path.write_text(json.dumps({"lang": record}), "utf-8")
                self.assertEqual(self.preferences(key="lang", value="zh", revision=1), {"lang": "zh"})
                self.assertEqual(json.loads(self.path.read_text("utf-8"))["lang"],
                                 {"value": "zh", "revision": 1, "metadata": ["future"]})

    def test_repairs_are_persisted_even_when_bool_and_int_compare_equal(self):
        self.path.write_text('{"night":{"value":1,"revision":0},"lang":{"value":"zh","revision":true}}', "utf-8")
        self.preferences(seed={"night": True})
        self.preferences(key="lang", value="zh", revision=1)
        self.assertEqual(self.preferences(), {"night": True, "lang": "zh"})
        self.assertIs(type(json.loads(self.path.read_text("utf-8"))["lang"]["revision"]), int)

    def test_seed_delayed_and_duplicate_writes_do_not_replace_newer_choices(self):
        self.preferences(key="night", value=False, revision=10)
        self.preferences(key="color", value="blue", revision=4)
        before = self.path.read_bytes()
        for request in ({"seed": {"night": True}}, {"key": "night", "value": True, "revision": 9},
                        {"key": "night", "value": True, "revision": 10}):
            self.assertEqual(self.preferences(**request), {"night": False, "color": "blue"})
        self.assertEqual(self.path.read_bytes(), before)

    def test_damaged_value_still_rejects_a_stale_explicit_write(self):
        self.path.write_text('{"lang":{"value":"invalid","revision":10,"extra":42}}', "utf-8")
        self.assertEqual(self.preferences(key="lang", value="en", revision=9), {})
        self.assertEqual(self.preferences(key="lang", value="zh", revision=11), {"lang": "zh"})
        self.assertEqual(json.loads(self.path.read_text("utf-8"))["lang"],
                         {"value": "zh", "revision": 11, "extra": 42})

    def test_corrupt_file_is_not_silently_replaced(self):
        for data in (b'{"night":', b'[]', b'\xff'):
            with self.subTest(data=data):
                self.path.write_bytes(data)
                with self.assertRaisesRegex(pdf_store.PdfError, "Invalid preferences file"):
                    self.preferences(seed={"lang": "en"})
                self.assertEqual(self.path.read_bytes(), data)

    def test_invalid_requests_do_not_write_partial_changes(self):
        for request in ({"seed": {"lang": "zh", "night": 1}}, {"seed": {"unknown": True}},
                        {"key": "night", "value": True, "revision": True},
                        {"key": "night", "value": False, "revision": 0},
                        {"key": "lang", "value": "en", "revision": 10**22}):
            with self.assertRaises(pdf_store.PdfError):
                self.preferences(**request)
        self.assertFalse(self.path.exists())
