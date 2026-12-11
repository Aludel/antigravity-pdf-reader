#!/usr/bin/env python3
"""Single-source-of-truth storage kernel for the pdf-reader plugin.

Design constraint:
  - Top-level imports MUST remain 100% Python standard library (NO mcp, pydantic,
    or pymupdf at module import time) so `--stdio-worker` cold start is <20ms.
  - Shared by `server/mcp_server.py` (in-process) and `sidecars/reader/main.mjs`
    (via `python3 -u pdf_store.py --stdio-worker` JSON-Lines RPC).

On-disk layout:
  <NOTES_ROOT>/<md_name>                      one Typora-friendly Markdown note per PDF
  <NOTES_ROOT>/Imported PDFs/<name>.pdf       drag-and-drop uploaded copies
  <NOTES_ROOT>/.pdfnotes/library.json         registered PDFs + forgotten restoration map
  <NOTES_ROOT>/.pdfnotes/docs/<id>.json       highlights / area captures / page notes / legacy Q&A
  <NOTES_ROOT>/.pdfnotes/captures/<id>.png    saved PNG crops for `ar_...` and legacy `qa_...`
  <NOTES_ROOT>/.pdfnotes/cache/ocr_<id>.json  macOS Vision OCR cache keyed by `fp`
  <NOTES_ROOT>/.pdfnotes/backups/*.md         safety backups when user removes My Notes markers
  <RUN_DIR>/state.json                        live reader state + selection + active_context
  <RUN_DIR>/open_request.json                 "open this PDF" command file
  <RUN_DIR>/nav_request.json                  "navigate & spotlight" command file
  <RUN_DIR>/standalone.json                   active standalone HTTP reader {pid, port, url}
  <RUN_DIR>/context_capture.png               currently pinned area capture PNG
"""

from __future__ import annotations

import base64
import contextlib
import datetime as dt
import errno
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any, BinaryIO

if os.name == "nt":
    import msvcrt
else:
    import fcntl

MODULE_DIR = Path(__file__).resolve().parent
if str(MODULE_DIR) not in sys.path:
    sys.path.insert(0, str(MODULE_DIR))

import pdf_db  # noqa: E402
from pdf_db import PdfError  # noqa: E402

BUNDLED_READER = MODULE_DIR / "antigravity_pdf_reader_assets"
READER_DIR = BUNDLED_READER if BUNDLED_READER.is_dir() else MODULE_DIR.parent / "sidecars" / "reader"
HOME = Path.home()

# Mutable path globals refreshed via `refresh_paths()` (supports env overrides & test reloads).
NOTES_ROOT: Path = HOME / "Documents" / "PDF Notes"
DATA_DIR: Path = NOTES_ROOT / ".pdfnotes"
DOCS_DIR: Path = DATA_DIR / "docs"
CACHE_DIR: Path = DATA_DIR / "cache"
BACKUP_DIR: Path = DATA_DIR / "backups"
CAPTURES_DIR: Path = DATA_DIR / "captures"
BIN_DIR: Path = DATA_DIR / "bin"
IMPORT_DIR: Path = NOTES_ROOT / "Imported PDFs"
LIBRARY_FILE: Path = DATA_DIR / "library.json"
DB_FILE: Path = DATA_DIR / "knowledge.db"
DEFAULT_RUN_DIR: Path = (DATA_DIR if READER_DIR == BUNDLED_READER else MODULE_DIR.parent) / "run"
RUN_DIR: Path = DEFAULT_RUN_DIR
STATE_FILE: Path = RUN_DIR / "state.json"
OPEN_REQUEST_FILE: Path = RUN_DIR / "open_request.json"
NAV_REQUEST_FILE: Path = RUN_DIR / "nav_request.json"
STANDALONE_FILE: Path = RUN_DIR / "standalone.json"
CONTEXT_CAPTURE_FILE: Path = RUN_DIR / "context_capture.png"


def refresh_paths() -> None:
    """Recompute storage & runtime paths from current environment variables."""
    global NOTES_ROOT, DATA_DIR, DOCS_DIR, CACHE_DIR, BACKUP_DIR, CAPTURES_DIR
    global BIN_DIR, IMPORT_DIR, LIBRARY_FILE, DB_FILE, DEFAULT_RUN_DIR, RUN_DIR
    global STATE_FILE, OPEN_REQUEST_FILE, NAV_REQUEST_FILE, STANDALONE_FILE, CONTEXT_CAPTURE_FILE

    NOTES_ROOT = Path(os.environ.get("PDF_READER_NOTES_DIR") or (HOME / "Documents" / "PDF Notes"))
    DATA_DIR = NOTES_ROOT / ".pdfnotes"
    DOCS_DIR = DATA_DIR / "docs"
    CACHE_DIR = DATA_DIR / "cache"
    BACKUP_DIR = DATA_DIR / "backups"
    CAPTURES_DIR = DATA_DIR / "captures"
    BIN_DIR = DATA_DIR / "bin"
    IMPORT_DIR = NOTES_ROOT / "Imported PDFs"
    LIBRARY_FILE = DATA_DIR / "library.json"
    DB_FILE = DATA_DIR / "knowledge.db"
    DEFAULT_RUN_DIR = (DATA_DIR if READER_DIR == BUNDLED_READER else MODULE_DIR.parent) / "run"
    RUN_DIR = Path(os.environ.get("PDF_READER_RUN_DIR") or DEFAULT_RUN_DIR)
    STATE_FILE = RUN_DIR / "state.json"
    OPEN_REQUEST_FILE = RUN_DIR / "open_request.json"
    NAV_REQUEST_FILE = RUN_DIR / "nav_request.json"
    STANDALONE_FILE = RUN_DIR / "standalone.json"
    CONTEXT_CAPTURE_FILE = RUN_DIR / "context_capture.png"


refresh_paths()

COLORS = ["yellow", "red", "green", "blue"]
COLOR_LABELS = {"yellow": "Key Point", "red": "Hard", "green": "Concept", "blue": "Question"}
COLOR_EMOJI = {"yellow": "🟨", "red": "🟥", "green": "🟩", "blue": "🟦"}
KINDS = {"highlight", "area", "note", "qa"}
QA_STATUS = {"pending", "done", "error", "untracked"}
USER_START = "<!-- My Notes:start (content between these two comment lines is preserved across syncs) -->"
USER_END = "<!-- My Notes:end -->"
USER_START_KEY = "<!-- My Notes:start"
USER_END_KEY = "<!-- My Notes:end"

DOC_ID_RE = re.compile(r"^[a-f0-9]{6,40}$")
ITEM_ID_RE = re.compile(r"^[a-z]{2}_[A-Za-z0-9_]{6,60}$")
PNG_SIG = b"\x89PNG\r\n\x1a\n"
MAX_CAPTURE_BYTES = 12 * 1024 * 1024

STRING_FIELDS = [
    ("quote", 4000),
    ("prefix", 64),
    ("suffix", 64),
    ("comment", 20000),
    ("question", 8000),
    ("answer", 200000),
    ("conversation_id", 80),
    ("answered_at", 40),
    ("image", 500),
]

META_FIELDS = {"pages", "last_page", "meta_title", "opened_at", "pdf_offset", "page_labels"}


# `PdfError` is imported from `pdf_db` above so both modules raise the identical exception class.


# ---------------------------------------------------------------------------
# Time, JSON, atomic file writes, and cross-process file locking
# ---------------------------------------------------------------------------


