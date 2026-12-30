"""Reader preferences shared across gateways, keyed by the user's action time."""

from __future__ import annotations

import json
from pathlib import Path
import time

from pdf_db import PdfError


_VALUES = {
    "color": ("yellow", "red", "green", "blue"), "defaultZoom": ("page-width", "page-fit"),
    "lang": ("zh", "en"), "night": (True, False), "autoHideBar": (True, False),
    "showNativeAnnots": (True, False), "linkPreviews": (True, False), "knowledgeEnabled": (True, False),
}


def _valid(key, value) -> bool:
    return isinstance(key, str) and any(type(value) is type(v) and value == v for v in _VALUES.get(key, ()))


def parse_changes(params: dict) -> tuple[dict, int]:
    if "key" in params:
        key, value, revision = params["key"], params.get("value"), params.get("revision")
        if not _valid(key, value) or type(revision) is not int or not 0 < revision <= time.time_ns() // 1000 + 60000000:
            raise PdfError("Invalid reader preference")
        return {key: value}, revision
    seed = params.get("seed", {})
    if not isinstance(seed, dict) or any(not _valid(k, v) for k, v in seed.items()):
        raise PdfError("Invalid reader preferences")
    return seed, 0


def read_records(path: Path) -> dict:
    # Only a missing file is an empty library. Never seed over an unreadable file.
    try:
        records = json.loads(path.read_text("utf-8"))
    except FileNotFoundError:
        return {}
    except ValueError as exc:
        raise PdfError("Invalid preferences file") from exc
    if not isinstance(records, dict):
        raise PdfError("Invalid preferences file")
    return records


def merge(records: dict, changes: dict, revision: int) -> tuple[dict, dict]:
    """Return record replacements for disk and only recognized values for the reader."""
    preferences = {}
    for key, record in records.items():
        value = record.get("value") if isinstance(record, dict) else record
        if _valid(key, value):
            preferences[key] = value

    updated = {}
    for key, value in changes.items():
        record = records.get(key)
        fields = record if isinstance(record, dict) else {}
        previous = fields.get("revision")
        # A seed cannot replace a usable choice, even without a revision.
        # A valid explicit revision still orders writes if its value was damaged.
        if revision == 0 and key in preferences:
            continue
        if type(previous) is int and previous > 0 and revision <= previous:
            continue
        updated[key] = {**fields, "value": value, "revision": revision}
        preferences[key] = value
    return updated, preferences


def request(store, params: dict) -> dict:
    changes, revision = parse_changes(params)
    path = store.DATA_DIR / "preferences.json"
    with store.FileLock(path, timeout=2):
        records = read_records(path)
        updated, preferences = merge(records, changes, revision)
        if updated:
            store.write_json_atomic(path, {**records, **updated})
        return {"ok": True, "preferences": preferences}
