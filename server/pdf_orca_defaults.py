"""One private, versioned Orca target per notes library and local worktree."""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import stat
import tempfile
from pathlib import Path

from pdf_db import PdfError


_HEX = re.compile(r"[a-f0-9]{64}")
_FIELDS = {"agent", "model", "effort", "agentName", "modelLabel", "effortLabel", "workspace"}
_UNSAFE = re.compile(
    r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|(?:^|[\s\"'(:=])(?:[/\\]|[a-z]:[/\\]|~/)\S"
    r"|orca_session_id:|rc_[a-f0-9]{64}|\b(?:bearer\s|sk-)\S{12,}", re.IGNORECASE,
)


def _check_target(target: dict) -> None:
    if not isinstance(target, dict) or target.keys() != _FIELDS:
        raise ValueError
    if (target["effort"] is None) != (target["effortLabel"] is None):
        raise ValueError
    for key, text in target.items():
        if key in ("effort", "effortLabel") and text is None:
            continue
        if not isinstance(text, str) or not 0 < len(text) <= 512 or text != text.strip() or _UNSAFE.search(text):
            raise ValueError
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", target["agent"]):
        raise ValueError


def _encode(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _version(scope: str, record: dict) -> str:
    # The nonce distinguishes two deliberate saves of the very same target.
    return hashlib.sha256(_encode([scope, record])).hexdigest()


def _private_open(name: str, flags: int) -> int:
    return os.open(name, flags | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0), 0o600)


def _read(path: Path, scope: str) -> dict:
    if path.is_symlink():
        raise ValueError
    try:
        source = open(path, "rb", opener=_private_open)
    except FileNotFoundError:
        return {"version": None, "target": None}
    with source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or (os.name != "nt" and info.st_mode & 0o077):
            raise ValueError
        raw = source.read(32769)
    if len(raw) > 32768:
        raise ValueError
    record = json.loads(raw.decode("utf-8"))
    if not isinstance(record, dict) or record["format"] != 1 or not _HEX.fullmatch(record["nonce"]):
        raise ValueError
    version = record.pop("version")
    if version != _version(scope, record):
        raise ValueError
    if record.keys() == {"format", "nonce"}:
        return {"version": version, "target": None}
    if record.keys() != {"format", "identity", "nonce", "target"} or not _HEX.fullmatch(record["identity"]):
        raise ValueError
    _check_target(record["target"])
    return {"version": version, "target": record["target"], "identity": record["identity"]}


def _replace(path: Path, record: dict) -> None:
    # NamedTemporaryFile creates the file exclusively with mode 0600, before any bytes are written.
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    try:
        with tmp:
            tmp.write(_encode(record))
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def request(store, params: dict) -> dict:
    """The gateway supplies only a digest and a verified projection, never a client path."""
    try:
        op, key = params["op"], params["scope"]
        if not _HEX.fullmatch(key):
            raise ValueError
        scope = hashlib.sha256(_encode([store.RUNTIME_SCOPE, key])).hexdigest()
        path = store.DATA_DIR / "orca-defaults" / f"{scope}.json"
        if store.DATA_DIR.is_symlink() or path.parent.is_symlink():
            raise ValueError
        if op == "get" and params.keys() == {"op", "scope"}:
            # Atomic replacement lets a lookup avoid creating a directory or lock.
            return _read(path, scope)
        keys = {"op", "scope", "version"}
        if op == "set":
            keys.update(("identity", "target"))
            _check_target(params["target"])
            if not _HEX.fullmatch(params["identity"]):
                raise ValueError
        if op not in ("set", "clear") or params.keys() != keys:
            raise ValueError
        if params["version"] is not None and not _HEX.fullmatch(params["version"]):
            raise ValueError
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with store.FileLock(path, timeout=2, opener=_private_open):
            current = _read(path, scope)
            if current["version"] != params["version"]:
                return {"code": "conflict"}
            # Keep a fresh version on clear so a delayed first save cannot match again.
            record = {"format": 1, "nonce": secrets.token_hex(32)}
            if op == "set":
                record.update(identity=params["identity"], target=params["target"])
            record["version"] = _version(scope, record)
            _replace(path, record)
            if op == "clear":
                return {"version": record["version"], "target": None}
            return {key: record[key] for key in ("version", "target", "identity")}
    except (KeyError, OSError, PdfError, RecursionError, TypeError, ValueError):
        return {"code": "storage"}