def local_now() -> dt.datetime:
    return dt.datetime.now().astimezone()


def local_iso(d: dt.datetime | None = None) -> str:
    return (d or local_now()).astimezone().isoformat(timespec="seconds")


def local_stamp(d: dt.datetime | None = None) -> str:
    return (d or local_now()).astimezone().strftime("%Y-%m-%d %H:%M")


def parse_iso(s: str) -> dt.datetime | None:
    try:
        return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00")).astimezone()
    except Exception:
        return None


def read_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text("utf-8"))
    except Exception:
        return fallback


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
    tmp.write_text(text, "utf-8")
    os.replace(tmp, path)


def write_bytes_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def write_json_atomic(path: Path, obj: Any) -> None:
    write_text_atomic(path, json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


class FileLock:
    """An OS-managed exclusive lock held open for the entire critical section."""

    def __init__(self, target: Path, timeout: float = 15.0):
        # Use a distinct path from the old mkdir locks so stale directories can be left alone.
        self.lock = Path(f"{target}.lockfile")
        self.timeout = max(0.1, float(timeout))
        self._file: BinaryIO | None = None

    def __enter__(self) -> "FileLock":
        self.lock.parent.mkdir(parents=True, exist_ok=True)
        lock_file = self.lock.open("a+b")
        deadline = time.monotonic() + self.timeout
        try:
            while True:
                try:
                    if os.name == "nt":
                        lock_file.seek(0)
                        msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
                    else:
                        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError as exc:
                    if exc.errno not in (errno.EACCES, errno.EAGAIN):
                        raise
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise PdfError(f"Timed out waiting for lock: {self.lock.name}") from exc
                    time.sleep(min(0.015, remaining))
                else:
                    self._file = lock_file
                    return self
        except BaseException:
            lock_file.close()
            raise

    def __exit__(self, *exc: Any) -> None:
        if self._file is not None:
            # Keep the file in place so all waiters continue locking the same inode.
            self._file.close()
            self._file = None


def stat_sig(path: Path) -> str:
    """Return `<size>:<mtime_ms>` matching Node's `${st.size}:${Math.floor(st.mtimeMs)}`."""
    try:
        st = path.stat()
        return f"{st.st_size}:{int(st.st_mtime_ns // 1_000_000)}"
    except OSError:
        return "0:0"


def stem_of(name: str) -> str:
    return os.path.splitext(str(name or ""))[0]


def sanitize_file_stem(name: str) -> str:
    s = re.sub(r'[/\\:*?"<>|\x00-\x1f]', "_", str(name or ""))
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"^\.+", "", s)
    if len(s) > 80:
        s = s[:80].strip()
    return s or "untitled"


def clip(s: str, n: int) -> str:
    s = str(s or "")
    return s[:n] + "…" if len(s) > n else s


# ---------------------------------------------------------------------------
# Book page <-> physical PDF page mapping
# ---------------------------------------------------------------------------


def get_pdf_offset(doc: dict | None) -> int:
    """Return `pdf_offset` = physical PDF page minus book printed page (default 0)."""
    if not isinstance(doc, dict):
        return 0
    try:
        return int(doc.get("pdf_offset") or 0)
    except (TypeError, ValueError):
        return 0


def format_book_page(pdf_page: int, doc: dict | None = None) -> str:
    """Map 1-based physical `pdf_page` to printed book page label string."""
    p = int(pdf_page)
    offset = get_pdf_offset(doc)
    labels = (doc or {}).get("page_labels") if isinstance(doc, dict) else None
    label = ""
    if isinstance(labels, list) and 1 <= p <= len(labels):
        label = str(labels[p - 1] or "").strip()
    elif isinstance(labels, dict):
        label = str(labels.get(str(p)) or labels.get(p) or "").strip()
    if offset != 0:
        book_num = p - offset
        if book_num > 0:
            return str(book_num)
        if label:
            return label
        return f"前言 p.{p}"
    if label:
        return label
    return str(p)


def book_to_pdf_page(book_page: int, doc: dict | None = None) -> int:
    """Convert printed book page number to 1-based physical PDF page number."""
    return int(book_page) + get_pdf_offset(doc)


def page_header(pdf_page: int, doc: dict | None = None) -> str:
    """Return canonical page heading for `pdf_read`."""
    offset = get_pdf_offset(doc)
    if offset != 0:
        bp = format_book_page(pdf_page, doc)
        if bp.startswith("前言"):
            return f"=== Page {pdf_page} ({bp}) ==="
        return f"=== Page {pdf_page} (Book p. {bp}) ==="
    return f"=== Page {pdf_page} ==="


# ---------------------------------------------------------------------------
# Library management (documents, fingerprints, legacy restoration)
# ---------------------------------------------------------------------------


def normalize_input_path(value: str) -> str:
    p = str(value or "").strip()
    if not p:
        raise PdfError("Missing PDF path")
    if p.lower().startswith("file://"):
        p = urllib.parse.unquote(urllib.parse.urlparse(p).path)
    if p == "~" or p.startswith("~/"):
        p = str(HOME) + p[1:]
    if not os.path.isabs(p):
        raise PdfError(f"Absolute path required: {p}")
    return p


def fingerprint(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def match_doc(docs: list[dict], path: str, fp: str) -> dict | None:
    for doc in docs:
        if doc.get("path") == path:
            return doc
    for doc in docs:
        if doc.get("fp") == fp:
            return doc
    # A legacy 12-char SHA-1 prefix is only a lookup hint; verify full content before sharing notes.
    legacy = [d for d in docs if len(str(d.get("fp") or "")) == 12 and d.get("path")]
    if legacy:
        with open(path, "rb") as f:
            prefix = hashlib.sha1(f.read(262144)).hexdigest()[:12]
        for doc in legacy:
            if doc["fp"] != prefix:
                continue
            try:
                if fingerprint(doc["path"]) == fp:
                    return doc
            except OSError:
                continue
    return None


def looks_like_pdf(path: str) -> bool:
    with open(path, "rb") as f:
        return b"%PDF-" in f.read(1024)


def validate_local_pdf(value: str) -> tuple[str, os.stat_result, str]:
    p = normalize_input_path(value)
    if not os.path.exists(p):
        raise PdfError(f"File not found: {p}")
    p = os.path.realpath(p)
    if not os.path.isfile(p):
        raise PdfError(f"Not a file: {p}")
    if not looks_like_pdf(p):
        raise PdfError(f"Not a valid PDF file: {os.path.basename(p)}")
    return p, os.stat(p), fingerprint(p)


def _open_ro() -> sqlite3.Connection | None:
    """Open SQLite strictly read-only if migrated; returns None for empty or pure-v2 dirs."""
    conn = pdf_db.connect_ro(DB_FILE)
    if conn is None:
        return None
    try:
        if not pdf_db.is_migrated_ro(conn):
            conn.close()
            return None
        pdf_db.check_legacy_writer_conflict_ro(conn, LIBRARY_FILE, DOCS_DIR)
        return conn
    except BaseException:
        conn.close()
        raise


def _open_rw() -> sqlite3.Connection:
    """Open SQLite read-write, running ordered schema upgrades and idempotent v2 migration."""
    conn = pdf_db.connect_rw(DB_FILE)
    try:
        pdf_db.migrate_v2_if_needed(
            conn,
            LIBRARY_FILE,
            DOCS_DIR,
            CACHE_DIR,
            legacy_lock_factory=FileLock,
        )
        pdf_db.check_legacy_writer_conflict_ro(conn, LIBRARY_FILE, DOCS_DIR)
        return conn
    except BaseException:
        conn.close()
        raise


def load_library() -> dict:
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.load_library_ro(conn)
        finally:
            conn.close()
    raw = read_json(LIBRARY_FILE, None)
    docs = raw.get("docs") if isinstance(raw, dict) and isinstance(raw.get("docs"), dict) else {}
    forgotten = raw.get("forgotten") if isinstance(raw, dict) else None
    return {"version": 1, "docs": docs, "forgotten": forgotten if isinstance(forgotten, dict) else {}}


def lib_sig() -> str:
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.lib_sig_ro(conn)
        finally:
            conn.close()
    return stat_sig(LIBRARY_FILE)


def _legacy_file_lock(path: Path) -> Any:
    """Serialize SQLite writes against any still-running legacy v2 writer holding this lock."""
    return FileLock(path) if path.is_file() else contextlib.nullcontext()


def save_library(lib: dict) -> None:
    with _legacy_file_lock(LIBRARY_FILE):
        conn = _open_rw()
        try:
            pdf_db.save_library_rw(conn, lib)
        finally:
            conn.close()


def new_doc_id(lib: dict, fp: str) -> str:
    for key, record in lib["forgotten"].items():
        if isinstance(record, dict) and record.get("fp") == fp and key not in lib["docs"]:
            return key
    base = fp[:24]
    doc_id = base
    i = 1
    while doc_id in lib["docs"] or doc_id in lib["forgotten"]:
        doc_id = f"{base}{i}"
        i += 1
    return doc_id


def unique_md_name(lib: dict, stem: str, doc_id: str) -> str:
    base = sanitize_file_stem(stem)
    used = {d.get("md_name") for d in lib["docs"].values() if isinstance(d, dict) and d.get("id") != doc_id}
    used.update(d.get("md_name") for d in lib["forgotten"].values() if isinstance(d, dict))
    name = f"{base}.md"
    return f"{base} ({doc_id[:6]}).md" if name in used else name


def public_doc(doc: dict | None) -> dict | None:
    if not doc:
        return None
    out = dict(doc)
    out.setdefault("pages", 0)
    out.setdefault("last_page", 1)
    out.setdefault("opened_at", "")
    out.setdefault("md_name", "")
    out.setdefault("counts", {"highlights": 0, "areas": 0, "notes": 0, "questions": 0})
    out["pdf_offset"] = get_pdf_offset(doc)
    out["missing"] = not os.path.exists(str(doc.get("path") or ""))
    return out


def register_doc(value: str, touch: bool = True) -> dict:
    p, st, fp = validate_local_pdf(value)
    conn = _open_rw()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            lib = pdf_db.load_library_ro(conn)
            docs = list(lib["docs"].values())
            doc = match_doc(docs, p, fp)
            now = local_iso()
            if doc is None:
                doc_id = new_doc_id(lib, fp)
                restored = lib["forgotten"].pop(doc_id, None)
                if restored is not None:
                    conn.execute("DELETE FROM forgotten_documents WHERE id = ?", (doc_id,))
                name = os.path.basename(p)
                doc = {
                    "id": doc_id,
                    "fp": fp,
                    "path": p,
                    "name": name,
                    "title": stem_of(name),
                    "pages": 0,
                    "size": st.st_size,
                    "mtime": int(st.st_mtime),
                    "added_at": now,
                    "opened_at": now,
                    "updated_at": now,
                    "last_page": 1,
                    "pdf_offset": int(restored.get("pdf_offset") or 0) if isinstance(restored, dict) else 0,
                    "md_name": (restored.get("md_name") if isinstance(restored, dict) else None)
                    or unique_md_name(lib, stem_of(name), doc_id),
                    "counts": {"highlights": 0, "areas": 0, "notes": 0, "questions": 0},
                }
                if restored:
                    doc["counts"] = count_items(pdf_db.load_items_ro(conn, doc_id))
            else:
                if doc.get("fp") != fp:
                    doc["pages"] = 0
                    doc["last_page"] = 1
                    doc.pop("meta_title", None)
                    doc.pop("page_labels", None)
                doc["path"] = p
                doc["name"] = os.path.basename(p)
                doc["fp"] = fp
                doc["size"] = st.st_size
                doc["mtime"] = int(st.st_mtime)
                doc.setdefault("pdf_offset", 0)
                if not doc.get("md_name"):
                    doc["md_name"] = unique_md_name(lib, stem_of(doc["name"]), doc["id"])
                if touch:
                    doc["opened_at"] = now
                doc["updated_at"] = now
            pdf_db._upsert_doc_tx(conn, doc, now=now)
            pdf_db._bump_lib_version_tx(conn)
            conn.execute("COMMIT")
            return dict(doc)
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()


def get_doc(doc_id: str) -> dict | None:
    did = str(doc_id or "")
    if not did:
        return None
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.get_doc_ro(conn, did)
        finally:
            conn.close()
    d = load_library()["docs"].get(did)
    return dict(d) if d else None


def list_docs() -> list[dict]:
    docs = list(load_library()["docs"].values())
    docs.sort(key=lambda d: str(d.get("opened_at") or ""), reverse=True)
    return [public_doc(d) for d in docs if isinstance(d, dict)]  # type: ignore[misc]


def update_doc_meta(doc_id: str, patch: dict, fp: str | None = None) -> dict | None:
    """Update allowed document metadata fields (including `pdf_offset` & `page_labels`).

    If `fp` is provided (not None), the update only applies when `doc["fp"] == fp`.
    """
    did = str(doc_id or "")
    if not did:
        return None
    conn = _open_rw()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            doc = pdf_db.get_doc_ro(conn, did)
            if not doc:
                conn.execute("COMMIT")
                return None
            if fp is not None and doc.get("fp") != fp:
                conn.execute("COMMIT")
                return None
            for k, v in (patch or {}).items():
                if k not in META_FIELDS:
                    continue
                if k == "pages":
                    try:
                        n = int(v)
                    except (TypeError, ValueError):
                        continue
                    if n >= 0:
                        doc["pages"] = n
                        if n > 0:
                            doc["last_page"] = max(1, min(int(doc.get("last_page") or 1), n))
                elif k == "last_page":
                    try:
                        n = int(v)
                    except (TypeError, ValueError):
                        continue
                    if n >= 1:
                        doc["last_page"] = n
                elif k == "pdf_offset":
                    try:
                        n = int(v)
                    except (TypeError, ValueError):
                        continue
                    if -50000 <= n <= 50000:
                        doc["pdf_offset"] = n
                elif k == "page_labels":
                    if v is None:
                        doc.pop("page_labels", None)
                    elif isinstance(v, list):
                        doc["page_labels"] = [str(x or "")[:32] for x in v[:10000]]
                elif k in ("meta_title", "opened_at"):
                    doc[k] = str(v if v is not None else "")[:300]
            now = local_iso()
            doc["updated_at"] = now
            pdf_db._upsert_doc_tx(conn, doc, now=now)
            pdf_db._bump_lib_version_tx(conn)
            conn.execute("COMMIT")
            return dict(doc)
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()


def save_doc_page_count(doc_id: str, pages: int, fp: str) -> dict | None:
    if pages < 0:
        return None
    return update_doc_meta(doc_id, {"pages": pages}, fp=fp)


def forget_doc(doc_id: str) -> bool:
    did = str(doc_id or "")
    if not did:
        return False
    conn = _open_rw()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            doc = pdf_db.get_doc_ro(conn, did)
            if not doc:
                conn.execute("COMMIT")
                return False
            fp = str(doc.get("fp") or "")
            if len(fp) != 64 and doc.get("path") and os.path.exists(doc["path"]):
                fp = fingerprint(doc["path"])
            pdf_db._ensure_doc_key_tx(conn, did)
            conn.execute(
                "INSERT OR REPLACE INTO forgotten_documents(id, fp, md_name, pdf_offset) VALUES (?, ?, ?, ?)",
                (did, fp, doc.get("md_name"), get_pdf_offset(doc)),
            )
            conn.execute("DELETE FROM documents WHERE id = ?", (did,))
            pdf_db._bump_lib_version_tx(conn)
            conn.execute("COMMIT")
            return True
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Annotations (highlights, area captures, page notes, legacy Q&A)
# ---------------------------------------------------------------------------


def doc_file(doc_id: str) -> Path:
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    return DOCS_DIR / f"{doc_id}.json"


def load_items(doc_id: str) -> list[dict]:
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.load_items_ro(conn, doc_id)
        finally:
            conn.close()
    raw = read_json(doc_file(doc_id), None)
    items = raw.get("items") if isinstance(raw, dict) else None
    return items if isinstance(items, list) else []


def find_note_docs(note_id: str) -> list[str]:
    """Return sorted doc_ids containing `note_id` (pure read-only)."""
    nid = str(note_id or "").strip()
    if not nid:
        return []
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.find_annotation_docs_ro(conn, nid)
        finally:
            conn.close()
    if not DOCS_DIR.is_dir():
        return []
    matched: list[str] = []
    for p in sorted(DOCS_DIR.glob("*.json")):
        if not DOC_ID_RE.match(p.stem):
            continue
        raw = read_json(p, None)
        items = raw.get("items") if isinstance(raw, dict) else None
        if isinstance(items, list) and any(isinstance(x, dict) and x.get("id") == nid for x in items):
            matched.append(p.stem)
    return matched


def save_items(doc_id: str, items: list[dict]) -> None:
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    with _legacy_file_lock(doc_file(doc_id)):
        conn = _open_rw()
        try:
            pdf_db.save_items_rw(conn, doc_id, items)
        finally:
            conn.close()


def items_sig(doc_id: str) -> str:
    if not DOC_ID_RE.match(str(doc_id or "")):
        return "0:0"
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.items_sig_ro(conn, doc_id)
        finally:
            conn.close()
    return stat_sig(doc_file(doc_id))


def new_item_id(kind: str) -> str:
    if kind == "qa":
        prefix = "qa"
    elif kind == "note":
        prefix = "nt"
    elif kind == "area":
        prefix = "ar"
    else:
        prefix = "hl"
    return f"{prefix}_{dt.datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(2)}"


def _round4(v: float) -> float:
    return round(v, 4)


def _clamp01(v: float) -> float:
    return min(1.0, max(0.0, v))


def clean_rects(rects: Any) -> list[list[float]]:
    if not isinstance(rects, list):
        return []
    out: list[list[float]] = []
    for r in rects[:300]:
        if not isinstance(r, (list, tuple)) or len(r) != 4:
            continue
        try:
            x, y, w, h = (float(r[0]), float(r[1]), float(r[2]), float(r[3]))
        except (TypeError, ValueError):
            continue
        if not all(v == v and abs(v) != float("inf") for v in (x, y, w, h)):
            continue
        if w <= 0.0 or h <= 0.0:
            continue
        out.append([_round4(_clamp01(x)), _round4(_clamp01(y)), _round4(min(w, 1.0)), _round4(min(h, 1.0))])
    return out


def save_capture_png(item_id: str, data_or_base64: bytes | str) -> str:
    """Validate and atomically save a PNG capture to `.pdfnotes/captures/<id>.png`."""
    sid = str(item_id or "")
    if not ITEM_ID_RE.match(sid) or not (sid.startswith("ar_") or sid.startswith("qa_")):
        raise PdfError("Invalid capture item id (must start with ar_ or qa_)")
    if isinstance(data_or_base64, (bytes, bytearray)):
        buf = bytes(data_or_base64)
    else:
        raw = re.sub(r"^data:image/png;base64,", "", str(data_or_base64 or ""), flags=re.I).strip()
        try:
            buf = base64.b64decode(raw, validate=False)
        except Exception as exc:
            raise PdfError("Capture image is not valid base64") from exc
    if len(buf) < 24 or not buf.startswith(PNG_SIG):
        raise PdfError("Capture is not a valid PNG image")
    if len(buf) > MAX_CAPTURE_BYTES:
        raise PdfError("Capture image exceeds 12 MB")
    rel = f".pdfnotes/captures/{sid}.png"
    abs_path = NOTES_ROOT / rel
    write_bytes_atomic(abs_path, buf)
    return rel


def sanitize_item(patch: dict, existing: dict | None = None, author: str = "user") -> dict:
    base = dict(existing or {})
    kind = (
        base.get("kind")
        if base.get("kind") in KINDS
        else patch.get("kind")
        if patch.get("kind") in KINDS
        else "highlight"
    )
    item = {**base, "kind": kind}
    item["id"] = base.get("id") or (patch["id"] if ITEM_ID_RE.match(str(patch.get("id") or "")) else new_item_id(kind))
    if "page" in patch or not item.get("page"):
        try:
            pg = int(patch.get("page"))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            pg = 0
        item["page"] = pg if pg > 0 else (item.get("page") or 1)
    if "color" in patch or not item.get("color"):
        item["color"] = (
            patch.get("color")
            if patch.get("color") in COLORS
            else (item.get("color") or ("blue" if kind == "qa" else "yellow"))
        )
    for key, limit in STRING_FIELDS:
        if key in patch:
            item[key] = str(patch.get(key) or "")[:limit]
    if "rects" in patch:
        item["rects"] = clean_rects(patch.get("rects"))
        if patch.get("anchor_fp"):
            item["anchor_fp"] = str(patch["anchor_fp"])[:80]
    if patch.get("answer_status") in QA_STATUS:
        item["answer_status"] = patch["answer_status"]
    now = local_iso()
    created_hint = (
        patch.get("created_at")
        if isinstance(patch.get("created_at"), str) and re.match(r"^\d{4}-\d{2}-\d{2}T", patch["created_at"])
        else ""
    )
    item["created_at"] = base.get("created_at") or created_hint or now
    item["updated_at"] = now
    item["author"] = base.get("author") or ("agent" if patch.get("author") == "agent" else author)
    item.setdefault("quote", "")
    item.setdefault("comment", "")
    if not isinstance(item.get("rects"), list):
        item["rects"] = []
    if kind == "qa":
        item.setdefault("question", "")
        item.setdefault("answer", "")
        item.setdefault("answer_status", "pending")
    return item


def validate_item(item: dict) -> None:
    kind = item.get("kind")
    if kind == "highlight" and not str(item.get("quote") or "").strip() and not item.get("rects"):
        raise PdfError("Highlight requires quoted text or region")
    if kind == "area" and not item.get("rects") and not str(item.get("image") or "").strip():
        raise PdfError("Area note requires bbox rects or capture image")
    if kind == "note" and not str(item.get("comment") or "").strip():
        raise PdfError("Page note comment is empty")
    if kind == "qa" and not str(item.get("question") or "").strip():
        raise PdfError("Question is empty")


def count_items(items: list[dict]) -> dict:
    counts = {"highlights": 0, "areas": 0, "notes": 0, "questions": 0}
    for it in items:
        k = it.get("kind")
        if k == "highlight":
            counts["highlights"] += 1
        elif k == "area":
            counts["areas"] += 1
        elif k == "note":
            counts["notes"] += 1
        elif k == "qa":
            counts["questions"] += 1
    return counts


def after_items_changed(doc_id: str) -> None:
    try:
        write_markdown(doc_id)
    except Exception as exc:  # never fail a tool because of the Markdown mirror
        print(f"[pdf-reader] markdown sync failed: {exc}", file=sys.stderr)


def append_item(doc_id: str, patch: dict, author: str = "agent") -> dict:
    """Append a new highlight, area capture, or page note without modifying/deleting existing items."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    explicit_id = bool(ITEM_ID_RE.match(str((patch or {}).get("id") or "")))
    item = sanitize_item(patch, None, author=author)
    validate_item(item)
    with _legacy_file_lock(doc_file(doc_id)):
        conn = _open_rw()
        try:
            for _attempt in range(3):
                try:
                    pdf_db.insert_annotation_rw(conn, doc_id, item)
                    break
                except PdfError:
                    if explicit_id:
                        raise
                    item["id"] = new_item_id(str(item.get("kind") or "highlight"))
            else:
                pdf_db.insert_annotation_rw(conn, doc_id, item)
        finally:
            conn.close()
    after_items_changed(doc_id)
    return item


def upsert_item(doc_id: str, patch: dict, author: str = "user", image_base64: str | None = None) -> dict:
    """Create or update one item (used by frontend RPC; supports undo recreation and area captures)."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    p = dict(patch or {})
    img_b64 = image_base64 or p.pop("image_base64", None) or p.pop("image_data_url", None)

    def _commit_upsert() -> dict:
        if img_b64:
            kind = p.get("kind") if p.get("kind") in KINDS else "area"
            item_id = p.get("id") if ITEM_ID_RE.match(str(p.get("id") or "")) else new_item_id(kind)
            if not (str(item_id).startswith("ar_") or str(item_id).startswith("qa_")):
                item_id = new_item_id("qa" if kind == "qa" else "area")
            p["id"] = item_id
            p["image"] = save_capture_png(item_id, img_b64)
        with _legacy_file_lock(doc_file(doc_id)):
            conn = _open_rw()
            try:
                conn.execute("BEGIN IMMEDIATE")
                try:
                    existing: dict | None = None
                    if p.get("id"):
                        row = conn.execute(
                            "SELECT * FROM annotations WHERE doc_id = ? AND id = ?",
                            (doc_id, str(p["id"])),
                        ).fetchone()
                        if row is not None:
                            existing = pdf_db._row_to_annotation(row)
                    item = sanitize_item(p, existing, author=author)
                    validate_item(item)
                    pdf_db._upsert_annotation_tx(conn, doc_id, item)
                    pdf_db._bump_items_version_tx(conn, doc_id)
                    pdf_db._bump_lib_version_tx(conn)
                    conn.execute("COMMIT")
                    return item
                except BaseException:
                    if conn.in_transaction:
                        conn.execute("ROLLBACK")
                    raise
            finally:
                conn.close()

    if img_b64:
        with FileLock(CAPTURES_DIR / ".captures"):
            item = _commit_upsert()
    else:
        item = _commit_upsert()
    after_items_changed(doc_id)
    return item


def modify_item(doc_id: str, item_id: str, patch: dict, author: str = "agent") -> dict:
    """Update an existing item in place."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    with _legacy_file_lock(doc_file(doc_id)):
        conn = _open_rw()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                row = conn.execute(
                    "SELECT * FROM annotations WHERE doc_id = ? AND id = ?",
                    (doc_id, item_id),
                ).fetchone()
                if row is None:
                    raise PdfError(f"Note not found: {item_id}")
                existing = pdf_db._row_to_annotation(row)
                item = sanitize_item({**patch, "id": item_id}, existing, author=author)
                validate_item(item)
                pdf_db._upsert_annotation_tx(conn, doc_id, item)
                pdf_db._bump_items_version_tx(conn, doc_id)
                pdf_db._bump_lib_version_tx(conn)
                conn.execute("COMMIT")
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        finally:
            conn.close()
    after_items_changed(doc_id)
    return item


def cleanup_orphan_captures(min_age_seconds: float = 86400.0) -> int:
    """Remove unreferenced `.pdfnotes/captures/*.png` files older than `min_age_seconds`.

    Aborts without deleting anything if SQLite, legacy document JSON, or reader state is unreadable,
    or if migration is in progress. Preserves captures referenced by annotations, capture_tray,
    non-terminal ai_tasks snapshots, or the active context.
    """
    if not CAPTURES_DIR.is_dir():
        return 0
    with FileLock(CAPTURES_DIR / ".captures"):
        referenced: set[str] = set()
        if DB_FILE.is_file():
            conn: sqlite3.Connection | None = None
            try:
                conn = pdf_db.connect_ro(DB_FILE)
                if conn is None or not pdf_db.is_migrated_ro(conn):
                    return 0
                pdf_db.check_legacy_writer_conflict_ro(conn, LIBRARY_FILE, DOCS_DIR)
                referenced.update(pdf_db.list_referenced_captures_ro(conn))
            except (sqlite3.Error, ValueError, PdfError, OSError) as exc:
                print(f"[pdf-reader] capture cleanup skipped for {DB_FILE}: {exc}", file=sys.stderr)
                return 0
            finally:
                if conn is not None:
                    conn.close()
        else:
            try:
                doc_paths = list(DOCS_DIR.iterdir())
            except FileNotFoundError:
                doc_paths = []
            except OSError as exc:
                print(f"[pdf-reader] capture cleanup skipped for {DOCS_DIR}: {exc}", file=sys.stderr)
                return 0
            for doc_path in doc_paths:
                if doc_path.suffix != ".json":
                    continue
                try:
                    raw = json.loads(doc_path.read_text("utf-8"))
                    if not isinstance(raw, dict) or not isinstance(raw.get("items"), list):
                        raise ValueError("expected an object with an items list")
                    for item in raw["items"]:
                        if not isinstance(item, dict):
                            raise ValueError("expected an item object")
                        image = str(item.get("image") or "").strip()
                        if image:
                            referenced.add(os.path.basename(image))
                except (OSError, ValueError) as exc:
                    print(f"[pdf-reader] capture cleanup skipped for {doc_path}: {exc}", file=sys.stderr)
                    return 0

        try:
            state = json.loads(STATE_FILE.read_text("utf-8"))
        except FileNotFoundError as exc:
            if STATE_FILE.is_symlink():
                print(f"[pdf-reader] capture cleanup skipped for {STATE_FILE}: {exc}", file=sys.stderr)
                return 0
            state = {}
        except (OSError, ValueError) as exc:
            print(f"[pdf-reader] capture cleanup skipped for {STATE_FILE}: {exc}", file=sys.stderr)
            return 0

        active_context = state.get("active_context") if isinstance(state, dict) else None
        if not isinstance(state, dict) or (active_context is not None and not isinstance(active_context, dict)):
            print(f"[pdf-reader] capture cleanup skipped for {STATE_FILE}: invalid reader state", file=sys.stderr)
            return 0
        if active_context:
            capture = active_context.get("capture_path")
            if capture is not None and not isinstance(capture, str):
                print(f"[pdf-reader] capture cleanup skipped for {STATE_FILE}: invalid capture path", file=sys.stderr)
                return 0
            if capture:
                referenced.add(os.path.basename(capture.strip()))
        now = time.time()
        removed = 0
        for png in CAPTURES_DIR.glob("*.png"):
            if png.name in referenced:
                continue
            try:
                if now - png.stat().st_mtime >= min_age_seconds:
                    png.unlink()
                    removed += 1
            except FileNotFoundError:
                continue
            except OSError as exc:
                print(f"[pdf-reader] capture cleanup failed for {png}: {exc}", file=sys.stderr)
        return removed


def delete_item(doc_id: str, item_id: str) -> dict | None:
    """Delete an existing item and unlink the auto-generated Markdown file if completely empty."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    with _legacy_file_lock(doc_file(doc_id)):
        conn = _open_rw()
        try:
            gone, remaining_count = pdf_db.delete_annotation_rw(conn, doc_id, item_id)
        finally:
            conn.close()
    if gone is None:
        return None
    after_items_changed(doc_id)
    if remaining_count == 0:
        doc = get_doc(doc_id)
        if doc:
            md = markdown_path(doc)
            if md.exists():
                ext = extract_user_section(md.read_text("utf-8"))
                if ext is not None and not ext.strip():
                    md.unlink(missing_ok=True)
    return gone


def save_anchor(doc_id: str, fp: str, item_id: str, rects: Any) -> bool:
    """Save automatically computed viewer rects for a highlight, bound to a specific PDF `fp`."""
    if not fp or not DOC_ID_RE.match(str(doc_id or "")):
        return False
    geometry = clean_rects(rects)
    if not geometry:
        return False
    with _legacy_file_lock(doc_file(doc_id)):
        conn = _open_rw()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                doc = pdf_db.get_doc_ro(conn, doc_id)
                if not doc or doc.get("fp") != fp:
                    conn.execute("COMMIT")
                    return False
                row = conn.execute(
                    "SELECT rects_json, anchor_fp FROM annotations WHERE doc_id = ? AND id = ?",
                    (doc_id, item_id),
                ).fetchone()
                if row is None:
                    conn.execute("COMMIT")
                    return False
                existing_rects = pdf_db._safe_json_loads(row["rects_json"], [])
                existing_fp = str(row["anchor_fp"] or "")
                if existing_rects and (not existing_fp or existing_fp == fp):
                    conn.execute("COMMIT")
                    return False
                conn.execute(
                    "UPDATE annotations SET rects_json = ?, anchor_fp = ?, updated_at = ? WHERE doc_id = ? AND id = ?",
                    (json.dumps(geometry, ensure_ascii=False), fp, local_iso(), doc_id, item_id),
                )
                pdf_db._bump_items_version_tx(conn, doc_id)
                conn.execute("COMMIT")
                return True
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        finally:
            conn.close()


# ---------------------------------------------------------------------------
# OCR cache lookup (read-only) & SQLite + JSON mirror persistence (write)
# ---------------------------------------------------------------------------


def ocr_cache_file(doc_id: str) -> Path:
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    return CACHE_DIR / f"ocr_{doc_id}.json"


def read_ocr_cache_page(doc_id: str, page: int, fp: str | None = None) -> dict:
    """Pure read-only lookup of cached macOS Vision OCR data for one page."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        return {"blocks": [], "text": "", "cached": False}
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.read_ocr_page_ro(conn, doc_id, page, fp=fp)
        finally:
            conn.close()
    raw = read_json(ocr_cache_file(doc_id), None)
    if not isinstance(raw, dict):
        return {"blocks": [], "text": "", "cached": False}
    if fp and raw.get("fp") != fp:
        return {"blocks": [], "text": "", "cached": False}
    pages = raw.get("pages")
    if not isinstance(pages, dict):
        return {"blocks": [], "text": "", "cached": False}
    entry = pages.get(str(int(page)))
    if not isinstance(entry, dict):
        return {"blocks": [], "text": "", "cached": False}
    blocks = entry.get("blocks") if isinstance(entry.get("blocks"), list) else []
    text = str(entry.get("text") or "")
    return {"blocks": blocks, "text": text, "cached": True}


def rebuild_ocr_mirror(doc_id: str) -> Path:
    """Atomically rebuild `CACHE_DIR/ocr_<doc_id>.json` from SQLite and clear pending marker."""
    cache_path = ocr_cache_file(doc_id)
    with FileLock(cache_path):
        conn = _open_rw()
        try:
            cur_ver, fp, lang, pages = pdf_db.read_all_ocr_pages_ro(conn, doc_id)
            write_json_atomic(
                cache_path,
                {
                    "doc_id": doc_id,
                    "fp": fp,
                    "lang": lang,
                    "updated_at": local_iso(),
                    "pages": pages,
                },
            )
            pdf_db.clear_ocr_mirror_pending_rw(conn, doc_id, cur_ver)
            return cache_path
        finally:
            conn.close()


def save_ocr_pages(doc_id: str, fp: str, lang: str, pages: dict[int, dict[str, Any]]) -> Path:
    """Commit OCR results to SQLite and update `CACHE_DIR/ocr_<doc_id>.json` post-commit."""
    cache_path = ocr_cache_file(doc_id)
    conn = _open_rw()
    try:
        pdf_db.save_ocr_pages_rw(conn, doc_id, fp, lang, pages)
    finally:
        conn.close()
    try:
        rebuild_ocr_mirror(doc_id)
    except Exception as exc:
        print(f"[pdf-reader] OCR mirror rebuild deferred for {doc_id}: {exc}", file=sys.stderr)
    return cache_path


def sync_pending_ocr_mirrors() -> int:
    """Retry any pending OCR JSON mirror rebuilds recorded in `ocr_mirror_pending`."""
    conn = _open_ro()
    if conn is None:
        return 0
    try:
        pending = pdf_db.list_pending_ocr_mirrors_ro(conn)
    finally:
        conn.close()
    synced = 0
    for doc_id, _target_ver in pending:
        try:
            rebuild_ocr_mirror(doc_id)
            synced += 1
        except Exception as exc:
            print(f"[pdf-reader] OCR mirror retry failed for {doc_id}: {exc}", file=sys.stderr)
    return synced


# ---------------------------------------------------------------------------
# Markdown notes rendering & sync
# ---------------------------------------------------------------------------


def one_line(s: Any) -> str:
    return re.sub(r"\s+", " ", str(s if s is not None else "")).strip()


def yaml_str(s: Any) -> str:
    t = re.sub(r"[\r\n]+", " ", str(s if s is not None else ""))
    return '"' + t.replace("\\", "\\\\").replace('"', '\\"') + '"'


def file_url(path: str) -> str:
    return "file://" + urllib.parse.quote(str(path or ""), safe=";,/:@&=+$!*'")


def link_text(s: str) -> str:
    return re.sub(r"([\[\]])", r"\\\1", str(s or ""))


def split_lines(text: Any) -> list[str]:
    t = re.sub(r"\r\n?", "\n", str(text if text is not None else ""))
    t = re.sub(r"^\n+|\n+$", "", t)
    return t.split("\n")


def item_top(it: dict) -> float:
    rects = it.get("rects")
    if isinstance(rects, list) and rects:
        return min(float(r[1]) if isinstance(r, list) and len(r) > 1 else 0.0 for r in rects)
    return 2.0


def sort_items(items: list[dict]) -> list[dict]:
    def page_of(it: dict) -> float:
        try:
            return float(it.get("page") or 0)
        except (TypeError, ValueError):
            return 0.0

    return sorted(
        items,
        key=lambda it: (page_of(it), item_top(it), str(it.get("created_at") or ""), str(it.get("id") or "")),
    )


def render_item(it: dict) -> list[str]:
    out: list[str] = []
    kind = it.get("kind")
    if kind == "note":
        first, *rest = split_lines(it.get("comment"))
        out.append(f"- 📝 **Page Note**: {first.strip()}")
        out.extend(f"  {l.rstrip()}" if l.strip() else "" for l in rest)
        return out
    if kind == "qa":
        out.append(f"- ❓ **Q**: {one_line(it.get('question'))}")
        quote = one_line(it.get("quote"))
        if quote:
            out.append(f'  > Quote: "{quote[:300] + "…" if len(quote) > 300 else quote}"')
            out.append("  >")
        image = one_line(it.get("image"))
        if image:
            out.append(f"  > ![Captured region]({image})")
            out.append("  >")
        status = it.get("answer_status") or "pending"
        if status == "done" and str(it.get("answer") or "").strip():
            out.append("  > **A**:")
            out.extend(f"  > {l.rstrip()}" if l.strip() else "  >" for l in split_lines(it.get("answer")))
        elif status == "error":
            out.append("  > ⚠️ Answer could not be synced; check the conversation.")
        elif status in ("untracked", "done"):
            out.append("  > (See conversation for answer)")
        else:
            out.append("  > ⏳ Waiting for answer…")
        return out
    if kind == "area":
        color = it.get("color") if it.get("color") in COLORS else "yellow"
        out.append(f"- {COLOR_EMOJI[color]} **{COLOR_LABELS[color]} (Area)**:")
        image = one_line(it.get("image"))
        if image:
            out.append(f"  ![Area capture]({image})")
        quote = one_line(it.get("quote"))
        if quote:
            out.append(f"  > {quote}")
        if str(it.get("comment") or "").strip():
            first, *rest = split_lines(it.get("comment"))
            out.append(f"  - 💬 {first.strip()}")
            out.extend(f"    {l.rstrip()}" if l.strip() else "" for l in rest)
        return out
    color = it.get("color") if it.get("color") in COLORS else "yellow"
    quote = one_line(it.get("quote"))
    out.append(f"- {COLOR_EMOJI[color]} **{COLOR_LABELS[color]}**: {'==' + quote + '==' if quote else '(Region highlight)'}")
    if str(it.get("comment") or "").strip():
        first, *rest = split_lines(it.get("comment"))
        out.append(f"  - 💬 {first.strip()}")
        out.extend(f"    {l.rstrip()}" if l.strip() else "" for l in rest)
    return out


def extract_user_section(text: str) -> str | None:
    s = str(text or "")
    a = s.find(USER_START_KEY)
    if a < 0:
        return None
    line_end = s.find("\n", a)
    if line_end < 0:
        return None
    b = s.find(USER_END_KEY, line_end)
    if b < 0:
        return None
    return re.sub(r"^\n+|\s+$", "", s[line_end + 1 : b])


def render_markdown(doc: dict, items: list[dict], user_section: str = "", now: dt.datetime | None = None) -> str:
    stamp = local_stamp(now)
    title = doc.get("title") or stem_of(doc.get("name", "")) or doc.get("id", "")
    c = count_items(items)
    try:
        pages = int(doc.get("pages") or 0)
    except (TypeError, ValueError):
        pages = 0
    pages_part = f"{pages} pages · " if pages > 0 else ""
    areas_part = f"{c['areas']} areas · " if c["areas"] > 0 else ""
    offset = get_pdf_offset(doc)
    lines = [
        "---",
        f"title: {yaml_str(title)}",
        f"source_pdf: {yaml_str(doc.get('path') or '')}",
        f"doc_id: {yaml_str(doc.get('id'))}",
        f"pages: {pages}",
        f"highlights: {c['highlights']}",
        *([] if c["areas"] == 0 else [f"areas: {c['areas']}"]),
        f"page_notes: {c['notes']}",
        f"questions: {c['questions']}",
        *([] if offset == 0 else [f"pdf_offset: {offset}"]),
        f"updated: {yaml_str(stamp)}",
        "note_type: pdf_reading_notes",
        "---",
        "",
        f"# 📄 {title} · Reading Notes",
        "",
        f"> Source: [{link_text(doc.get('name') or title)}]({file_url(doc.get('path') or '')}) · {pages_part}"
        f"{c['highlights']} highlights · {areas_part}{c['notes']} page notes · {c['questions']} Q&A · Updated {stamp}",
        "> Auto-generated and synced live by the Antigravity PDF Reader plugin. Write your own summary between the `My Notes` markers below; it is preserved on every sync.",
        "",
        USER_START,
        re.sub(r"^\n+|\s+$", "", str(user_section or "")),
        USER_END,
    ]
    cur_page = None
    for it in sort_items(items):
        if it.get("page") != cur_page:
            cur_page = it.get("page")
            if offset != 0 and cur_page is not None:
                bp = format_book_page(int(cur_page), doc)
                heading = f"## Page {cur_page} ({bp})" if bp.startswith("前言") else f"## Page {cur_page} (Book p. {bp})"
            else:
                heading = f"## Page {cur_page}"
            lines.extend(["", heading, ""])
        lines.extend(render_item(it))
    return re.sub(r"\s+$", "", "\n".join(lines)) + "\n"


def markdown_path(doc: dict) -> Path:
    return NOTES_ROOT / (doc.get("md_name") or f"{sanitize_file_stem(stem_of(doc.get('name', '')))}.md")


def write_markdown(doc_id: str, now: dt.datetime | None = None) -> Path | None:
    """Regenerate the Markdown note for `doc_id` without ever unlinking files."""
    doc = get_doc(doc_id)
    if not doc:
        return None
    items = load_items(doc_id)
    md = markdown_path(doc)
    existing = md.read_text("utf-8") if md.exists() else None
    user = ""
    if existing is not None:
        ext = extract_user_section(existing)
        if ext is None:
            write_text_atomic(BACKUP_DIR / f"{md.stem}.{dt.datetime.now().strftime('%Y%m%d_%H%M%S')}.md", existing)
        else:
            user = ext
    if not items and not user.strip():
        return None
    write_text_atomic(md, render_markdown(doc, items, user, now))
    return md


def _install_file_atomic(src: Path, target: Path) -> None:
    """Move `src` onto `target` atomically, falling back to same-filesystem copy on EXDEV."""
    try:
        os.replace(src, target)
        return
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
    tmp = target.with_name(f"{target.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
    try:
        shutil.copyfile(src, tmp)
        os.replace(tmp, target)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
    src.unlink(missing_ok=True)


def save_upload(name: str, data_base64: str = "", temp_path: str = "") -> dict:
    """Save an uploaded PDF into `Imported PDFs` (deduplicating by size + SHA-256) and register it."""
    base_name = os.path.basename(str(name or "document.pdf"))
    stem = sanitize_file_stem(re.sub(r"\.pdf$", "", base_name, flags=re.I))
    IMPORT_DIR.mkdir(parents=True, exist_ok=True)

    if temp_path:
        src = Path(temp_path).resolve()
        if not src.is_file() or RUN_DIR.resolve() not in src.parents:
            raise PdfError("Invalid temporary upload path")
        src_size = src.stat().st_size
        if src_size < 16 or not looks_like_pdf(str(src)):
            raise PdfError("Dropped file is not a valid PDF")
        src_fp = fingerprint(str(src))
        with FileLock(IMPORT_DIR / ".upload"):
            target = IMPORT_DIR / f"{stem}.pdf"
            i = 2
            duplicate = False
            while target.exists():
                try:
                    if target.stat().st_size == src_size and fingerprint(str(target)) == src_fp:
                        duplicate = True
                        break
                except OSError:
                    pass
                target = IMPORT_DIR / f"{stem} ({i}).pdf"
                i += 1
            if duplicate:
                src.unlink(missing_ok=True)
            else:
                _install_file_atomic(src, target)
    else:
        try:
            buf = base64.b64decode(str(data_base64 or ""), validate=False)
        except Exception as exc:
            raise PdfError("Uploaded PDF payload is not valid base64") from exc
        if len(buf) < 16 or b"%PDF-" not in buf[:1024]:
            raise PdfError("Dropped file is not a valid PDF")
        buf_size = len(buf)
        buf_fp = hashlib.sha256(buf).hexdigest()
        with FileLock(IMPORT_DIR / ".upload"):
            target = IMPORT_DIR / f"{stem}.pdf"
            i = 2
            while target.exists():
                try:
                    if target.stat().st_size == buf_size and fingerprint(str(target)) == buf_fp:
                        break
                except OSError:
                    pass
                target = IMPORT_DIR / f"{stem} ({i}).pdf"
                i += 1
            if not target.exists():
                write_bytes_atomic(target, buf)
    doc = register_doc(str(target))
    return {"doc": public_doc(doc), "savedAs": str(target), "name": target.name}


# ---------------------------------------------------------------------------
# JSON-Lines stdio RPC worker (`python3 -u pdf_store.py --stdio-worker`)
# ---------------------------------------------------------------------------


def _require_doc(doc_id: str) -> dict:
    doc = get_doc(doc_id)
    if not doc:
        raise PdfError("Document not found in library; please reopen the PDF")
    return doc


def _dispatch_rpc(method: str, params: dict) -> Any:
    p = params if isinstance(params, dict) else {}

    if method == "list_docs":
        return {"docs": list_docs(), "notesRoot": str(NOTES_ROOT)}

    if method == "get_doc":
        return {"doc": public_doc(get_doc(str(p.get("doc") or "")))}

    if method == "register_doc":
        touch = bool(p.get("touch", True))
        path = str(p.get("path") or "").strip()
        if not path and p.get("doc"):
            existing = _require_doc(str(p.get("doc")))
            path = existing["path"]
        doc = register_doc(path, touch=touch)
        return {"doc": public_doc(doc)}

    if method == "update_doc":
        doc_id = str(p.get("doc") or "")
        fp = p.get("fp") if "fp" in p else None
        patch = p.get("patch") if isinstance(p.get("patch"), dict) else {
            k: p[k] for k in META_FIELDS if k in p
        }
        updated = update_doc_meta(doc_id, patch, fp=str(fp) if fp is not None else None)
        return {"doc": public_doc(updated)}

    if method == "forget_doc":
        return {"ok": forget_doc(str(p.get("doc") or ""))}

    if method == "load_doc_bundle":
        doc = _require_doc(str(p.get("doc") or ""))
        md = markdown_path(doc)
        return {
            "doc": public_doc(doc),
            "items": load_items(doc["id"]),
            "sig": items_sig(doc["id"]),
            "mdPath": str(md) if md.exists() else "",
        }

    if method == "load_items":
        doc_id = str(p.get("doc") or "")
        return {"items": load_items(doc_id), "sig": items_sig(doc_id)}

    if method == "upsert_item":
        doc = _require_doc(str(p.get("doc") or ""))
        raw_item = p.get("item") if isinstance(p.get("item"), dict) else {}
        img_b64 = p.get("image_base64")
        item = upsert_item(
            doc["id"],
            raw_item,
            author=str(raw_item.get("author") or "user"),
            image_base64=str(img_b64) if img_b64 else None,
        )
        return {"item": item, "sig": items_sig(doc["id"])}

    if method == "delete_item":
        doc = _require_doc(str(p.get("doc") or ""))
        gone = delete_item(doc["id"], str(p.get("id") or ""))
        return {"item": gone, "sig": items_sig(doc["id"])}

    if method == "save_anchor":
        ok = save_anchor(
            str(p.get("doc") or ""),
            str(p.get("fp") or ""),
            str(p.get("id") or ""),
            p.get("rects"),
        )
        return {"ok": ok}

    if method == "write_markdown":
        doc = _require_doc(str(p.get("doc") or ""))
        md = write_markdown(doc["id"])
        return {"path": str(md) if md else ""}

    if method == "export_annotated_pdf":
        doc = _require_doc(str(p.get("doc") or ""))
        if str(MODULE_DIR) not in sys.path:
            sys.path.insert(0, str(MODULE_DIR))
        import pdf_layout  # lazy import to keep cold start <20ms

        dest = pdf_layout.export_annotated_pdf(
            doc,
            load_items(doc["id"]),
            output_path=str(p.get("output_path") or ""),
        )
        return {"path": str(dest)}

    if method == "read_ocr_cache":
        doc_id = str(p.get("doc") or "")
        doc = get_doc(doc_id)
        try:
            page = int(p.get("page") or 1)
        except (TypeError, ValueError):
            page = 1
        fp = doc.get("fp") if doc else None
        return read_ocr_cache_page(doc_id, page, fp=fp)

    if method == "read_native_annots":
        doc = _require_doc(str(p.get("doc") or ""))
        if str(MODULE_DIR) not in sys.path:
            sys.path.insert(0, str(MODULE_DIR))
        import pdf_layout  # lazy import to keep cold start <20ms

        items = pdf_layout.read_native_annots(doc["path"])
        return {"items": items}

    if method == "poll_sigs":
        doc_id = str(p.get("doc") or "")
        return {
            "libSig": lib_sig(),
            "sig": items_sig(doc_id) if doc_id else "0:0",
        }

    if method == "save_upload":
        return save_upload(
            str(p.get("name") or "document.pdf"),
            str(p.get("data_base64") or ""),
            temp_path=str(p.get("temp_path") or ""),
        )

    raise PdfError(f"Unknown RPC method: {method}")


def run_stdio_worker() -> int:
    """Line-delimited JSON RPC loop on stdin/stdout."""
    try:
        sync_pending_ocr_mirrors()
    except Exception as exc:
        print(f"[pdf-reader] OCR mirror sync failed: {exc}", file=sys.stderr)
    try:
        cleanup_orphan_captures()
    except Exception as exc:
        print(f"[pdf-reader] capture cleanup failed: {exc}", file=sys.stderr)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id: Any = None
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise PdfError("RPC request must be a JSON object")
            req_id = req.get("id")
            method = str(req.get("method") or "")
            params = req.get("params") if isinstance(req.get("params"), dict) else {}
            result = _dispatch_rpc(method, params)
            resp = {"id": req_id, "ok": True, "result": result}
        except Exception as exc:
            resp = {"id": req_id, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if "--stdio-worker" in args:
        return run_stdio_worker()
    print("Usage: python3 -u pdf_store.py --stdio-worker", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
