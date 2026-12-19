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
  <NOTES_ROOT>/.pdfnotes/knowledge.db         books, annotations, tasks, OCR, drafts and knowledge graphs
  <NOTES_ROOT>/.pdfnotes/library.json         legacy library migration source
  <NOTES_ROOT>/.pdfnotes/docs/<id>.json       highlights / area captures / page notes / legacy Q&A
  <NOTES_ROOT>/.pdfnotes/captures/<id>.png    saved PNG crops for `ar_...` and legacy `qa_...`
  <NOTES_ROOT>/.pdfnotes/cache/ocr_<id>.json  macOS Vision OCR cache keyed by `fp`
  <NOTES_ROOT>/.pdfnotes/drafts/<id>.md       reader-managed proposal for manual Markdown merge
  <NOTES_ROOT>/.pdfnotes/run/                  default runtime directory, private to this library
  <RUN_DIR>/*-vN.*                             versioned viewer state, commands and active capture
  <RUN_DIR>/library-scope/owner                scope marker shared by MCP and the reader gateway
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import datetime as dt
import errno
import hashlib
import json
import os
import re
import secrets
import tempfile
import shutil
import sqlite3
import stat
import sys
import time
import urllib.parse
import unicodedata
import zlib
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
# Keep in sync with the gateway and loader. Version all runtime messages
# together so an upgrade cannot consume unscoped state left by an old reader.
READER_PROTOCOL = 4

# Mutable path globals refreshed via `refresh_paths()` (supports env overrides & test reloads).
NOTES_ROOT: Path = HOME / "Documents" / "PDF Notes"
DATA_DIR: Path = NOTES_ROOT / ".pdfnotes"
DOCS_DIR: Path = DATA_DIR / "docs"
CACHE_DIR: Path = DATA_DIR / "cache"
CAPTURES_DIR: Path = DATA_DIR / "captures"
DRAFTS_DIR: Path = DATA_DIR / "drafts"
BIN_DIR: Path = DATA_DIR / "bin"
IMPORT_DIR: Path = NOTES_ROOT / "Imported PDFs"
LIBRARY_FILE: Path = DATA_DIR / "library.json"
DB_FILE: Path = DATA_DIR / "knowledge.db"
DEFAULT_RUN_DIR: Path = DATA_DIR / "run"
RUN_DIR: Path = DEFAULT_RUN_DIR
STATE_FILE: Path = RUN_DIR / f"state-v{READER_PROTOCOL}.json"
OPEN_REQUEST_FILE: Path = RUN_DIR / f"open_request-sidecar-v{READER_PROTOCOL}.json"
NAV_REQUEST_FILE: Path = RUN_DIR / f"nav_request-sidecar-v{READER_PROTOCOL}.json"
STANDALONE_FILE: Path = RUN_DIR / f"standalone-v{READER_PROTOCOL}.json"
CONTEXT_CAPTURE_FILE: Path = RUN_DIR / f"context_capture-v{READER_PROTOCOL}.png"
RUNTIME_SCOPE: str


def refresh_paths() -> None:
    """Recompute storage & runtime paths from current environment variables."""
    global NOTES_ROOT, DATA_DIR, DOCS_DIR, CACHE_DIR, CAPTURES_DIR, DRAFTS_DIR
    global BIN_DIR, IMPORT_DIR, LIBRARY_FILE, DB_FILE, DEFAULT_RUN_DIR, RUN_DIR
    global STATE_FILE, OPEN_REQUEST_FILE, NAV_REQUEST_FILE, STANDALONE_FILE, CONTEXT_CAPTURE_FILE, RUNTIME_SCOPE

    NOTES_ROOT = Path(os.environ.get("PDF_READER_NOTES_DIR") or (HOME / "Documents" / "PDF Notes"))
    DATA_DIR = NOTES_ROOT / ".pdfnotes"
    DOCS_DIR = DATA_DIR / "docs"
    CACHE_DIR = DATA_DIR / "cache"
    CAPTURES_DIR = DATA_DIR / "captures"
    DRAFTS_DIR = DATA_DIR / "drafts"
    BIN_DIR = DATA_DIR / "bin"
    IMPORT_DIR = NOTES_ROOT / "Imported PDFs"
    LIBRARY_FILE = DATA_DIR / "library.json"
    DB_FILE = DATA_DIR / "knowledge.db"
    DEFAULT_RUN_DIR = DATA_DIR / "run"
    RUN_DIR = Path(os.environ.get("PDF_READER_RUN_DIR") or DEFAULT_RUN_DIR)
    STATE_FILE = RUN_DIR / f"state-v{READER_PROTOCOL}.json"
    OPEN_REQUEST_FILE = RUN_DIR / f"open_request-sidecar-v{READER_PROTOCOL}.json"
    NAV_REQUEST_FILE = RUN_DIR / f"nav_request-sidecar-v{READER_PROTOCOL}.json"
    STANDALONE_FILE = RUN_DIR / f"standalone-v{READER_PROTOCOL}.json"
    CONTEXT_CAPTURE_FILE = RUN_DIR / f"context_capture-v{READER_PROTOCOL}.png"
    RUNTIME_SCOPE = hashlib.sha256(os.path.normcase(str(NOTES_ROOT.resolve())).encode("utf-8")).hexdigest()


refresh_paths()


def runtime_scope_matches() -> bool:
    """Read-only check; missing, malformed and foreign markers never grant access."""
    try:
        return (RUN_DIR / "library-scope" / "owner").read_bytes() == RUNTIME_SCOPE.encode("ascii")
    except OSError:
        return False


def claim_runtime_scope() -> None:
    """Bind an empty or legacy runtime directory to this library, without changing legacy files."""
    if runtime_scope_matches():
        return
    marker = RUN_DIR / "library-scope"
    message = (f"Reader runtime directory {RUN_DIR} cannot be used by this notes library. "
               "Choose a different PDF_READER_RUN_DIR, or close all readers and move the old runtime directory aside.")
    try:
        RUN_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        if not os.path.lexists(marker):
            # Publish a populated directory atomically. Rename cannot replace a
            # populated marker if another process has claimed it first.
            with tempfile.TemporaryDirectory(prefix=".reader-scope-", dir=RUN_DIR) as tmp:
                staged = Path(tmp) / "scope"
                staged.mkdir(mode=0o700)
                (staged / "owner").write_bytes(RUNTIME_SCOPE.encode("ascii"))
                try:
                    staged.rename(marker)
                except OSError:
                    if not os.path.lexists(marker):
                        raise
    except OSError as exc:
        raise PdfError(message) from exc
    if not runtime_scope_matches():
        raise PdfError(message)


def read_reader_state() -> dict:
    if not runtime_scope_matches():
        return {}
    state = read_json(STATE_FILE, {})
    return state if isinstance(state, dict) else {}


COLORS = ["yellow", "red", "green", "blue"]
COLOR_LABELS = {"yellow": "Key Point", "red": "Hard", "green": "Concept", "blue": "Question"}
COLOR_EMOJI = {"yellow": "🟨", "red": "🟥", "green": "🟩", "blue": "🟦"}
KINDS = {"highlight", "area", "note", "qa", "ai_note"}
TRAY_KINDS = {"area", "selection"}
TASK_EXECUTION_MODES = {"direct", "mcp"}
TASK_TARGET_MODES = {"pdf_annotation", "chat_handoff", "toc_build", "kg_extract"}
MAX_TRAY_IMAGES = 8
CHAT_HANDOFF_TTL_SECONDS = 86400
MCP_TASK_TTL_SECONDS = 86400
DIRECT_VIEW_REVOKE_TTL_SECONDS = 86400
READER_VIEW_RE = re.compile(r"rv_[0-9a-f]{32}")
QA_STATUS = {"pending", "done", "error", "untracked"}
USER_START = "<!-- My Notes:start (content between these two comment lines is preserved across syncs) -->"
USER_END = "<!-- My Notes:end -->"
_MY_NOTES_LINE_RE = re.compile(
    r"^ {0,3}(?:(?P<fence>`{3,}|~{3,})(?P<info>[^\r\n]*)"
    r"|(?P<marker><!-- My Notes:(?P<role>start|end)(?=[ \t])[^\r\n]*?-->))[ \t]*\r?$",
    re.MULTILINE,
)
_MY_NOTES_SCAN_RE = re.compile(r"^(?: {0,3}(?:`{3,}|~{3,})[^\r\n]*|[^\r\n]*(?:<!--|-->)[^\r\n]*)\r?$",
                               re.MULTILINE)
_HTML_COMMENT_TOKEN_RE = re.compile(r"<!--|-->|`+")
_MD_FRONT_MATTER_LIMIT = 65_536
_MD_FRONT_MATTER_OPEN_RE = re.compile(r"\A\ufeff?---[ \t]*(?:\r?\n|$)")
_MD_FRONT_MATTER_END_RE = re.compile(r"^(?:---|\.\.\.)[ \t]*(?:#[^\r\n]*)?\r?$", re.MULTILINE)
_MD_OWNER_KEY_RE = re.compile(
    r"""^(?P<key>"doc_id"|'doc_id'|doc_id|"source_fp"|'source_fp'|source_fp)[ \t]*(?::(?P<value>.*)|$)"""
)
_MD_OWNER_VALUE_RE = re.compile(
    r"""(?:"([0-9a-f]+)"|'([0-9a-f]+)'|([0-9a-f]+))(?:[ \t]+#.*)?[ \t]*""", re.IGNORECASE | re.ASCII
)

DOC_ID_RE = re.compile(r"^[a-f0-9]{6,40}$")
ITEM_ID_RE = re.compile(r"^[a-z]{2}_[A-Za-z0-9_]{6,60}$")
PNG_SIG = b"\x89PNG\r\n\x1a\n"
MAX_CAPTURE_BYTES = 12 * 1024 * 1024
PNG_DATA_URL_PREFIX = "data:image/png;base64,"
MAX_CAPTURE_BASE64_CHARS = 4 * ((MAX_CAPTURE_BYTES + 2) // 3)
MAX_SINGLE_CAPTURE_SIDE = 2400  # Same ceiling as the MCP PDF crop renderer.

MAX_PAGE_NOTE_CHARS = 20_000

STRING_FIELDS = [
    ("quote", 4000),
    ("prefix", 64),
    ("suffix", 64),
    ("comment", MAX_PAGE_NOTE_CHARS),
    ("question", 8000),
    ("answer", 200000),
    ("conversation_id", 80),
    ("answered_at", 40),
    ("image", 500),
]

META_FIELDS = {"pages", "last_page", "meta_title", "opened_at", "pdf_offset", "page_labels"}
_READER_POSITION_VIEW_RE = re.compile(r"[0-9a-f]{32}")
_READER_POSITION_MAX_AGE_US = 5 * 60 * 1_000_000
_READER_POSITION_FUTURE_US = 5 * 1_000_000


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


@contextlib.contextmanager
def _legacy_write_connection(path: Path, *, always_lock: bool = False):
    """Migrate before taking an individual legacy file lock, then recheck under it."""
    with contextlib.closing(_open_rw()) as conn:
        lock = FileLock(path) if always_lock or path.is_file() else contextlib.nullcontext()
        with lock:
            pdf_db.check_legacy_writer_conflict_ro(conn, LIBRARY_FILE, DOCS_DIR)
            yield conn


def save_library(lib: dict) -> None:
    with _legacy_write_connection(LIBRARY_FILE) as conn:
        pdf_db.save_library_rw(conn, lib)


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

    def key(name: str) -> str:
        return unicodedata.normalize("NFC", name).casefold()

    used = {key(d["md_name"]) for group in ("docs", "forgotten") for d in lib[group].values()
            if isinstance(d, dict) and d.get("id") != doc_id and d.get("md_name")}
    if NOTES_ROOT.is_dir():
        used.update(key(path.name) for path in NOTES_ROOT.iterdir())
    name = f"{base}.md"
    counter = 1
    while key(name) in used:
        suffix = f"{doc_id[:6]}" + (f"-{counter}" if counter > 1 else "")
        name = f"{base} ({suffix}).md"
        counter += 1
    return name


def _notes_workspace_key(doc_id: str) -> str:
    return f"notes_workspace_edition:{doc_id}"


def _legacy_notes_workspace_edition(doc: dict, items: list[dict]) -> str:
    """Only claim an old unversioned notes workspace if the edition is unambiguous."""
    did, fp = str(doc.get("id") or ""), str(doc.get("fp") or "")
    original_id = bool(did) and (fp.startswith(did) or (
        len(did) > 24 and did[:24] == fp[:24] and did[24:].isdigit()
    ))
    if (len(fp) == 64 and original_id and all(
            not (item.get("source_fp") or item.get("anchor_fp"))
            or annotation_matches_edition(item, fp) for item in items)):
        return fp
    return ""


def _scope_notes_workspace(conn: sqlite3.Connection | None, doc: dict, items: list[dict] | None = None) -> list[dict]:
    """Do not associate a shared legacy Markdown/draft workspace with a new edition."""
    fp = doc["fp"]
    owner = None
    if conn is not None:
        current = conn.execute("SELECT fp FROM documents WHERE id=?", (doc["id"],)).fetchone()
        if current is None or current[0] != fp:
            raise PdfError("PDF changed. Reopen the document before opening its notes.")
        owner = conn.execute("SELECT value FROM schema_meta WHERE key=?",
                             (_notes_workspace_key(doc["id"]),)).fetchone()
    if owner is None and items is None:
        items = pdf_db.load_items_ro(conn, doc["id"]) if conn is not None else load_items(doc["id"])
    origin = owner[0] if owner is not None else _legacy_notes_workspace_edition(doc, items or [])
    if not origin or origin != fp:
        raise PdfError("Book notes and Markdown are from another or unverified edition. "
                       "Your files were preserved. Reopen the original edition to review them.")
    path = str(doc.get("path") or "")
    if os.path.exists(path) and not _verified_book(doc):
        raise PdfError("PDF changed. Reopen the document before opening its notes.")
    return [item for item in items or [] if annotation_matches_edition(item, fp)]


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


def _reader_position_key(doc_id: str) -> str:
    return f"reader_position:{doc_id}"


def _parse_reader_position(value: Any) -> tuple[int, str] | None:
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        return None
    action, view = value
    if type(action) is not int or not 0 < action <= 2**53 - 1:
        return None
    if not isinstance(view, str) or not _READER_POSITION_VIEW_RE.fullmatch(view):
        return None
    return action, view


def _reader_position(conn: sqlite3.Connection, doc: dict) -> tuple[int, str] | None:
    raw = pdf_db._read_meta_ro(conn, _reader_position_key(doc["id"]))
    if raw:
        try:
            fp, action, view = json.loads(raw)
        except (TypeError, ValueError):
            return None
        if fp == doc["fp"]:
            return _parse_reader_position((action, view))
    return None


def register_doc(value: str, touch: bool = True, *, expected_fp: str | None = None) -> dict:
    p, st, fp = validate_local_pdf(value)
    if expected_fp is not None and fp != expected_fp:
        raise PdfError("PDF changed before registration. Import or open it again.")
    conn = _open_rw()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            lib = pdf_db.load_library_ro(conn)
            docs = list(lib["docs"].values())
            doc = match_doc(docs, p, fp)
            reset_position = doc is None or doc.get("fp") != fp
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
                    conn.execute("INSERT OR IGNORE INTO schema_meta(key, value) VALUES (?, ?)",
                                 (_notes_workspace_key(doc_id), fp))
            else:
                if doc.get("fp") != fp:
                    old_items = pdf_db.load_items_ro(conn, doc["id"])
                    conn.execute("INSERT OR IGNORE INTO schema_meta(key, value) VALUES (?, ?)",
                                 (_notes_workspace_key(doc["id"]), _legacy_notes_workspace_edition(doc, old_items)))
                    import pdf_chat
                    pdf_chat.revoke_document(conn, doc["id"])
                    pdf_db._bump_tray_version_tx(conn, doc["id"])
                    pdf_db._bump_items_version_tx(conn, doc["id"], markdown_changed=False)
                    # Preserve legacy rows but quarantine unverified geometry on replacement.
                    for old in old_items:
                        if not old.get("source_fp"):
                            old["source_fp"] = old.get("anchor_fp") or "unknown"
                            pdf_db._upsert_annotation_tx(conn, doc["id"], old)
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
            if reset_position:
                conn.execute("DELETE FROM schema_meta WHERE key = ?", (_reader_position_key(doc["id"]),))
            result = dict(doc, last_page_intent=_reader_position(conn, doc))
            pdf_db._bump_lib_version_tx(conn)
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()
    import pdf_project

    pdf_project.refresh_status_best_effort_by_id(result["id"], expected_fp=result.get("fp"), ensure=True)
    return result


def get_doc(doc_id: str) -> dict | None:
    did = str(doc_id or "")
    if not did:
        return None
    conn = _open_ro()
    if conn is not None:
        try:
            conn.execute("BEGIN")
            doc = pdf_db.get_doc_ro(conn, did)
            if doc:
                doc["last_page_intent"] = _reader_position(conn, doc)
            return doc
        finally:
            conn.close()
    d = load_library()["docs"].get(did)
    return dict(d) if d else None


def list_docs() -> list[dict]:
    docs = list(load_library()["docs"].values())
    docs.sort(key=lambda d: str(d.get("opened_at") or ""), reverse=True)
    return [public_doc(d) for d in docs if isinstance(d, dict)]  # type: ignore[misc]


def update_doc_meta(
    doc_id: str, patch: dict, fp: str | None = None, *, last_page_intent: Any = None
) -> dict | None:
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
            patch = patch or {}
            position = _reader_position(conn, doc)
            incoming = _parse_reader_position(last_page_intent)
            if "last_page" in patch:
                # Order is a same-device resume hint, not a wall-clock lease.
                # Bound stale/future input; after a large backward clock jump
                # a fresh action can replace the now-future saved watermark.
                now_us = time.time_ns() // 1000
                accepted = (
                    incoming is not None and fp == doc["fp"]
                    and now_us - _READER_POSITION_MAX_AGE_US <= incoming[0] <= now_us + _READER_POSITION_FUTURE_US
                    and (position is None or position[0] > now_us + _READER_POSITION_FUTURE_US or incoming > position)
                )
                legacy = last_page_intent is None and position is None
                if not accepted and not legacy:
                    # A duplicate, stale, malformed or legacy write after an
                    # ordered write must not change the saved position.
                    patch = {k: v for k, v in patch.items() if k != "last_page"}
                    if not patch:
                        conn.execute("COMMIT")
                        return dict(doc, last_page_intent=position)
            for k, v in patch.items():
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
                        if incoming is not None:
                            position = incoming
                            conn.execute(
                                "INSERT OR REPLACE INTO schema_meta(key, value) VALUES (?, ?)",
                                (_reader_position_key(doc["id"]), json.dumps([doc["fp"], *position])),
                            )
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
            result = dict(doc, last_page_intent=position)
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()
    import pdf_project

    pdf_project.refresh_status_best_effort_by_id(result["id"], expected_fp=result.get("fp"), ensure=False)
    return result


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
            conn.execute("DELETE FROM index_pages WHERE doc_id = ?", (did,))
            conn.execute("DELETE FROM index_jobs WHERE doc_id = ?", (did,))
            if conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_runs'"
            ).fetchone():
                conn.execute("DELETE FROM graph_runs WHERE doc_id = ?", (did,))
            from pdf_mastery import invalidate_agent_pending
            import pdf_chat
            pdf_chat.revoke_document(conn, did)
            invalidate_agent_pending(conn, did)
            if conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_agent_turns'"
            ).fetchone():
                conn.execute("DELETE FROM knowledge_agent_turns WHERE doc_id=?", (did,))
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
    with _legacy_write_connection(doc_file(doc_id)) as conn:
        pdf_db.save_items_rw(conn, doc_id, items)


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
    elif kind == "ai_note":
        prefix = "ai"
    elif kind == "tray":
        prefix = "tr"
    elif kind == "task":
        prefix = "tk"
    elif kind == "handoff":
        return "ho_" + secrets.token_hex(32)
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


def _capture_png_bytes(data_or_base64: bytes | str) -> bytes:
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
    return buf


def save_capture_png(item_id: str, data_or_base64: bytes | str) -> str:
    """Validate and atomically save a PNG capture to `.pdfnotes/captures/<id>.png`."""
    sid = str(item_id or "")
    if not ITEM_ID_RE.match(sid) or not (sid.startswith("ar_") or sid.startswith("qa_") or sid.startswith("tr_")):
        raise PdfError("Invalid capture item id (must start with ar_, qa_, or tr_)")
    rel = f".pdfnotes/captures/{sid}.png"
    write_bytes_atomic(NOTES_ROOT / rel, _capture_png_bytes(data_or_base64))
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
            value = str(patch.get(key) or "")
            if key == "comment" and kind == "note" and len(value) > limit:
                raise PdfError(f"Page notes are limited to {limit:,} characters. Shorten the note before saving.")
            item[key] = value[:limit]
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
    if kind == "ai_note" and not str(item.get("comment") or "").strip():
        raise PdfError("AI note comment is empty")


def count_items(items: list[dict]) -> dict:
    counts = {"highlights": 0, "areas": 0, "notes": 0, "questions": 0}
    for it in items:
        k = it.get("kind")
        if k == "highlight":
            counts["highlights"] += 1
        elif k == "area":
            counts["areas"] += 1
        elif k in ("note", "ai_note"):
            counts["notes"] += 1
        elif k == "qa":
            counts["questions"] += 1
    return counts


def _mirror_file_status(doc_id: str) -> dict:
    if not DOC_ID_RE.fullmatch(doc_id):
        return {}
    status = read_json(DATA_DIR / "mirror" / f"{doc_id}.json", {})
    if not isinstance(status, dict) or not isinstance(status.get("markdown_revision"), int):
        return {}
    return {"markdown_revision": status["markdown_revision"],
            "markdown_pending": bool(status.get("markdown_pending"))}


def mirror_status(doc_id: str) -> dict:
    status = _mirror_file_status(doc_id)
    if DOC_ID_RE.fullmatch(doc_id) and not status.get("markdown_pending"):
        conn = _open_ro()
        if conn is not None:
            try:
                if pdf_db.pending_markdown_ro(conn, doc_id) is not None:
                    status["markdown_pending"] = True
            finally:
                conn.close()
    return status


def after_items_changed(doc_id: str, sync: dict | None = None) -> None:
    try:
        write_markdown(doc_id, rebuild=True, sync=sync)
    except Exception as exc:  # never fail a tool because of the Markdown mirror
        if sync is not None:
            sync["markdown_pending"] = True
        print(f"[pdf-reader] markdown sync failed: {exc}", file=sys.stderr)
    import pdf_project

    pdf_project.refresh_status_best_effort_by_id(doc_id, ensure=False)


def _annotation_file_generation(path: str) -> tuple[str, str] | None:
    import pdf_index

    try:
        return path, pdf_index._signature(path)
    except OSError:
        return None


def _verified_annotation_file(doc: dict, expected_fp: str) -> tuple[str, str]:
    generation = _annotation_file_generation(doc["path"])
    try:
        if (doc["fp"] == expected_fp and generation and _verified_book(doc)
                and _annotation_file_generation(doc["path"]) == generation):
            return generation
    except OSError:
        pass
    raise PdfError("PDF changed. Reopen before saving.")


def _check_annotation_file(path: str, generation: tuple[str, str]) -> None:
    # Keep full fingerprinting and PDF rendering outside the SQLite write lock.
    if _annotation_file_generation(path) != generation:
        raise PdfError("PDF changed. Reopen before saving.")


class _StagedAnnotationCapture:
    def __init__(self, temporary: Path, destination: Path):
        self.relative = destination.relative_to(NOTES_ROOT).as_posix()
        self.temporary = temporary
        self.destination = destination
        self.identity = temporary.stat()
        self.published = False

    def publish(self) -> None:
        if os.path.lexists(self.destination):
            raise PdfError("Capture name already in use. Try again.")
        os.replace(self.temporary, self.destination)
        self.published = True

    def rollback(self) -> None:
        """Only demote our own published image after a confirmed database rollback."""
        if self.published:
            with contextlib.suppress(OSError):
                if os.path.samestat(self.identity, self.destination.lstat()):
                    os.replace(self.destination, self.temporary)


@contextlib.contextmanager
def _stage_annotation_capture(kind: str, data: str | bytes | None):
    if data is None:
        yield None
        return
    png = _capture_png_bytes(data)
    prefix = "qa_" if kind == "qa" else "ar_"
    with FileLock(CAPTURES_DIR / ".captures"), tempfile.TemporaryDirectory(
        dir=CAPTURES_DIR, prefix=".pending-annotation-", ignore_cleanup_errors=True,
    ) as temp:
        staged = Path(temp) / "stage.png"
        staged.write_bytes(png)
        capture = _StagedAnnotationCapture(staged, CAPTURES_DIR / (prefix + secrets.token_hex(16) + ".png"))
        yield capture


def append_item(doc_id: str, patch: dict, author: str = "agent", *,
                sync: dict | None = None, expected_fp: str | None = None,
                expected_file: tuple[str, str] | None = None, capture_png: bytes | None = None) -> dict:
    """Append a new highlight, area capture, or page note without modifying/deleting existing items."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    explicit_id = bool(ITEM_ID_RE.match(str((patch or {}).get("id") or "")))
    item = sanitize_item(patch, None, author=author)
    d = _require_doc(doc_id)
    generation = _verified_annotation_file(d, expected_fp) if expected_fp is not None else None
    if expected_file is not None and generation != expected_file:
        raise PdfError("PDF changed. Reopen before saving.")
    check_file = (lambda path: _check_annotation_file(path, generation)) if generation is not None else None
    item["source_fp"] = d["fp"]
    if capture_png is not None and item["kind"] != "area":
        raise PdfError("A new capture belongs to an area note.")

    with _stage_annotation_capture(item["kind"], capture_png) as capture:
        if capture:
            item["image"] = capture.relative
        validate_item(item)
        with _legacy_write_connection(doc_file(doc_id)) as conn:
            for attempt in range(4):
                try:
                    pdf_db.insert_annotation_rw(conn, doc_id, item, check_file=check_file,
                                                publish_capture=capture.publish if capture else None,
                                                rollback_capture=capture.rollback if capture else None)
                    break
                except pdf_db.DuplicateAnnotation:
                    if explicit_id or attempt == 3:
                        raise
                    item["id"] = new_item_id(item["kind"])
    after_items_changed(doc_id, sync)
    return item


def _edit_version(item: dict) -> str:
    # Edits and undo can include a full item, including its cached geometry.
    fields = {k: v for k, v in item.items() if k not in ("edit_version", "updated_at")}
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()


def annotation_matches_edition(item: dict, fp: str) -> bool:
    """Legacy annotations may only have an anchor. Never infer their edition from the path."""
    return bool(fp) and (item.get("source_fp") or item.get("anchor_fp")) == fp


def _check_edit(conn, doc_id, existing, expected_fp, expected_version, restore=False):
    doc = pdf_db.get_doc_ro(conn, doc_id)
    if not doc or (expected_fp is not None and doc["fp"] != expected_fp):
        raise PdfError("PDF changed. Reopen the document.")
    if existing and not annotation_matches_edition(existing, doc["fp"]):
        raise PdfError("This annotation belongs to another PDF edition.")
    if expected_version is not None:
        if restore:
            if existing:
                raise PdfError("Annotation already exists. Refresh before restoring.")
        elif not existing or _edit_version(existing) != expected_version:
            raise PdfError("Annotation changed or was deleted. Reload before editing.")
    return doc["fp"]


def _reader_snapshot(doc_id):
    with contextlib.closing(_open_ro()) as conn:
        conn.execute("BEGIN")
        doc = pdf_db.get_doc_ro(conn, doc_id)
        if not doc:
            raise PdfError("Document missing")
        items = pdf_db.load_items_ro(conn, doc_id)
        return {"doc": public_doc(doc), "sig": pdf_db.items_sig_ro(conn, doc_id),
                "items": [dict(it, edit_version=_edit_version(it)) for it in items
                          if annotation_matches_edition(it, doc["fp"])]}


def upsert_item(
    doc_id: str, patch: dict, author: str = "user", image_base64: str | None = None, *, sync: dict | None = None,
    expected_fp=None, expected_version=None, restore=False,
) -> dict:
    """Create or update one item (used by frontend RPC; supports undo recreation and area captures)."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    p = dict(patch or {})
    img_b64 = image_base64 or p.pop("image_base64", None) or p.pop("image_data_url", None)

    generation = (_verified_annotation_file(_require_doc(doc_id), expected_fp)
                  if expected_fp is not None else None)

    kind = p.get("kind") if p.get("kind") in KINDS else "area"
    with _stage_annotation_capture(kind, img_b64 or None) as capture:
        if capture:
            item_id = p.get("id") if ITEM_ID_RE.match(str(p.get("id") or "")) else new_item_id(kind)
            if not (str(item_id).startswith("ar_") or str(item_id).startswith("qa_")):
                item_id = new_item_id("qa" if kind == "qa" else "area")
            p["id"] = item_id
            p["image"] = capture.relative
        with _legacy_write_connection(doc_file(doc_id)) as conn:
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
                fp = _check_edit(conn, doc_id, existing, expected_fp, expected_version, restore)
                item = sanitize_item(p, existing, author=author)
                if not existing:
                    item["source_fp"] = fp
                    if item.get("rects"):
                        item["anchor_fp"] = fp
                validate_item(item)
                pdf_db._upsert_annotation_tx(conn, doc_id, item)
                if expected_fp is not None:
                    item = pdf_db._row_to_annotation(conn.execute(
                        "SELECT * FROM annotations WHERE doc_id=? AND id=?", (doc_id, item["id"])).fetchone())
                    item["edit_version"] = _edit_version(item)
                pdf_db._bump_items_version_tx(conn, doc_id)
                pdf_db._bump_lib_version_tx(conn)
                if generation is not None:
                    current = conn.execute("SELECT path FROM documents WHERE id=?", (doc_id,)).fetchone()
                    _check_annotation_file(current["path"], generation)
                if capture:
                    capture.publish()
                conn.execute("COMMIT")
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                    if capture:
                        capture.rollback()
                raise
    after_items_changed(doc_id, sync)
    return item


def modify_item(doc_id: str, item_id: str, patch: dict, author: str = "agent", *,
                sync: dict | None = None, expected_fp: str | None = None) -> dict:
    """Update an existing item in place."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    with _legacy_write_connection(doc_file(doc_id)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM annotations WHERE doc_id = ? AND id = ?",
                (doc_id, item_id),
            ).fetchone()
            if row is None:
                raise PdfError(f"Note not found: {item_id}")
            existing = pdf_db._row_to_annotation(row)
            _check_edit(conn, doc_id, existing, expected_fp, None)
            if expected_fp is not None and not _verified_book(pdf_db.get_doc_ro(conn, doc_id)):
                raise PdfError("PDF changed. Reopen before saving.")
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
    after_items_changed(doc_id, sync)
    return item


_CAPTURE_REFERENCE = re.compile(rb"[A-Za-z0-9_-]+\.png", re.IGNORECASE)
_CAPTURE_SCAN_LIMIT = 64 * 1024 * 1024


def _markdown_capture_refs(raw: bytes) -> set[str]:
    """Conservatively retain references, including inline code and encoded paths."""
    return {part.decode("ascii").lower()
            for part in _CAPTURE_REFERENCE.findall(urllib.parse.unquote_to_bytes(raw))}


def _scan_markdown_capture_refs() -> set[str]:
    """Find references in originals, merge proposals and local recovery files."""
    referenced: set[str] = set()
    remaining = _CAPTURE_SCAN_LIMIT

    def fail(error: OSError) -> None:
        raise error

    def ensure_regular(path: Path) -> os.stat_result:
        mode = path.lstat()
        if not stat.S_ISREG(mode.st_mode):
            raise OSError("cannot safely inspect Markdown for capture references")
        return mode

    # Restrict scanning to this configured library; do not follow symlinks.
    # If Markdown can be reached through a link, keep the captures instead.
    for root, dirs, filenames in os.walk(NOTES_ROOT, onerror=fail, followlinks=False):
        directory = Path(root)
        for name in dirs[:]:
            child = directory / name
            if child in (CAPTURES_DIR, IMPORT_DIR, CACHE_DIR, BIN_DIR):
                dirs.remove(name)
                continue
            if child.is_symlink():
                raise OSError("linked notes folders may still reference captures")
        for name in filenames:
            if Path(name).suffix.lower() not in {".md", ".markdown"}:
                continue
            path = directory / name
            before = ensure_regular(path)
            if before.st_size > remaining:
                raise OSError("Markdown capture scan exceeded its budget")
            with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)), "rb") as f:
                opened = os.fstat(f.fileno())
                if not stat.S_ISREG(opened.st_mode) or not os.path.samestat(before, opened):
                    raise OSError("Markdown changed during capture scan")
                raw = f.read(remaining + 1)
            after = ensure_regular(path)
            if (not os.path.samestat(before, after) or
                    (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size)):
                raise OSError("Markdown changed during capture scan")
            remaining -= len(raw)
            if remaining < 0:
                raise OSError("Markdown capture scan exceeded its budget")
            referenced.update(_markdown_capture_refs(raw))
    return referenced


def find_capture_review_candidates(min_age_seconds: float = 86400.0) -> list[Path]:
    """Read-only inventory of old captures that have no known reference.

    A candidate is not proof that a file is safe to delete. External Markdown
    editors, copied notes, and backups can create a reference after any scan,
    and do not share our library lock. Never remove a capture based on this scan.
    An incomplete migration or unreadable reference source yields no candidates.
    """
    if not CAPTURES_DIR.is_dir():
        return []
    with FileLock(CAPTURES_DIR / ".captures"):
        referenced: set[str] = set()
        if DB_FILE.is_file():
            conn: sqlite3.Connection | None = None
            try:
                conn = pdf_db.connect_ro(DB_FILE)
                if conn is None or not pdf_db.is_migrated_ro(conn):
                    return []
                pdf_db.check_legacy_writer_conflict_ro(conn, LIBRARY_FILE, DOCS_DIR)
                if conn.execute("SELECT 1 FROM schema_meta WHERE key = 'v2_migration_warnings'").fetchone():
                    return []
                referenced.update(pdf_db.list_referenced_captures_ro(conn))
                remaining = _CAPTURE_SCAN_LIMIT
                for (draft,) in conn.execute("SELECT draft_text FROM notes_drafts WHERE draft_text IS NOT NULL"):
                    raw = draft.encode("utf-8")
                    remaining -= len(raw)
                    if remaining < 0:
                        return []
                    referenced.update(_markdown_capture_refs(raw))
            except (sqlite3.Error, ValueError, PdfError, OSError) as exc:
                print(f"[pdf-reader] capture inventory skipped for {DB_FILE}: {exc}", file=sys.stderr)
                return []
            finally:
                if conn is not None:
                    conn.close()
        else:
            try:
                doc_paths = list(DOCS_DIR.iterdir())
            except FileNotFoundError:
                doc_paths = []
            except OSError as exc:
                print(f"[pdf-reader] capture inventory skipped for {DOCS_DIR}: {exc}", file=sys.stderr)
                return []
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
                    print(f"[pdf-reader] capture inventory skipped for {doc_path}: {exc}", file=sys.stderr)
                    return []

        try:
            if runtime_scope_matches():
                state = json.loads(STATE_FILE.read_text("utf-8"))
            elif os.path.lexists(STATE_FILE):
                return []
            else:
                state = {}
        except FileNotFoundError as exc:
            if STATE_FILE.is_symlink():
                print(f"[pdf-reader] capture inventory skipped for {STATE_FILE}: {exc}", file=sys.stderr)
                return []
            state = {}
        except (OSError, ValueError) as exc:
            print(f"[pdf-reader] capture inventory skipped for {STATE_FILE}: {exc}", file=sys.stderr)
            return []

        active_context = state.get("active_context") if isinstance(state, dict) else None
        if not isinstance(state, dict) or (active_context is not None and not isinstance(active_context, dict)):
            print(f"[pdf-reader] capture inventory skipped for {STATE_FILE}: invalid reader state", file=sys.stderr)
            return []
        if active_context:
            capture = active_context.get("capture_path")
            if capture is not None and not isinstance(capture, str):
                print(f"[pdf-reader] capture inventory skipped for {STATE_FILE}: invalid capture path", file=sys.stderr)
                return []
            if capture:
                referenced.add(os.path.basename(capture.strip()))
        referenced = {name.lower() for name in referenced}
        now = time.time()
        candidates = []
        for png in CAPTURES_DIR.glob("*.png"):
            if png.name.lower() in referenced or not _CAPTURE_REFERENCE.fullmatch(os.fsencode(png.name)):
                continue
            try:
                before = png.lstat()
            except FileNotFoundError:
                continue
            except OSError as exc:
                print(f"[pdf-reader] capture inventory failed for {png}: {exc}", file=sys.stderr)
                continue
            if stat.S_ISREG(before.st_mode) and now - before.st_mtime >= min_age_seconds:
                candidates.append((png, before))
        if not candidates:
            return []
        try:
            referenced.update(_scan_markdown_capture_refs())
        except (OSError, ValueError) as exc:
            print(f"[pdf-reader] Markdown capture inventory skipped: {exc}", file=sys.stderr)
            return []

        candidates_for_review: list[Path] = []
        for png, before in candidates:
            if png.name.lower() in referenced:
                continue
            try:
                current = png.lstat()
                if (os.path.samestat(before, current) and
                        (before.st_ctime_ns, before.st_mtime_ns, before.st_size)
                        == (current.st_ctime_ns, current.st_mtime_ns, current.st_size)):
                    candidates_for_review.append(png)
            except FileNotFoundError:
                continue
            except OSError as exc:
                print(f"[pdf-reader] capture inventory failed for {png}: {exc}", file=sys.stderr)
        return sorted(candidates_for_review)


def delete_item(doc_id: str, item_id: str, *, sync: dict | None = None, expected_fp=None, expected_version=None) -> dict | None:
    """Delete an item, keeping any existing Markdown for review even on final deletion."""
    if expected_fp is not None:
        loaded = _require_doc(doc_id)
        if loaded["fp"] != expected_fp or not _verified_book(loaded):
            raise PdfError("PDF changed. Reopen before deleting.")
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    with _legacy_write_connection(doc_file(doc_id)) as conn:
        gone, _ = pdf_db.delete_annotation_rw(conn, doc_id, item_id, check=lambda row: _check_edit(
            conn, doc_id, row, expected_fp, expected_version))
    if gone is None:
        return None
    after_items_changed(doc_id, sync)
    return gone


def save_anchor(doc_id: str, fp: str, item_id: str, rects: Any, *,
                expected_version: str | None = None, sync: dict | None = None) -> bool:
    """Save automatically computed viewer rects for a highlight, bound to a specific PDF `fp`."""
    if not fp or not DOC_ID_RE.match(str(doc_id or "")):
        return False
    geometry = clean_rects(rects)
    if not geometry:
        return False
    with _legacy_write_connection(doc_file(doc_id)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            doc = pdf_db.get_doc_ro(conn, doc_id)
            if not doc or doc.get("fp") != fp:
                conn.execute("COMMIT")
                return False
            row = conn.execute(
                "SELECT * FROM annotations WHERE doc_id = ? AND id = ?",
                (doc_id, item_id),
            ).fetchone()
            if row is None:
                conn.execute("COMMIT")
                return False
            item = pdf_db._row_to_annotation(row)
            if (not annotation_matches_edition(item, fp)
                    or (expected_version is not None and expected_version != _edit_version(item))):
                conn.execute("COMMIT")
                return False
            if item["rects"] and (not item.get("anchor_fp") or item["anchor_fp"] == fp):
                conn.execute("COMMIT")
                return False
            conn.execute(
                "UPDATE annotations SET rects_json = ?, anchor_fp = ?, updated_at = ? WHERE doc_id = ? AND id = ?",
                (json.dumps(geometry, ensure_ascii=False), fp, local_iso(), doc_id, item_id),
            )
            pdf_db._bump_items_version_tx(conn, doc_id, markdown_changed=False)
            conn.execute("COMMIT")
            if sync is not None:
                # The version must describe this write, not a later edit picked up by a second read.
                sync["rects"] = geometry
                sync["edit_version"] = _edit_version({**item, "rects": geometry, "anchor_fp": fp})
            return True
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise


# ---------------------------------------------------------------------------
# OCR cache lookup (read-only) & SQLite + JSON mirror persistence (write)
# ---------------------------------------------------------------------------


def ocr_cache_file(doc_id: str) -> Path:
    if not DOC_ID_RE.match(str(doc_id or "")):
        raise PdfError("Invalid doc_id")
    return CACHE_DIR / f"ocr_{doc_id}.json"


def read_ocr_texts(doc_id: str, fp: str) -> dict[int, str]:
    """Read only text, once per book, without loading OCR bounding boxes."""
    if not fp or not DOC_ID_RE.fullmatch(doc_id):
        return {}
    conn = _open_ro()
    if conn is not None:
        try:
            return {int(row["page"]): str(row["text"] or "") for row in conn.execute(
                "SELECT page, text FROM ocr_pages WHERE doc_id = ? AND fp = ?", (doc_id, fp)
            )}
        finally:
            conn.close()
    raw = read_json(ocr_cache_file(doc_id), None)
    if not isinstance(raw, dict) or raw.get("fp") != fp or not isinstance(raw.get("pages"), dict):
        return {}
    return {int(k): str(v.get("text") or "") for k, v in raw["pages"].items()
            if k.isdecimal() and len(k) < 10 and isinstance(v, dict)}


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


def read_ocr_cache_page_with_lang(doc_id: str, page: int, fp: str | None = None) -> dict:
    """Pure read-only lookup of cached macOS Vision OCR data including language tag for one page."""
    if not DOC_ID_RE.match(str(doc_id or "")):
        return {"blocks": [], "text": "", "lang": "", "at": "", "cached": False}
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.read_ocr_page_with_lang_ro(conn, doc_id, page, fp=fp)
        finally:
            conn.close()
    raw = read_json(ocr_cache_file(doc_id), None)
    if not isinstance(raw, dict):
        return {"blocks": [], "text": "", "lang": "", "at": "", "cached": False}
    if fp and raw.get("fp") != fp:
        return {"blocks": [], "text": "", "lang": "", "at": "", "cached": False}
    pages = raw.get("pages")
    entry = pages.get(str(int(page))) if isinstance(pages, dict) else None
    if not isinstance(entry, dict):
        return {"blocks": [], "text": "", "lang": "", "at": "", "cached": False}
    blocks = entry.get("blocks") if isinstance(entry.get("blocks"), list) else []
    return {
        "blocks": blocks,
        "text": str(entry.get("text") or ""),
        "lang": str(entry.get("lang") or raw.get("lang") or ""),
        "at": str(entry.get("at") or raw.get("updated_at") or ""),
        "cached": True,
    }


def read_index_status_ro(doc: dict) -> dict[str, int]:
    """Pure read-only lookup of local index and OCR coverage for a document edition."""
    empty = {"indexed": 0, "empty": 0, "failed": 0, "ocr_cached": 0}
    doc_id = str(doc.get("id") or "")
    fp = str(doc.get("fp") or "")
    if not DOC_ID_RE.match(doc_id) or not fp:
        return empty
    conn = _open_ro()
    if conn is None:
        return empty
    try:
        return pdf_db.read_index_status_ro(conn, doc_id, fp)
    finally:
        conn.close()


def rebuild_ocr_mirror(doc_id: str) -> Path:
    """Atomically rebuild `CACHE_DIR/ocr_<doc_id>.json` from SQLite and clear pending marker."""
    cache_path = ocr_cache_file(doc_id)
    with _legacy_write_connection(cache_path, always_lock=True) as conn:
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


def retry_ocr_mirror(doc_id: str) -> Path:
    """Retry previous cache publication on a hit without re-running or re-saving OCR."""
    cache_path = ocr_cache_file(doc_id)
    conn = _open_ro()
    if conn is None:
        return cache_path
    try:
        pending = pdf_db.ocr_mirror_pending_ro(conn, doc_id)
    finally:
        conn.close()
    if pending:
        try:
            return rebuild_ocr_mirror(doc_id)
        except Exception as exc:
            print(f"[pdf-reader] OCR mirror retry failed for {doc_id}: {exc}", file=sys.stderr)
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
    if kind == "ai_note":
        body_lines = split_lines(it.get("comment"))
        first, *rest = body_lines
        first_s = first.strip()
        block_start = bool(re.match(r"^(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|\$\$|\|)", first_s))
        if rest or block_start:
            out.append("- 🤖 **AI Note**:")
            out.append("")
            out.extend(f"  {l.rstrip()}" if l.strip() else "" for l in body_lines)
        else:
            out.append(f"- 🤖 **AI Note**: {first_s}")
        image = one_line(it.get("image"))
        if image:
            if out and out[-1] != "":
                out.append("")
            out.append(f"  ![AI capture]({image})")
        quote = one_line(it.get("quote"))
        if quote:
            if out and out[-1] != "":
                out.append("")
            out.append(f"  > {quote}")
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


def _markdown_front_matter(text: str) -> tuple[re.Match | None, re.Match | None]:
    opening = _MD_FRONT_MATTER_OPEN_RE.match(text)
    if opening is None:
        return None, None
    closing = _MD_FRONT_MATTER_END_RE.search(text, opening.end(), _MD_FRONT_MATTER_LIMIT + 1)
    if closing is not None and closing.end() >= _MD_FRONT_MATTER_LIMIT:
        closing = None
    return opening, closing


def _can_open_document_comment(line: str) -> bool:
    # An indented code line or a quoted line does not open a top-level
    # comment that could hide an unquoted My Notes marker later.
    return not line.startswith("    ") and not line.lstrip(" ").startswith(("\t", ">"))


def _html_comment_depth(line: str, depth: int) -> int:
    """Preserve marker examples in balanced comment blocks, even if nested."""
    if "<!--" not in line and "-->" not in line:
        return depth
    tokens = list(_HTML_COMMENT_TOKEN_RE.finditer(line))
    next_tick: dict[int, int] = {}
    tick_closes: dict[int, int] = {}
    for i in range(len(tokens) - 1, -1, -1):
        token = tokens[i][0]
        if token.startswith("`"):
            size = len(token)
            if size in next_tick:
                tick_closes[i] = next_tick[size]
            next_tick[size] = i

    i = 0
    while i < len(tokens):
        match = tokens[i]
        token = match[0]
        if token == "-->":
            depth = max(0, depth - 1)
        else:
            if not depth:
                start = match.start()
                backslash = start
                while backslash and line[backslash - 1] == "\\":
                    backslash -= 1
                if (start - backslash) % 2:
                    i += 1
                    continue
                if token.startswith("`") and i in tick_closes:
                    i = tick_closes[i] + 1
                    continue
            if token == "<!--":
                depth += 1
        i += 1
    return depth


def _my_notes_markers(text: str) -> tuple[re.Match, re.Match] | None:
    """Locate a unique pair of whole-line delimiters outside code and HTML comments."""
    start = end = None
    fence = ""
    comment_depth = 0
    _, header_end = _markdown_front_matter(text)
    for line in _MY_NOTES_SCAN_RE.finditer(text, header_end.end() if header_end else 0):
        if comment_depth:
            comment_depth = _html_comment_depth(line[0], comment_depth)
            continue
        match = _MY_NOTES_LINE_RE.fullmatch(text, line.start(), line.end())
        marker = match["fence"] if match else None
        if fence:
            if marker and marker.startswith(fence) and not match["info"].strip(" \t"):
                fence = ""
            continue
        if marker:
            if marker.startswith("~") or "`" not in match["info"]:
                fence = marker
                continue
        if not match or not match["role"]:
            if _can_open_document_comment(line[0]):
                comment_depth = _html_comment_depth(line[0], comment_depth)
            continue
        if match["role"] == "start":
            if start is not None or end is not None:
                return None
            start = match
        else:
            if start is None or end is not None:
                return None
            end = match
    return (start, end) if start is not None and end is not None else None


def extract_user_section(text: str) -> str | None:
    s = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    markers = _my_notes_markers(s)
    if markers is None:
        return None
    start, end = markers
    return _normalize_my_notes(s[start.end() + 1 : end.start()])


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
        f"source_fp: {yaml_str(doc.get('fp') or '')}",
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
        "> Generated by Antigravity PDF Reader. Keep your summary between the `My Notes` markers below.",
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


def rewrite_markdown_image_paths(md_text: str, dest_dir: Path) -> str:
    """Rebase generated capture images without rewriting prose, My Notes, or literal Markdown."""
    try:
        target_dir = dest_dir.resolve()
        notes_dir = NOTES_ROOT.resolve()
    except (OSError, RuntimeError):
        return md_text
    if target_dir == notes_dir:
        return md_text

    image_line = re.compile(
        r"^( {2}(?:> )?!\[(?:AI capture|Area capture|Captured region)\]\()"
        r"(\.pdfnotes/captures/[a-z]{2,4}_[A-Za-z0-9_-]{4,80}\.png)(\)[ \t]*)$"
    )
    fence_line = re.compile(r"^(?P<indent>[ \t]*(?:>[ \t]*)*)(?P<fence>`{3,}|~{3,})(?P<tail>.*)$")
    result = []
    markers = _my_notes_markers(md_text)
    if markers is None:
        return md_text
    start, end = (m.start() for m in markers)
    offset = 0
    _, header_end = _markdown_front_matter(md_text)
    fence: tuple[str, str] | None = None
    comment_depth = 0
    for raw_line in md_text.splitlines(keepends=True):
        preserve = start <= offset <= end or (header_end is not None and offset < header_end.end())
        offset += len(raw_line)
        line = raw_line.rstrip("\r\n")
        ending = raw_line[len(line):]
        if preserve:
            result.append(raw_line)
            continue
        if comment_depth:
            comment_depth = _html_comment_depth(line, comment_depth)
            result.append(raw_line)
            continue
        # Indented/quoted fences in generated list items end with that
        # container. A top-level fence instead requires a closing marker.
        if fence and line.strip() and not (
                line.startswith(fence[0]) or line.rstrip() == fence[0].rstrip()):
            fence = None
        marker = fence_line.fullmatch(line)
        if fence:
            if (marker and marker["indent"].count(">") == fence[0].count(">")
                    and marker["fence"].startswith(fence[1]) and not marker["tail"].strip()):
                fence = None
            result.append(raw_line)
            continue
        if marker and not (marker["fence"][0] == "`" and "`" in marker["tail"]):
            fence = marker["indent"], marker["fence"]
            result.append(raw_line)
            continue
        if _can_open_document_comment(line):
            comment_depth = _html_comment_depth(line, comment_depth)
        image = image_line.fullmatch(line)
        if not image:
            result.append(raw_line)
            continue
        prefix, rel, suffix = image.groups()
        abs_img = notes_dir / rel
        try:
            rel_out = Path(os.path.relpath(abs_img, target_dir)).as_posix()
            encoded = urllib.parse.quote(rel_out, safe="/-_.~")
        except ValueError:
            encoded = abs_img.as_uri()
        result.append(f"{prefix}{encoded}{suffix}{ending}")
    return "".join(result)


def markdown_path(doc: dict) -> Path:
    return NOTES_ROOT / (doc.get("md_name") or f"{sanitize_file_stem(stem_of(doc.get('name', '')))}.md")


def _md_doc_lock(doc_id: str) -> FileLock:
    return FileLock(DATA_DIR / "locks" / f"md_{doc_id}")


def _normalize_my_notes(text: str) -> str:
    t = re.sub(r"\r\n?", "\n", str(text or ""))
    return re.sub(r"^\n+|\s+$", "", t)


def my_notes_version(text: str) -> str:
    return hashlib.sha256(_normalize_my_notes(text).encode("utf-8")).hexdigest()


def md_content_hash(text: str) -> str:
    canonical = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _extract_user_start_line(text: str) -> str:
    markers = _my_notes_markers(str(text or ""))
    return markers[0]["marker"] if markers is not None else USER_START


def _render_markdown_preserving_marker(
    doc: dict,
    items: list[dict],
    user_section: str,
    existing_md: str | None = None,
    now: dt.datetime | None = None,
) -> str:
    rendered = render_markdown(doc, items, user_section, now)
    if existing_md is not None:
        orig_marker = _extract_user_start_line(existing_md)
        if orig_marker and orig_marker != USER_START:
            rendered = rendered.replace(USER_START, orig_marker, 1)
    return rendered


def _check_markdown_owner(text: str, doc: dict) -> None:
    """Validate present ownership scalars, allowing genuinely absent legacy fields."""
    opening, closing = _markdown_front_matter(text)
    if opening is None:
        return
    if closing is None:
        raise PdfError("Markdown front matter is incomplete or too large. The file was preserved.")
    lines = [line for line in text[opening.end():closing.start()].splitlines()
             if line.strip() and not line.lstrip().startswith("#")]
    if not lines:
        return
    indent = min(len(line) - len(line.lstrip(" \t")) for line in lines)
    seen: set[str] = set()
    owner_continues = False
    for line in lines:
        current_indent = len(line) - len(line.lstrip(" \t"))
        if current_indent > indent:
            if owner_continues:
                raise PdfError("Markdown ownership metadata is malformed. The file was preserved.")
            continue
        owner = _MD_OWNER_KEY_RE.fullmatch(line[indent:])
        owner_continues = owner is not None
        if owner is None:
            continue
        field = owner["key"].strip("'\"")
        value = _MD_OWNER_VALUE_RE.fullmatch((owner["value"] or "").lstrip(" \t"))
        if value is None or field in seen or "\t" in line[:indent]:
            raise PdfError("Markdown ownership metadata is malformed. The file was preserved.")
        seen.add(field)
        actual = next(group for group in value.groups() if group is not None)
        expected = str(doc["id" if field == "doc_id" else "fp"])
        if actual.lower() != expected.lower():
            raise PdfError("Markdown belongs to another PDF or edition. The file was preserved.")


def _owned_markdown_path(doc: dict) -> Path | None:
    """Check the workspace edition before advertising any path to a notes file."""
    if doc.get("_unregistered"):
        return None
    md = markdown_path(doc)
    try:
        conn = _open_ro()
        try:
            if conn is not None:
                conn.execute("BEGIN")
            _scope_notes_workspace(conn, doc)
        finally:
            if conn is not None:
                conn.close()
        if md.is_file():
            with md.open("r", encoding="utf-8") as source:
                _check_markdown_owner(source.read(_MD_FRONT_MATTER_LIMIT + 1), doc)
        elif md.exists():
            return None
    except (OSError, PdfError, UnicodeError):
        return None
    return md


def visible_notes_markdown(doc: dict) -> Path | None:
    md = _owned_markdown_path(doc)
    return md if md is not None and md.is_file() else None


def markdown_status(doc: dict) -> dict:
    """Report the original and any working copy separately to MCP clients."""
    md = _owned_markdown_path(doc)
    draft = DRAFTS_DIR / f"{doc['id']}.md"
    pending = draft.is_file()
    return {"notes_markdown": str(md) if md else None, "markdown_pending": pending,
            "working_draft": str(draft) if pending and md else None}


def _draft_proposal(doc: dict, items: list[dict], row: dict, existing: str | None) -> str:
    # The file can lag after a crash, even if the My Notes block itself didn't change.
    return _render_markdown_preserving_marker(
        doc, items, row["draft_text"] or "", existing_md=existing, now=parse_iso(row["updated_at"])
    )


def _save_merge_draft(
    conn, doc: dict, version: int, text: str, base: str, rendered: str, *, now_iso: str | None = None
) -> dict:
    """Called under the document lock, after checking the caller's version."""
    did = doc["id"]
    path = DRAFTS_DIR / f"{did}.md"
    ok, row = pdf_db.notes_draft_save_rw(conn, did, version, text, base, str(path), now=now_iso)
    if not ok:
        raise PdfError("The working draft changed. Reload before retrying.")
    _write_working_draft_file(did, rendered)
    return row


def _record_mirror_status(doc_id: str, pending: bool) -> dict:
    """Called under the same per-book lock as Markdown publication."""
    status = {"markdown_revision": _mirror_file_status(doc_id).get("markdown_revision", 0) + 1,
              "markdown_pending": pending}
    write_json_atomic(DATA_DIR / "mirror" / f"{doc_id}.json", status)
    return status


def _finish_markdown(conn: sqlite3.Connection, doc_id: str, version: str | None, *, draft: bool) -> dict:
    """Record the file outcome before acknowledging the rendered version."""
    status = _record_mirror_status(doc_id, draft)
    pdf_db.acknowledge_markdown_rw(conn, doc_id, version)
    # If another edit landed during publication, persist a new revision so
    # readers that already saw the first status also see the correction.
    if not draft and pdf_db.pending_markdown_ro(conn, doc_id) is not None:
        return _record_mirror_status(doc_id, True)
    return status


def write_markdown(
    doc_id: str, now: dt.datetime | None = None, *, rebuild: bool = False,
    sync: dict | None = None, expected_fp: str | None = None,
) -> Path | None:
    """Create a new export or prepare a draft for manual merge into an existing file."""
    doc = get_doc(doc_id)
    if not doc:
        return None
    if expected_fp is not None and doc["fp"] != expected_fp:
        raise PdfError("PDF changed. Reopen before exporting its notes.")
    with _md_doc_lock(doc_id), contextlib.closing(_open_rw()) as conn:
        version = pdf_db.pending_markdown_ro(conn, doc_id)
        try:
            result = _publish_markdown(conn, doc, now, rebuild or version is not None)
        except Exception:
            status = _record_mirror_status(doc_id, True)
            if sync is not None:
                sync.update(status)
            raise
        status = _finish_markdown(conn, doc_id, version, draft=bool(result and result.parent == DRAFTS_DIR))
        if sync is not None:
            sync.update(status)
        return result


def create_markdown(md: Path, rendered: str) -> bool:
    """Link a complete file into a vacant name. Never open the destination for writing."""
    md.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=md.parent, prefix=".pdf-reader-") as staging:
        tmp = Path(staging) / "notes.md"
        tmp.write_text(rendered, "utf-8")
        try:
            os.link(tmp, md)
        except FileExistsError:
            return False
        except OSError as exc:
            # On filesystems without hard links, offer a draft instead of exposing
            # a partially written original to an editor.
            if exc.errno in (errno.EXDEV, errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP):
                return False
            raise
    return True


def _markdown_sig(st, digest: str) -> str:
    return f"{st.st_size}:{st.st_mtime_ns // 1_000_000}:{digest}"


# Only cache hot polling paths. A forced recheck also covers coarse filesystem clocks.
_sig_cache = {}


def _poll_file_sig(path: Path) -> str:
    try:
        if not path.is_file():
            return "0:0"
        with path.open("rb") as f:
            st = os.fstat(f.fileno())
            identity = (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
            cached = _sig_cache.get(path)
            now = time.monotonic()
            if cached and cached[0] == identity and now - cached[1] < 10 and os.name != "nt":
                return cached[2]
            digest = hashlib.sha256()
            for block in iter(lambda: f.read(65536), b""):
                digest.update(block)
            sig = _markdown_sig(st, digest.hexdigest())
            if len(_sig_cache) >= 32:
                _sig_cache.clear()
            _sig_cache[path] = identity, now, sig
            return sig
    except FileNotFoundError:
        return "0:0"


def _read_original(md: Path, doc: dict | None = None) -> tuple[str | None, str]:
    """Read content and signature from the same handle, even across editor renames."""
    if md.exists() and not md.is_file():
        raise PdfError("Expected a regular Markdown file.")
    try:
        with md.open("rb") as source:
            st = os.fstat(source.fileno())
            raw = source.read()
            text = raw.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
            if doc is not None:
                _check_markdown_owner(text, doc)
            return text, _markdown_sig(st, hashlib.sha256(raw).hexdigest())
    except FileNotFoundError:
        return None, "0:0"


def _recover_staged_draft(row: dict, existing: str | None) -> dict:
    """A first save may stop after SQLite staging, before publication or cleanup."""
    if row["draft_path"] or row["draft_text"] is None:
        return row
    user = extract_user_section(existing) if existing is not None else None
    if user is not None and my_notes_version(user) == my_notes_version(row["draft_text"]):
        return {**row, "draft_text": None}
    return {**row, "draft_path": str(DRAFTS_DIR / f"{row['doc_id']}.md")}


def _publish_markdown(conn: sqlite3.Connection, doc: dict, now: dt.datetime | None, rebuild: bool) -> Path | None:
    doc_id = doc["id"]
    items = _scope_notes_workspace(conn, doc, pdf_db.load_items_ro(conn, doc_id))
    md = markdown_path(doc)
    draft = DRAFTS_DIR / f"{doc_id}.md"
    existing, _ = _read_original(md, doc)
    row = _recover_staged_draft(pdf_db.get_notes_draft_ro(conn, doc_id), existing)
    if existing is None and not row["draft_path"]:
        if not items:
            return None
        if create_markdown(md, render_markdown(doc, items, "", now)):
            return md
        # Another writer may have created the file after our read.
        existing, _ = _read_original(md, doc)
    elif not rebuild and row["draft_path"]:
        proposal = _draft_proposal(doc, items, row, existing)
        if not draft.is_file() or draft.read_bytes() != proposal.encode("utf-8"):
            _write_working_draft_file(doc_id, proposal)
        return draft
    elif not rebuild and not _mirror_file_status(doc_id).get("markdown_pending"):
        return md

    # A previous publication can fail after the annotation commit but
    # before a draft row exists. Rebuild from SQLite on the next export.
    user = extract_user_section(existing or "") or ""
    text = row["draft_text"] if row["draft_text"] is not None else user
    base = row["base_my_notes_version"] if row["draft_path"] else my_notes_version(user)
    draft_dt = now or local_now()
    rendered = _render_markdown_preserving_marker(doc, items, text, existing_md=existing, now=draft_dt)
    _save_merge_draft(conn, doc, row["draft_version"], text, base, rendered, now_iso=local_iso(draft_dt))
    return draft


def _notes_snapshot(doc: dict, *, include_knowledge: bool = False, scope_book_notes: bool = True
                    ) -> tuple[list[dict], dict, bool, tuple]:
    """Read annotations, the book draft and optional graph at one SQLite revision."""
    draft = {
        "doc_id": doc["id"],
        "draft_version": 0,
        "draft_text": None,
        "base_my_notes_version": "",
        "draft_path": "",
        "updated_at": "",
    }
    unpublished = False
    graph = ([], [])
    conn = _open_ro()
    if conn is not None:
        try:
            # The displayed annotations and the version used to clear the
            # proposal must come from the same SQLite read snapshot.
            conn.execute("BEGIN")
            if not conn.execute("SELECT 1 FROM documents WHERE id=? AND fp=?",
                                (doc["id"], doc["fp"])).fetchone():
                raise PdfError("Document changed. Reopen the PDF.")
            items = pdf_db.load_items_ro(conn, doc["id"])
            if scope_book_notes:
                items = _scope_notes_workspace(conn, doc, items)
                draft = pdf_db.get_notes_draft_ro(conn, doc["id"])
            unpublished = pdf_db.pending_markdown_ro(conn, doc["id"]) is not None
            if include_knowledge and pdf_db.has_knowledge_schema_ro(conn):
                import pdf_knowledge
                graph = pdf_knowledge.read_graph(conn, doc["id"], doc["fp"])
        finally:
            conn.close()
    else:
        items = load_items(doc["id"])
        if scope_book_notes:
            items = _scope_notes_workspace(None, doc, items)
    return items, draft, unpublished, graph


def read_knowledge_ro(doc: dict) -> tuple[list[dict], list[dict]]:
    """Pure read-only snapshot of a document edition's saved knowledge map."""
    conn = _open_ro()
    if conn is None:
        return [], []
    try:
        conn.execute("BEGIN")
        if not pdf_db.has_knowledge_schema_ro(conn):
            return [], []
        fp = str(doc.get("fp") or "")
        if len(fp) != 64:
            return [], []
        import pdf_knowledge
        return pdf_knowledge.read_graph(conn, str(doc["id"]), fp)
    finally:
        conn.close()


def pdf_export_snapshot(doc: dict, include_book_notes: bool, include_knowledge: bool) -> tuple[list, str, str, tuple]:
    """Never attach the generated Markdown, which includes paths and unfiltered items."""
    lock = _md_doc_lock(doc["id"]) if include_book_notes else contextlib.nullcontext()
    with lock:
        items, draft, _, graph = _notes_snapshot(doc, include_knowledge=include_knowledge,
                                                  scope_book_notes=include_book_notes)
        if not include_book_notes:
            return items, "", "off", graph
        existing, _ = _read_original(markdown_path(doc), doc)
        if draft["draft_text"] is not None:
            return items, draft["draft_text"], "draft", graph
    if existing is None:
        return items, "", "empty", graph
    text = extract_user_section(existing)
    if text is None:
        raise PdfError("Missing My Notes markers. Review the Markdown or disable book notes for this export.")
    return items, text, "markdown", graph


def notes_my_read(doc_id: str) -> dict:
    """Pure read-only lookup of `My Notes`, full Markdown preview, and any pending working draft."""
    doc = _require_doc(doc_id)
    md = markdown_path(doc)
    items, draft, unpublished, _ = _notes_snapshot(doc)
    existing, md_sig = _read_original(md, doc)
    ext = extract_user_section(existing) if existing is not None else ""
    markers_missing = ext is None
    my_notes = ext or ""
    mtime_ms = int(md_sig.split(":")[1])
    full_md = existing if existing is not None else render_markdown(doc, items, "")
    draft = _recover_staged_draft(draft, existing)
    draft_text = draft["draft_text"]
    draft_path = str(draft["draft_path"] or "")
    proposed = ""
    if draft_path and draft_text is not None:
        proposed = _draft_proposal(doc, items, draft, full_md)
    return {
        **_mirror_file_status(doc["id"]),
        **({"markdown_pending": True, "markdown_unpublished": True} if unpublished else {}),
        "original_exists": existing is not None,
        "proposed_md": proposed,
        "proposed_hash": md_content_hash(proposed) if proposed else "",
        "path": str(md),
        "my_notes": my_notes,
        "full_md": full_md,
        "markers_missing": markers_missing,
        "draft_text": draft_text,
        "draft_version": int(draft["draft_version"] or 0),
        "base_my_notes_version": str(draft["base_my_notes_version"] or ""),
        "draft_path": draft_path,
        "my_notes_version": my_notes_version(my_notes),
        "merged_md_hash": md_content_hash(full_md),
        "mtime_ms": mtime_ms,
        "md_sig": md_sig,
    }


def _write_working_draft_file(doc_id: str, text: str) -> Path:
    DRAFTS_DIR.mkdir(parents=True, exist_ok=True)
    draft_file = DRAFTS_DIR / f"{doc_id}.md"
    if not draft_file.exists():
        try:
            fd = os.open(str(draft_file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                os.write(fd, text.encode("utf-8"))
            finally:
                os.close(fd)
            return draft_file
        except FileExistsError:
            pass
    write_text_atomic(draft_file, text)
    return draft_file


def _remove_working_draft_file(doc_id: str, draft_path: str = "") -> None:
    """Best-effort removal of a cleared working draft file strictly inside `DRAFTS_DIR`."""
    candidates: list[Path] = [DRAFTS_DIR / f"{doc_id}.md"]
    if str(draft_path or "").strip():
        candidates.append(Path(str(draft_path)))
    try:
        drafts_root = DRAFTS_DIR.resolve()
    except OSError:
        return
    seen: set[Path] = set()
    for cand in candidates:
        try:
            resolved = cand.resolve()
        except OSError:
            continue
        if resolved in seen or drafts_root not in resolved.parents:
            continue
        seen.add(resolved)
        try:
            resolved.unlink(missing_ok=True)
        except OSError:
            pass


def notes_my_write(
    doc_id: str,
    my_notes: str,
    base_my_notes_version: str,
    expected_draft_version: int,
) -> dict:
    """Create a new file once. All subsequent writes update only the working draft."""
    doc = _require_doc(doc_id)
    did = doc["id"]
    new_notes = _normalize_my_notes(my_notes)
    if extract_user_section(f"{USER_START}\n{new_notes}\n{USER_END}\n") != new_notes:
        raise PdfError("Close open Markdown code fences or HTML comments and put My Notes marker examples in a code block. "
                       "Your saved notes were not changed.")
    base_ver = str(base_my_notes_version or "")
    exp_draft = int(expected_draft_version or 0)
    with _md_doc_lock(did):
        md = markdown_path(doc)
        conn = _open_rw()
        try:
            items = _scope_notes_workspace(conn, doc, pdf_db.load_items_ro(conn, did))
            existing, sig = _read_original(md, doc)
            cur = _recover_staged_draft(pdf_db.get_notes_draft_ro(conn, did), existing)

            def stale(row: dict) -> dict:
                external = extract_user_section(existing or "") or ""
                return {
                    "ok": False, "conflict": True, "reason": "stale_draft_version",
                    "draft_version": row["draft_version"], "draft_text": row["draft_text"],
                    "draft_path": row["draft_path"], "external_my_notes": external,
                    "my_notes_version": my_notes_version(external), "md_sig": sig,
                }

            if cur["draft_version"] != exp_draft:
                return stale(cur)
            version = pdf_db.pending_markdown_ro(conn, did)
            if existing is None and not cur["draft_path"] and base_ver == my_notes_version(""):
                rendered = render_markdown(doc, items, new_notes)
                new_ver = my_notes_version(new_notes)
                ok, staged = pdf_db.notes_draft_stage_pending_rw(conn, did, exp_draft, new_notes, new_ver)
                if not ok:
                    return stale(staged)
                exp_draft = staged["draft_version"]
                if create_markdown(md, rendered):
                    ok, cleared = pdf_db.notes_draft_clear_rw(conn, did, exp_draft, new_ver, finish_staged=True)
                    if not ok:
                        return stale(cleared)
                    status = _finish_markdown(conn, did, version, draft=False)
                    sig = _poll_file_sig(md)
                    return {
                        "ok": True, "conflict": False, **status,
                        "draft_version": cleared["draft_version"], "my_notes_version": new_ver,
                        "merged_md_hash": md_content_hash(rendered), "path": str(md),
                        "mtime_ms": int(sig.split(":")[1]), "md_sig": sig,
                    }
                existing, sig = _read_original(md, doc)

            extracted = extract_user_section(existing) if existing is not None else ""
            external = extracted or ""
            current_ver = my_notes_version(external)
            draft_dt = local_now()
            proposal = _render_markdown_preserving_marker(doc, items, new_notes, existing_md=existing, now=draft_dt)
            row = _save_merge_draft(conn, doc, exp_draft, new_notes, base_ver, proposal, now_iso=local_iso(draft_dt))
            status = _finish_markdown(conn, did, version, draft=True)
            changed = base_ver != current_ver or extracted is None
            return {
                "ok": not changed, "conflict": changed, **status,
                "reason": "missing_markers" if extracted is None else "external_modified" if changed else "",
                "external_my_notes": external, "my_notes_version": current_ver, "draft_text": new_notes,
                "draft_version": row["draft_version"], "draft_path": row["draft_path"],
                "proposed_hash": md_content_hash(proposal), "md_sig": sig,
                "merged_md_hash": md_content_hash(existing or ""),
            }
        finally:
            conn.close()


def notes_my_confirm(
    doc_id: str, expected_draft_version: int, expected_merged_md_hash: str, merged_text: str | None = None
) -> dict:
    """Confirm merged Markdown on disk matches preview hash and conditionally clear matching draft."""
    doc = _require_doc(doc_id)
    did = doc["id"]
    exp_draft = int(expected_draft_version or 0)
    exp_hash = str(expected_merged_md_hash or "").strip()
    if merged_text is not None:
        exp_hash = md_content_hash(merged_text)
    with _md_doc_lock(did):
        md = markdown_path(doc)
        conn = _open_rw()
        try:
            _scope_notes_workspace(conn, doc, pdf_db.load_items_ro(conn, did))
            disk_text, _ = _read_original(md, doc)
            cur_draft = _recover_staged_draft(pdf_db.get_notes_draft_ro(conn, did), disk_text)
            if disk_text is None or md_content_hash(disk_text) != exp_hash or extract_user_section(disk_text) is None:
                return {
                    "ok": False,
                    "conflict": True,
                    "reason": "md_hash_mismatch",
                    "draft_version": int(cur_draft["draft_version"]),
                }
            if exp_draft != int(cur_draft["draft_version"]):
                return {"ok": False, "conflict": True, "reason": "stale_draft_version",
                        "draft_version": int(cur_draft["draft_version"])}
            version = pdf_db.pending_markdown_ro(conn, did)
            if cur_draft["draft_path"] and (merged_text is None or version is not None):
                # Hash-only clients cannot confirm the original disk hash in place of the draft.
                # An interrupted publication can also leave new items at the old draft version.
                if exp_hash != notes_my_read(did)["proposed_hash"]:
                    return {"ok": False, "conflict": True, "reason": "md_hash_mismatch",
                            "draft_version": exp_draft}
            new_base_ver = my_notes_version(extract_user_section(disk_text) or "")
            ok, updated = pdf_db.notes_draft_clear_rw(conn, did, exp_draft, new_base_ver)
            if not ok:
                return {
                    "ok": False,
                    "conflict": True,
                    "reason": "stale_draft_version",
                    "draft_version": int(updated["draft_version"]),
                }
            # An external writer need not honor our lock. Verify *after* the SQLite
            # commit, while we still have the proposal and the per-book lock.
            try:
                latest, _ = _read_original(md, doc)
            except (OSError, UnicodeError, PdfError):
                latest = None
            if latest is None or md_content_hash(latest) != exp_hash:
                if cur_draft["draft_path"]:
                    restored, updated = pdf_db.notes_draft_save_rw(
                        conn, did, updated["draft_version"], cur_draft["draft_text"],
                        cur_draft["base_my_notes_version"], cur_draft["draft_path"],
                    )
                    if not restored:
                        raise PdfError("Draft changed during confirmation. Reload before retrying.")
                _record_mirror_status(did, True)
                return {"ok": False, "conflict": True, "reason": "md_hash_mismatch",
                        "draft_version": updated["draft_version"], "markdown_pending": True}
            _remove_working_draft_file(did, str(cur_draft.get("draft_path") or ""))
            status = _finish_markdown(conn, did, version if cur_draft["draft_path"] else None, draft=False)
            return {
                "ok": True, **status,
                "conflict": False,
                "draft_version": int(updated["draft_version"]),
            }
        finally:
            conn.close()


# ---------------------------------------------------------------------------
# Capture Tray & AI Task Orchestration (M1 PR #2)
# ---------------------------------------------------------------------------


def tray_sig(doc_id: str) -> str:
    if not DOC_ID_RE.match(str(doc_id or "")):
        return "0:0"
    conn = _open_ro()
    if conn is not None:
        try:
            return pdf_db.tray_sig_ro(conn, doc_id)
        finally:
            conn.close()
    return "0:0"


def tray_list(doc_id: str, selected_only: bool = False, expected_fp: str | None = None) -> dict:
    if not DOC_ID_RE.match(str(doc_id or "")):
        return {"items": [], "sig": "0:0"}
    conn = _open_ro()
    if conn is not None:
        try:
            conn.execute("BEGIN")
            pdf_db.require_tray_edition(conn, doc_id, expected_fp)
            items = pdf_db.list_tray_ro(conn, doc_id, selected_only=selected_only)
            sig = pdf_db.tray_sig_ro(conn, doc_id)
            return {"items": items, "sig": sig}
        finally:
            conn.close()
    return {"items": [], "sig": "0:0"}


def _resolve_doc_page_count(doc: dict) -> int:
    total = int(doc.get("pages") or 0)
    if total > 0:
        return total
    path = str(doc.get("path") or "").strip()
    if not path or not os.path.isfile(path):
        return 0
    # Fall back to the lightweight page-tree counter for unsupported PDFs.
    with contextlib.suppress(Exception):
        if str(MODULE_DIR) not in sys.path:
            sys.path.insert(0, str(MODULE_DIR))
        import pdf_layout  # lazy import to keep top-level imports stdlib-only

        if pdf_layout.get_pymupdf():
            with pdf_layout.open_fitz(path) as d:
                return int(d.page_count)
    try:
        raw = Path(path).read_bytes()
        counts = [int(m.group(1)) for m in re.finditer(rb"/Type\s*/Pages\b[^>]*?/Count\s+(\d+)", raw)]
        if counts:
            return max(counts)
        pages = len(re.findall(rb"/Type\s*/Page(?![a-zA-Z])", raw))
        if pages > 0:
            return pages
    except OSError:
        pass
    return 0


def _validate_doc_page(doc: dict, page: int) -> int:
    try:
        pg = int(page)
    except (TypeError, ValueError) as exc:
        raise PdfError("Invalid page number") from exc
    if pg < 1:
        raise PdfError("Page number must be >= 1")
    total = _resolve_doc_page_count(doc)
    if total > 0 and pg > total:
        raise PdfError(f"Page number out of range: this PDF has {total} pages")
    return pg


def tray_add(
    doc_id: str,
    page: int,
    kind: str = "area",
    quote: str = "",
    bbox: Any = None,
    image_base64: str | bytes | None = None,
    expected_fp: str | None = None,
) -> dict:
    doc = _require_doc(doc_id)
    did = doc["id"]
    if expected_fp is not None and (doc["fp"] != expected_fp or not _verified_book(doc)):
        raise PdfError("PDF changed. Reopen before adding a selection.")
    clean_kind = str(kind or "area").strip().lower()
    if clean_kind not in TRAY_KINDS:
        raise PdfError("Tray kind must be 'area' or 'selection'")
    pg = _validate_doc_page(doc, page)
    clean_bbox = None
    if bbox is not None:
        cleaned = clean_rects([bbox])
        if not cleaned:
            raise PdfError("Invalid bbox")
        clean_bbox = cleaned[0]
    item_id = new_item_id("tray")
    with FileLock(CAPTURES_DIR / ".captures"):
        image_rel = save_capture_png(item_id, image_base64) if image_base64 else ""
        try:
            conn = _open_rw()
            try:
                created, items, sig = pdf_db.tray_add_rw(
                    conn,
                    did,
                    {
                        "id": item_id,
                        "source_fp": doc["fp"] if expected_fp is None else expected_fp,
                        "page": pg,
                        "kind": clean_kind,
                        "quote": one_line(quote)[:4000],
                        "bbox": clean_bbox,
                        "image_rel": image_rel,
                        "selected": True,
                        "created_at": local_iso(),
                    },
                )
                return {"item": created, "items": items, "sig": sig}
            finally:
                conn.close()
        except BaseException:
            if image_rel:
                try:
                    (NOTES_ROOT / image_rel).unlink(missing_ok=True)
                except OSError:
                    pass
            raise


def tray_update(doc_id: str, item_id: str, selected: bool | None = None, sort_order: int | None = None,
                expected_sig: str | None = None, expected_fp: str | None = None) -> dict:
    doc = _require_doc(doc_id)
    conn = _open_rw()
    try:
        item, items, sig = pdf_db.tray_update_rw(
            conn, doc["id"], str(item_id or ""), selected=selected, sort_order=sort_order,
            expected_sig=expected_sig, expected_fp=doc["fp"] if expected_fp is None else expected_fp,
        )
        return {"item": item, "items": items, "sig": sig}
    finally:
        conn.close()


def tray_remove(doc_id: str, item_id: str, expected_sig: str, expected_fp: str | None = None) -> dict:
    doc = _require_doc(doc_id)
    conn = _open_rw()
    try:
        removed, items, sig = pdf_db.tray_remove_rw(
            conn, doc["id"], str(item_id or ""), expected_sig=expected_sig,
            expected_fp=doc["fp"] if expected_fp is None else expected_fp,
        )
        return {"ok": True, "removed": removed, "items": items, "sig": sig}
    finally:
        conn.close()


def tray_clear(doc_id: str, only_selected: bool = False, expected_sig: str | None = None,
               expected_fp: str | None = None) -> dict:
    doc = _require_doc(doc_id)
    conn = _open_rw()
    try:
        removed, items, sig = pdf_db.tray_clear_rw(
            conn, doc["id"], only_selected=bool(only_selected), expected_sig=expected_sig,
            expected_fp=doc["fp"] if expected_fp is None else expected_fp,
        )
        return {"removed": removed, "items": items, "sig": sig}
    finally:
        conn.close()


def _freeze_tray_snapshot(
    conn: sqlite3.Connection,
    doc: dict,
    tray_ids: list[str] | None,
    prompt: str,
    anchor_page: int,
    anchor_bbox: list[float] | None,
    anchor_quote: str,
    *,
    require_selected: bool = False,
) -> dict:
    if tray_ids is None:
        selected_items = pdf_db.list_tray_ro(conn, doc["id"], selected_only=True)
    else:
        selected_items = pdf_db.get_tray_items_by_ids_ro(conn, doc["id"], list(tray_ids))
    if require_selected and (not selected_items or any(not item["selected"] for item in selected_items)):
        raise PdfError("Select and review the tray materials before sharing.")
    image_items = [it for it in selected_items if str(it.get("image_rel") or "").strip()]
    if len(image_items) > MAX_TRAY_IMAGES:
        raise PdfError(
            f"At most {MAX_TRAY_IMAGES} capture images can be submitted at once (got {len(image_items)}). "
            "Please deselect some tray items and retry."
        )
    frozen_items = []
    for it in selected_items:
        it_page = _validate_doc_page(doc, int(it["page"]))
        entry: dict[str, Any] = {
            "id": it["id"],
            "page": it_page,
            "book_page": format_book_page(it_page, doc),
            "kind": it["kind"],
            "quote": it["quote"],
            "bbox": it["bbox"],
            "image_rel": it["image_rel"],
        }
        rel = str(it.get("image_rel") or "").strip()
        if require_selected and entry["kind"] == "area" and not rel:
            raise PdfError("A submitted capture is unavailable or invalid. Select the material again.")
        if rel:
            data = read_tray_capture_png(rel)
            if not data:
                raise PdfError("A submitted capture is unavailable or invalid. Select the material again.")
            entry["image_sha256"] = hashlib.sha256(data).hexdigest()
        frozen_items.append(entry)
    eff_page = int(anchor_page or 0)
    if eff_page < 0:
        raise PdfError("Page number must be >= 1")
    if eff_page > 0:
        eff_page = _validate_doc_page(doc, eff_page)
    elif frozen_items:
        eff_page = int(frozen_items[0]["page"])
    eff_bbox = anchor_bbox
    if eff_bbox is None and frozen_items and frozen_items[0].get("bbox"):
        eff_bbox = frozen_items[0]["bbox"]
    eff_quote = one_line(anchor_quote)
    if not eff_quote and frozen_items and frozen_items[0].get("quote"):
        eff_quote = one_line(frozen_items[0]["quote"])
    return {
        "doc_id": doc["id"],
        "doc_name": doc.get("name") or "",
        "source_fp": doc.get("fp") or "",
        "prompt": str(prompt or ""),
        "anchor": {"page": eff_page, "bbox": eff_bbox, "quote": eff_quote},
        "tray_items": frozen_items,
    }


def _is_capture_png(image: bytes) -> bool:
    """Verify the PNG chunk framing and checksums without decompressing the image."""
    view = memoryview(image)
    if (len(view) < 57 or view[:16] != PNG_SIG + bytes((0, 0, 0, 13)) + b"IHDR"
            or not int.from_bytes(view[16:20], "big") or not int.from_bytes(view[20:24], "big")):
        return False
    offset, has_data = 8, False
    while offset + 12 <= len(view):
        size = int.from_bytes(view[offset:offset + 4], "big")
        chunk_end = offset + 8 + size
        if chunk_end + 4 > len(view):
            return False
        if zlib.crc32(view[offset + 4:chunk_end]) != int.from_bytes(view[chunk_end:chunk_end + 4], "big"):
            return False
        kind = view[offset + 4:offset + 8]
        if kind == b"IEND":
            return has_data and size == 0 and chunk_end + 4 == len(view)
        has_data = has_data or kind == b"IDAT"
        offset = chunk_end + 4
    return False


def read_tray_capture_png(image_rel: str) -> bytes | None:
    # Read a bounded, valid PNG from the retained capture directory.
    if not image_rel:
        return None
    try:
        captures_root = CAPTURES_DIR.resolve(strict=True)
        path = (NOTES_ROOT / image_rel).resolve(strict=True)
        if captures_root not in path.parents:
            return None
        flags = (os.O_RDONLY | getattr(os, "O_BINARY", 0)
                 | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(os.open(path, flags), "rb") as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or not 0 < st.st_size <= MAX_CAPTURE_BYTES:
                return None
            data = f.read(MAX_CAPTURE_BYTES + 1)
        return data if len(data) <= MAX_CAPTURE_BYTES and _is_capture_png(data) else None
    except (OSError, RuntimeError, ValueError):
        return None


def _single_annotation_input(selection: Any, doc: dict) -> tuple[dict, bytes | None]:
    """Validate only the confirmed material; never consult the capture tray or live selection."""
    if not isinstance(selection, dict):
        raise PdfError("Single selection must be an object.")
    kind = selection.get("kind")
    if kind not in ("selection", "area"):
        raise PdfError("Single selection kind must be 'selection' or 'area'.")
    fields = {"kind", "page", "bbox", "quote" if kind == "selection" else "image_data_url"}
    if selection.keys() - fields:
        raise PdfError("Unexpected single selection field; no image paths are accepted.")
    page = selection.get("page")
    if type(page) is not int or not 1 <= page <= _resolve_doc_page_count(doc):
        raise PdfError("Selection page is out of range.")
    bbox = selection.get("bbox")
    if kind == "area" or bbox is not None:
        if (not isinstance(bbox, list) or len(bbox) != 4
                or any(type(v) not in (int, float) or not 0 <= v <= 1 for v in bbox)):
            raise PdfError("Invalid selection rectangle.")
        x, y, w, h = bbox
        # Permit numerical rounding at the edges of a normalized PDF rectangle.
        if w <= 0 or h <= 0 or x + w > 1 + 1e-9 or y + h > 1 + 1e-9:
            raise PdfError("Selection rectangle is outside the page.")
        bbox = [float(x), float(y), min(float(w), 1 - x), min(float(h), 1 - y)]
        if min(bbox[2:]) <= 0:
            raise PdfError("Invalid selection rectangle.")

    quote, image = "", None
    if kind == "selection":
        raw_quote = selection.get("quote")
        if not isinstance(raw_quote, str) or len(raw_quote) > 4000 or not raw_quote.strip():
            raise PdfError("Provide a nonempty selection of at most 4000 characters.")
        quote = raw_quote.strip()
    else:
        url = selection.get("image_data_url")
        if not isinstance(url, str) or not url.startswith(PNG_DATA_URL_PREFIX):
            raise PdfError("An area selection requires a PNG data URL.")
        if len(url) > len(PNG_DATA_URL_PREFIX) + MAX_CAPTURE_BASE64_CHARS:
            raise PdfError("Capture image exceeds 12 MiB.")
        try:
            image = base64.b64decode(url[len(PNG_DATA_URL_PREFIX):], validate=True)
        except (binascii.Error, ValueError) as exc:
            raise PdfError("Capture image is not valid base64.") from exc
        if len(image) > MAX_CAPTURE_BYTES:
            raise PdfError("Capture image exceeds 12 MiB.")
        if not _is_capture_png(image):
            raise PdfError("Capture is not a valid PNG image.")
        width = int.from_bytes(image[16:20], "big")
        height = int.from_bytes(image[20:24], "big")
        if max(width, height) > MAX_SINGLE_CAPTURE_SIDE:
            raise PdfError(f"Capture exceeds {MAX_SINGLE_CAPTURE_SIDE} pixels on its longest side.")
    return {"kind": kind, "page": page, "quote": quote, "bbox": bbox}, image


@contextlib.contextmanager
def _stage_single_capture(conn: sqlite3.Connection, task_id: str, capture_id: str, image: bytes):
    """Only the reader RPC can stage a single capture; call under the captures lock."""
    path = CAPTURES_DIR / f"{capture_id}.png"
    owned = False
    try:
        # The generated name cannot replace another file. No reader can use it
        # until the owning task is committed after the complete write.
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        owned = True
        with os.fdopen(fd, "wb") as f:
            f.write(image)
        yield f".pdfnotes/captures/{capture_id}.png"
    except BaseException:
        if owned:
            # Do not delete a capture owned by a task whose commit already landed.
            with contextlib.suppress(sqlite3.Error, OSError):
                if not pdf_db.get_ai_task_ro(conn, task_id):
                    path.unlink(missing_ok=True)
        raise


def _verify_single_capture(entry: dict) -> None:
    """Check the retained snapshot before retrying or linking it to an annotation."""
    if not entry["image_rel"]:
        return
    rel = entry["image_rel"]
    if not re.fullmatch(r"\.pdfnotes/captures/tr_[a-f0-9]{32}\.png", rel):
        raise PdfError("The submitted capture is unavailable. Select the material again.")
    try:
        flags = (os.O_RDONLY | getattr(os, "O_BINARY", 0)
                 | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(os.open(NOTES_ROOT / rel, flags), "rb") as f:
            st = os.fstat(f.fileno())
            image = f.read(MAX_CAPTURE_BYTES + 1) if stat.S_ISREG(st.st_mode) and st.st_size <= MAX_CAPTURE_BYTES else b""
    except OSError:
        image = b""
    if (not image or len(image) > MAX_CAPTURE_BYTES
            or hashlib.sha256(image).hexdigest() != entry.get("image_sha256")):
        raise PdfError("The submitted capture is unavailable. Select the material again.")


def handoff_storage_id(token: str) -> str:
    """Only store the digest. A task listing must never reveal a usable bearer token."""
    if not re.fullmatch(r"ho_[0-9a-f]{64}", token):
        raise PdfError("Invalid or legacy chat handoff. Create a new selection in the reader.")
    return "snapshot_" + hashlib.sha256(token.encode("ascii")).hexdigest()


def _request_digest(*fields) -> str:
    return hashlib.sha256(json.dumps(fields, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def tray_handoff(
    doc_id: str,
    prompt: str = "",
    tray_ids: list[str] | None = None,
    ttl_seconds: int = CHAT_HANDOFF_TTL_SECONDS,
    request_token: str | None = None,
    expected_fp: str | None = None,
    expected_sig: str | None = None,
) -> dict:
    """Create an immutable `chat_handoff` snapshot task (24h TTL) for `pdf_current(handoff_id=...)`."""
    doc = _require_doc(doc_id)
    handoff_id = request_token or new_item_id("handoff")
    storage_id = handoff_storage_id(handoff_id)
    if expected_fp is not None and (expected_fp != doc["fp"] or not _verified_book(doc)):
        raise PdfError("PDF changed. Reopen before sharing.")
    expected_fp = doc["fp"]
    request_digest = _request_digest(doc_id, expected_fp, prompt, tray_ids, ttl_seconds, expected_sig)
    with FileLock(CAPTURES_DIR / ".captures"):
        conn = _open_rw()
        try:
            prior = pdf_db.get_ai_task_ro(conn, storage_id)
            if prior:
                if (prior["snapshot"].get("request_digest") != request_digest
                        or (prior["expires_at"] or 0) <= time.time()):
                    raise PdfError("Handoff changed or expired. Review the selection again.")
                return {"handoff_id": handoff_id, "task": prior, "expires_at": prior["expires_at"]}
            # Take the edition, version and selected rows from a single read transaction.
            # The final insertion separately revalidates them under a write lock, so
            # a tab can keep using the tray while captures are read.
            conn.execute("BEGIN")
            pdf_db.require_tray_edition(conn, doc_id, expected_fp)
            reviewed_sig = pdf_db.tray_sig_ro(conn, doc_id)
            if expected_sig is not None and expected_sig != reviewed_sig:
                raise PdfError("The tray changed. Review the current selection before sharing.")
            snap = _freeze_tray_snapshot(conn, doc, tray_ids, str(prompt or ""), 0, None, "",
                                         require_selected=True)
            conn.execute("COMMIT")
            snap["request_digest"] = request_digest
            anchor = snap["anchor"]
            task = pdf_db.ai_task_create_rw(
                conn,
                {
                    "id": storage_id,
                    "doc_id": doc["id"],
                    "owner_id": None,
                    "execution_mode": "mcp",
                    "target_mode": "chat_handoff",
                    "status": "queued",
                    "prompt": str(prompt or ""),
                    "source_fp": expected_fp,
                    "snapshot": snap,
                    "anchor_page": int(anchor["page"] or 0),
                    "anchor_bbox": anchor["bbox"],
                    "anchor_quote": str(anchor["quote"] or ""),
                    "created_at": local_iso(),
                },
                expires_in_seconds=min(CHAT_HANDOFF_TTL_SECONDS, max(1, int(ttl_seconds))),
                expected_source_fp=expected_fp, expected_tray_sig=reviewed_sig,
            )
            return {"handoff_id": handoff_id, "task": task, "expires_at": task["expires_at"]}
        finally:
            conn.close()


def annotation_consent_active(state: dict, doc_id: str, fp: str) -> bool:
    """An offline or closed reader cannot renew its 30-second automatic writeback lease."""
    return (isinstance(state, dict) and state.get("question_flows") != 2
            and bool(fp) and state.get("doc_id") == doc_id
            and state.get("annotation_enabled") is True and state.get("annotation_fp") == fp
            and bool(state.get("annotation_session")) and bool(state.get("annotation_revision"))
            and type(state.get("annotation_until")) is int and state["annotation_until"] > time.time() * 1000)


def check_annotation_binding(binding: dict | None, doc_id: str, fp: str, *, state: dict | None = None) -> None:
    if binding is None:  # Manual MCP annotations and direct tasks use their own explicit authorization.
        return
    if state is None:
        state = read_reader_state()
    if (not isinstance(binding, dict) or not annotation_consent_active(state, doc_id, fp)
            or binding.get("session") != state["annotation_session"]
            or binding.get("conversation") != (state.get("conversation_id") or "")
            or ("revision" in binding and binding["revision"] != state["annotation_revision"])):
        raise PdfError("Automatic annotation permission expired or changed. Ask again in the reader.")


def _reader_view_key(doc_id: str, fp: str, view_id: str) -> str:
    return "revoked-reader-view:" + _request_digest(doc_id, fp, view_id)


def _reader_view_revoked(conn: sqlite3.Connection, doc_id: str, fp: str, view_id: str) -> bool:
    return conn.execute("""SELECT 1 FROM schema_meta WHERE key=?
        AND CAST(value AS INTEGER) > CAST(strftime('%s','now') AS INTEGER)""",
                        (_reader_view_key(doc_id, fp, view_id),)).fetchone() is not None


def ai_revoke_view(doc_id: str, fp: str, view_id: str) -> dict:
    """Revoke launches and writeback for one confirmed document activation, not an entire book."""
    if not (DOC_ID_RE.fullmatch(doc_id) and re.fullmatch(r"[0-9a-f]{64}", fp) and READER_VIEW_RE.fullmatch(view_id)):
        raise PdfError("Invalid reader view.")
    # The same captures lock protects task insertion against concurrent revocation.
    # SQLite's write transaction serializes this with provider claims and writeback.
    with FileLock(CAPTURES_DIR / ".captures"), contextlib.closing(_open_rw()) as conn:
        conn.execute("BEGIN IMMEDIATE")
        with conn:
            now = pdf_db._db_epoch_now_tx(conn)
            conn.execute("""DELETE FROM schema_meta WHERE key GLOB 'revoked-reader-view:*'
                AND CAST(value AS INTEGER) <= ?""", (now,))
            conn.execute("""INSERT OR REPLACE INTO schema_meta(key,value) VALUES (?,?)""",
                         (_reader_view_key(doc_id, fp, view_id), str(now + DIRECT_VIEW_REVOKE_TTL_SECONDS)))
            ids = []
            for row in conn.execute("""SELECT id,snapshot_json FROM ai_tasks
                WHERE doc_id=? AND source_fp=? AND execution_mode='direct' AND target_mode='pdf_annotation'
                    AND status NOT IN ('done','error','cancelled')""", (doc_id, fp)):
                snap = pdf_db._safe_json_loads(row["snapshot_json"], {})
                if (isinstance(snap, dict) and snap.get("input_mode") == "single_selection"
                        and snap.get("reader_view_id") == view_id):
                    ids.append(row["id"])
            conn.executemany("UPDATE ai_tasks SET status='cancelled',updated_at=? WHERE id=?",
                             [(local_iso(), tid) for tid in ids])
        return {"ok": True, "cancelled": ids}


def ai_claim_direct(task_id: str, owner_id: str, view_id: str, destination: str) -> dict:
    """Durably reserve the single outbound attempt. After claiming, never replay it automatically."""
    if not owner_id or not READER_VIEW_RE.fullmatch(view_id):
        raise PdfError("Invalid direct annotation claim.")
    with contextlib.closing(_open_rw()) as conn:
        conn.execute("BEGIN IMMEDIATE")
        with conn:
            task = pdf_db.get_ai_task_ro(conn, task_id)
            if (not task or task["execution_mode"] != "direct" or task["target_mode"] != "pdf_annotation"
                    or task["status"] != "queued" or task["owner_id"]):
                return {"task": task, "claimed": False}
            snap = task["snapshot"]
            if (snap.get("input_mode") != "single_selection" or snap.get("reader_view_id") != view_id
                    or snap.get("single_destination") != destination):
                raise PdfError("Direct annotation destination or reader view changed.")
            now = pdf_db._db_epoch_now_tx(conn)
            if _reader_view_revoked(conn, task["doc_id"], task["source_fp"], view_id):
                conn.execute("UPDATE ai_tasks SET status='cancelled',updated_at=? WHERE id=?",
                             (local_iso(), task_id))
                return {"task": pdf_db.get_ai_task_ro(conn, task_id), "claimed": False}
            doc = pdf_db.get_doc_ro(conn, task["doc_id"])
            live = False
            with contextlib.suppress(OSError):
                live = bool(doc and doc["fp"] == task["source_fp"] and _verified_book(doc))
            if live and task["lease_expires_at"] is not None and task["lease_expires_at"] > now:
                updated = conn.execute("""UPDATE ai_tasks SET status='streaming',owner_id=?,lease_expires_at=?,updated_at=?
                    WHERE id=? AND status='queued' AND owner_id IS NULL""", (owner_id, now + 90, local_iso(), task_id))
                return {"task": pdf_db.get_ai_task_ro(conn, task_id), "claimed": updated.rowcount == 1}
            error = "lease_expired" if live else "document_changed"
            conn.execute("UPDATE ai_tasks SET status='error',error_msg=?,updated_at=? WHERE id=?",
                         (error, local_iso(), task_id))
            return {"task": pdf_db.get_ai_task_ro(conn, task_id), "claimed": False}


def ai_task_create(
    doc_id: str,
    execution_mode: str,
    target_mode: str = "pdf_annotation",
    prompt: str = "",
    tray_ids: list[str] | None = None,
    anchor_page: int = 0,
    anchor_bbox: Any = None,
    anchor_quote: str = "",
    owner_id: str | None = None,
    lease_seconds: int = 90,
    ttl_seconds: int = MCP_TASK_TTL_SECONDS,
    idempotency_key: str | None = None,
    retry_of: str | None = None,
    requested_fp: str | None = None,
    annotation_binding: dict | None = None,
    single_selection: dict | None = None,
    single_destination: str | None = None,
    reader_view_id: str | None = None,
    stage_capture=None,
) -> dict:
    doc = _require_doc(doc_id)
    check_annotation_binding(annotation_binding, doc_id, doc["fp"])
    ex_mode = str(execution_mode or "").strip().lower()
    if ex_mode not in TASK_EXECUTION_MODES:
        raise PdfError("execution_mode must be 'direct' or 'mcp'")
    tgt_mode = str(target_mode or "pdf_annotation").strip().lower()
    if tgt_mode not in TASK_TARGET_MODES:
        raise PdfError(f"Unsupported target_mode: {tgt_mode}")
    selection, image, image_digest = None, None, None
    if single_selection is not None:
        if stage_capture is None:
            raise PdfError("Confirm the single selection in the reader.")
        if (tgt_mode != "pdf_annotation" or tray_ids is not None or anchor_page or anchor_bbox is not None
                or anchor_quote or annotation_binding is not None):
            raise PdfError("Single selection cannot be combined with tray, anchor or automatic annotation fields.")
        if not isinstance(requested_fp, str) or not requested_fp or not idempotency_key:
            raise PdfError("Single selection requires a document fingerprint and submission key.")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 8000:
            raise PdfError("Provide a nonempty question of at most 8000 characters.")
        ttl_seconds = min(ttl_seconds, MCP_TASK_TTL_SECONDS)
    if reader_view_id is not None and (single_selection is None or ex_mode != "direct"
            or not isinstance(reader_view_id, str) or not READER_VIEW_RE.fullmatch(reader_view_id)
            or not isinstance(single_destination, str) or not single_destination):
        raise PdfError("Invalid direct annotation view or destination.")
    if requested_fp is not None and (requested_fp != doc["fp"] or not _verified_book(doc)):
        raise PdfError("PDF changed. Reopen before submitting.")
    if single_selection is not None:
        selection, image = _single_annotation_input(single_selection, doc)
        image_digest = hashlib.sha256(image).hexdigest() if image is not None else None
    clean_bbox = None
    if anchor_bbox is not None:
        cleaned = clean_rects([anchor_bbox])
        if not cleaned:
            raise PdfError("Invalid anchor_bbox")
        clean_bbox = cleaned[0]
    # A retry must describe the original input, even for an implicit tray/anchor
    # that cannot be reconstructed after the user clears their selection.
    owner = str(owner_id or "").strip() if ex_mode == "direct" else None
    content_digest = _request_digest(doc["fp"], prompt, tray_ids, anchor_page, clean_bbox, anchor_quote)
    if selection is not None:
        content_digest = _request_digest("single_selection", doc["fp"], prompt, selection, image_digest,
                                         single_destination)
    elif annotation_binding is not None:
        content_digest = _request_digest(content_digest, annotation_binding)
    if reader_view_id is not None:
        content_digest = _request_digest(content_digest, reader_view_id)
    # A verified new single-selection attempt survives a gateway restart. The
    # actual provider call still needs its own one-time durable claim.
    request_digest = _request_digest(content_digest, None if reader_view_id is not None else owner, retry_of)
    if idempotency_key:
        if not isinstance(idempotency_key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", idempotency_key):
            raise PdfError("Invalid idempotency key")
        scope = json.dumps([doc["id"], ex_mode, tgt_mode, idempotency_key])
        task_id = "tk_" + hashlib.sha256(scope.encode()).hexdigest()[:32]
    else:
        task_id = new_item_id("task")
    legacy_direct = ex_mode == "direct" and reader_view_id is None
    init_status = "thinking" if legacy_direct else "queued"
    eff_owner = (owner or f"gw_{os.getpid()}_{secrets.token_hex(3)}") if legacy_direct else None
    expected_fp = str(doc.get("fp") or "")
    retry_expires_at = None
    with FileLock(CAPTURES_DIR / ".captures"):
        with contextlib.closing(_open_rw()) as conn, contextlib.ExitStack() as captures:
            if selection is not None and not _verified_book(doc):
                raise PdfError("PDF changed. Reopen before submitting.")
            if reader_view_id is not None and _reader_view_revoked(conn, doc["id"], expected_fp, reader_view_id):
                raise PdfError("Reader view changed. Confirm the selection again.")
            # The captures lock serializes lookup, snapshot and insertion across workers.
            if idempotency_key:
                existing = pdf_db.get_ai_task_ro(conn, task_id)
                if existing:
                    if existing["source_fp"] != expected_fp or existing["request_digest"] != request_digest:
                        raise PdfError("Submission key reused for a different request.")
                    if (existing["status"] not in pdf_db.TERMINAL_TASK_STATUSES
                            and existing["expires_at"] is not None and existing["expires_at"] <= int(time.time())):
                        # Return the terminal state so the reader retires the old key
                        # without copying instructions or starting another task.
                        existing, _ = pdf_db.ai_task_fail_rw(conn, task_id, "task_expired")
                    return {"task": existing, "replayed": True}
            if retry_of:
                prior = pdf_db.get_ai_task_ro(conn, str(retry_of))
                if (not prior or prior["status"] != "error" or prior["doc_id"] != doc["id"]
                        or prior["execution_mode"] != ex_mode or prior["target_mode"] != tgt_mode
                        or prior["source_fp"] != expected_fp or prior["error_msg"] == "document_changed"):
                    raise PdfError("Cannot retry this task")
                if prior["expires_at"] is not None and prior["expires_at"] <= int(time.time()):
                    raise PdfError("Cannot retry an expired task. Submit a new selection.")
                snap = prior["snapshot"]
                if selection is not None and ex_mode == "mcp":
                    if prior["expires_at"] is None or snap.get("input_mode") != "single_selection":
                        raise PdfError("Cannot retry this MCP task. Confirm a new selection.")
                    retry_expires_at = prior["expires_at"]
                if snap.get("content_digest") != content_digest:
                    raise PdfError("Retry request changed. Submit a new selection instead.")
                for entry in snap["tray_items"]:
                    if selection is not None:
                        _verify_single_capture(entry)
                    elif entry["image_rel"] and not (NOTES_ROOT / entry["image_rel"]).is_file():
                        raise PdfError("Retry capture is no longer available")
            elif selection is not None:
                capture_id = "tr_" + secrets.token_hex(16)
                image_rel = captures.enter_context(stage_capture(conn, task_id, capture_id, image)) if image is not None else ""
                entry = {**selection, "id": capture_id, "image_rel": image_rel,
                         "book_page": format_book_page(selection["page"], doc)}
                if image_digest is not None:
                    entry["image_sha256"] = image_digest
                snap = {
                    "input_mode": "single_selection",
                    "doc_id": doc["id"],
                    "doc_name": doc.get("name") or "",
                    "source_fp": expected_fp,
                    "prompt": prompt,
                    "anchor": {k: selection[k] for k in ("page", "bbox", "quote")},
                    "tray_items": [entry],
                    "content_digest": content_digest,
                }
                if reader_view_id is not None:
                    snap.update(reader_view_id=reader_view_id, single_destination=single_destination)
            else:
                snap = _freeze_tray_snapshot(
                    conn, doc, tray_ids, str(prompt or ""), int(anchor_page or 0),
                    clean_bbox, str(anchor_quote or ""),
                )
                snap["content_digest"] = content_digest
                if annotation_binding is not None:
                    snap["annotation_binding"] = annotation_binding
            if selection is not None and not _verified_book(doc):
                raise PdfError("PDF changed. Reopen before submitting.")
            anchor = snap["anchor"]
            task = pdf_db.ai_task_create_rw(
                conn,
                {
                    "id": task_id,
                    "request_digest": request_digest,
                    "doc_id": doc["id"],
                    "owner_id": eff_owner,
                    "execution_mode": ex_mode,
                    "target_mode": tgt_mode,
                    "status": init_status,
                    "expires_at": retry_expires_at,
                    "prompt": str(prompt or ""),
                    "source_fp": expected_fp,
                    "snapshot": snap,
                    "anchor_page": int(anchor["page"] or 0),
                    "anchor_bbox": anchor["bbox"],
                    "anchor_quote": str(anchor["quote"] or ""),
                    "created_at": local_iso(),
                },
                lease_seconds=max(5, int(lease_seconds)) if ex_mode == "direct" else None,
                expires_in_seconds=(max(1, int(ttl_seconds))
                                    if ex_mode == "mcp" and retry_expires_at is None else None),
                expected_source_fp=expected_fp,
            )
            return {"task": task}


def ai_task_get(task_id: str) -> dict | None:
    tid = str(task_id or "").strip()
    if not tid:
        return None
    conn = _open_ro()
    if conn is None:
        return None
    try:
        return pdf_db.get_ai_task_ro(conn, tid)
    finally:
        conn.close()


def ai_task_list(doc_id: str | None = None, active_only: bool = True, target_mode: str | None = None) -> list[dict]:
    conn = _open_ro()
    if conn is None:
        return []
    try:
        did = str(doc_id or "").strip() or None
        return pdf_db.list_ai_tasks_ro(conn, doc_id=did, active_only=bool(active_only), target_mode=target_mode)
    finally:
        conn.close()


def list_pending_mcp_tasks() -> list[dict]:
    """Pure read-only listing of cross-document queued MCP `pdf_annotation` tasks."""
    conn = _open_ro()
    if conn is None:
        return []
    try:
        return pdf_db.list_pending_mcp_tasks_ro(conn)
    finally:
        conn.close()


def ai_task_update(
    task_id: str,
    owner_id: str | None = None,
    expected_status: str = "",
    stage: str = "streaming",
    lease_seconds: int = 90,
) -> dict:
    conn = _open_rw()
    try:
        task = pdf_db.ai_task_update_stage_rw(
            conn,
            str(task_id or ""),
            owner_id=str(owner_id) if owner_id is not None else None,
            expected_status=str(expected_status or ""),
            stage=str(stage or ""),
            lease_seconds=lease_seconds,
        )
        return {"task": task}
    finally:
        conn.close()


def ai_task_cancel(task_id: str, doc_id: str | None = None, owner_id: str | None = None) -> dict:
    conn = _open_rw()
    try:
        task, already_terminal = pdf_db.ai_task_cancel_rw(
            conn,
            str(task_id or ""),
            doc_id=str(doc_id) if doc_id is not None else None,
            owner_id=str(owner_id) if owner_id is not None else None,
        )
        return {"task": task, "already_terminal": already_terminal}
    finally:
        conn.close()


def ai_task_fail(task_id: str, error_msg: str, owner_id: str | None = None, result_text: str = "") -> dict:
    conn = _open_rw()
    try:
        task, already_terminal = pdf_db.ai_task_fail_rw(
            conn,
            str(task_id or ""),
            error_msg=str(error_msg or "error"),
            owner_id=str(owner_id) if owner_id is not None else None,
            result_text=str(result_text or ""),
        )
        return {"task": task, "already_terminal": already_terminal}
    finally:
        conn.close()


def ai_task_expire_stale() -> int:
    conn = _open_rw()
    try:
        return pdf_db.ai_task_expire_stale_rw(conn)
    finally:
        conn.close()


def ai_task_complete(
    task_id: str,
    comment: str,
    quote: str = "",
    bbox: Any = None,
    color: str = "yellow",
    page: int = 0,
    owner_id: str | None = None,
    author: str | None = None,
) -> dict:
    """Atomically complete a `pdf_annotation` AI task and create its `ai_note` annotation."""
    tid = str(task_id or "").strip()
    if not tid:
        raise PdfError("Missing task_id")
    clean_comment = str(comment or "").strip()
    if not clean_comment:
        raise PdfError("AI annotation comment cannot be empty")
    if len(clean_comment) > MAX_PAGE_NOTE_CHARS:
        raise PdfError(f"AI annotation exceeds {MAX_PAGE_NOTE_CHARS} characters. Shorten it before saving.")
    clean_color = color if color in COLORS else "yellow"
    try:
        req_page = int(page or 0)
    except (TypeError, ValueError) as exc:
        raise PdfError("Invalid page number") from exc
    if req_page < 0:
        raise PdfError("Page number must be >= 1")
    clean_bbox = None
    if bbox is not None:
        cleaned = clean_rects([bbox])
        if cleaned:
            clean_bbox = cleaned[0]

    def _resolve_live_fp(doc: dict) -> str | None:
        path = str(doc.get("path") or "").strip()
        if not path or not os.path.isfile(path):
            return None
        try:
            return fingerprint(path)
        except OSError:
            return None

    def _build_item(task: dict, doc: dict) -> dict:
        snap = task.get("snapshot") if isinstance(task.get("snapshot"), dict) else {}
        # Re-read consent inside the completion transaction, after the live PDF hash check.
        binding = snap.get("annotation_binding")
        check_annotation_binding(binding, task["doc_id"], task["source_fp"])
        if binding is not None and (req_page or quote or bbox is not None):
            raise PdfError("Automatic answers must use the original annotation anchor.")
        tray_items = snap.get("tray_items") if isinstance(snap.get("tray_items"), list) else []
        if snap.get("input_mode") == "single_selection":
            anchor_page = int(task.get("anchor_page") or 0)
            if (req_page and req_page != anchor_page) or quote or bbox is not None:
                raise PdfError("Single-selection answers must use the confirmed annotation anchor.")
            _verify_single_capture(tray_items[0])
        eff_page = req_page or int(task.get("anchor_page") or 0)
        if eff_page <= 0 and tray_items:
            eff_page = int(tray_items[0].get("page") or 1)
        if eff_page <= 0:
            eff_page = 1
        eff_page = _validate_doc_page(doc, eff_page)
        eff_bbox = clean_bbox if clean_bbox is not None else task.get("anchor_bbox")
        eff_quote = one_line(quote) or one_line(task.get("anchor_quote") or "")
        eff_image = ""
        for tr in tray_items:
            if isinstance(tr, dict) and str(tr.get("image_rel") or "").strip():
                eff_image = str(tr["image_rel"]).strip()
                break
        eff_author = author or ("ai_direct" if task.get("execution_mode") == "direct" else "agent")
        patch: dict[str, Any] = {
            "kind": "ai_note",
            "page": eff_page,
            "color": clean_color,
            "quote": eff_quote,
            "comment": clean_comment,
            "rects": [eff_bbox] if eff_bbox is not None else [],
            "anchor_fp": str(doc.get("fp") or ""),
            "source_fp": str(doc.get("fp") or ""),
            "image": eff_image,
            "author": eff_author,
            "source_task_id": tid,
        }
        item = sanitize_item(patch, None, author=eff_author)
        item["author"] = eff_author
        item["source_task_id"] = tid
        validate_item(item)
        view_id = snap.get("reader_view_id")
        if view_id and _reader_view_revoked(conn, task["doc_id"], task["source_fp"], view_id):
            raise PdfError("Reader view changed. The answer wasn't saved.")
        return item

    conn = _open_rw()
    try:
        result = pdf_db.ai_task_complete_rw(
            conn,
            tid,
            _build_item,
            clean_comment,
            owner_id=owner_id,
            resolve_live_fp_fn=_resolve_live_fp,
        )
    finally:
        conn.close()
    if result.get("ok"):
        task_doc_id = str((result.get("task") or {}).get("doc_id") or "")
        if task_doc_id:
            if result.get("already_done"):
                # A lost response can be retried after the user has merged.
                # Returning the previous note must not create another proposal.
                result.update(mirror_status(task_doc_id))
            else:
                after_items_changed(task_doc_id, result)
    return result


# Unsupported operation, cross-device, or link-specific permission errors.
_UPLOAD_UNSUPPORTED = getattr(errno, "ENOTSUP", getattr(errno, "ENOSYS", errno.EINVAL))
_UPLOAD_FALLBACK_ERRORS = frozenset(
    code for name in ("EXDEV", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EACCES", "ENOSYS", "EINVAL")
    if (code := getattr(errno, name, None)) is not None
)


def _rename_upload_exclusive(src: Path, target: Path) -> None:
    """Move completed bytes atomically, but never replace any destination."""
    if os.name == "nt":
        # Unlike POSIX rename(), Windows os.rename() fails if the target exists.
        os.rename(src, target)
        return

    try:
        import ctypes
        libc = ctypes.CDLL(None, use_errno=True)
    except (ImportError, OSError) as exc:
        raise OSError(_UPLOAD_UNSUPPORTED, "No atomic, no-replace rename is available") from exc
    if sys.platform == "darwin":
        rename = getattr(libc, "renamex_np", None)
        args = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        values = (os.fsencode(src), os.fsencode(target), 0x00000004)  # RENAME_EXCL
    elif sys.platform.startswith("linux"):
        rename = getattr(libc, "renameat2", None)
        args = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        values = (-100, os.fsencode(src), -100, os.fsencode(target), 1)  # AT_FDCWD, RENAME_NOREPLACE
    else:
        rename = None
    if rename is None:
        raise OSError(_UPLOAD_UNSUPPORTED, "No atomic, no-replace rename is available")
    rename.argtypes = args
    rename.restype = ctypes.c_int
    if rename(*values) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(target))


def _same_upload(path: Path, size: int, fp: str, existing=None) -> bool:
    """Compare a regular file without treating symlinks as matching imports."""
    try:
        st = existing if existing is not None else path.lstat()
        return (stat.S_ISREG(st.st_mode) and st.st_size == size and fingerprint(str(path)) == fp
                and os.path.samestat(st, path.lstat()))
    except OSError:
        return False


def _copy_upload(src: Path, out: BinaryIO, size: int, fp: str) -> None:
    digest = hashlib.sha256()
    read = 0
    with src.open("rb") as incoming:
        while chunk := incoming.read(1024 * 1024):
            read += len(chunk)
            if read > size:
                break
            out.write(chunk)
            digest.update(chunk)
    if read != size or digest.hexdigest() != fp:
        raise PdfError("PDF changed during import. Drop it again to retry.")
    out.flush()
    os.fsync(out.fileno())


def _discard_upload_stage(directory: Path, staged: Path | None) -> None:
    if staged is not None:
        staged.unlink(missing_ok=True)
    # Only remove the private directory if empty; never recursively delete files.
    with contextlib.suppress(OSError):
        directory.rmdir()


def _discard_unregistered_upload(path: Path, fp: str) -> None:
    # An interruption after the database commit must not delete the PDF that
    # the library already points to. If we cannot check, keep the complete file.
    try:
        conn = _open_ro()
        if conn is not None:
            with contextlib.closing(conn):
                if conn.execute("SELECT 1 FROM documents WHERE path=? AND fp=?",
                                (str(path.resolve()), fp)).fetchone():
                    return
    except (OSError, sqlite3.Error, PdfError):
        return
    _discard_upload_stage(path.parent, path)


def _publish_upload_exclusive(src: Path, target: Path, size: int, fp: str) -> tuple[Path, bool]:
    """Return the actual completed file and whether its private folder needs rollback."""
    try:
        os.link(src, target)
        return target, False
    except OSError as exc:
        if exc.errno not in _UPLOAD_FALLBACK_ERRORS:
            raise
        cross_device = exc.errno == getattr(errno, "EXDEV", None)

    # A destination-side copy is necessary for a cross-device import; keeping
    # it fully contained here also guarantees the source survives a failed move.
    prefix = f".pdf-reader-import-{fp[:16]}-"
    for previous in target.parent.glob(prefix + "*"):
        try:
            if stat.S_ISDIR(previous.lstat().st_mode) and _same_upload(previous / target.name, size, fp):
                return previous / target.name, False
        except OSError:
            continue
    directory = Path(tempfile.mkdtemp(dir=target.parent, prefix=prefix))
    staged = directory / target.name
    created = keep = False
    try:
        with staged.open("xb") as out:
            created = True
            _copy_upload(src, out, size, fp)
        if cross_device:
            try:
                os.link(staged, target)
                return target, False
            except OSError as exc:
                if exc.errno not in _UPLOAD_FALLBACK_ERRORS:
                    raise
        try:
            _rename_upload_exclusive(staged, target)
            return target, False
        except OSError as exc:
            if exc.errno not in _UPLOAD_FALLBACK_ERRORS:
                raise
        # FAT and network filesystems can lack both operations. Keep the fully
        # written PDF inside its exclusively allocated private directory, not in
        # a partially written public filename or via a blind POSIX rename.
        keep = True
        return staged, True
    finally:
        if not keep:
            _discard_upload_stage(directory, staged if created else None)


def save_upload(name: str, data_base64: str = "", temp_path: str = "") -> dict:
    """Save to Imported PDFs without overwrites; reuse an identical regular file."""
    base_name = os.path.basename(str(name or "document.pdf"))
    stem = sanitize_file_stem(re.sub(r"\.pdf$", "", base_name, flags=re.I))
    IMPORT_DIR.mkdir(parents=True, exist_ok=True)
    private_tmp = None
    if temp_path:
        src = Path(temp_path).resolve()
        if not src.is_file() or RUN_DIR.resolve() not in src.parents:
            raise PdfError("Invalid temporary upload path")
        src_size = src.stat().st_size
        if src_size < 16 or not looks_like_pdf(str(src)):
            raise PdfError("Dropped file is not a valid PDF")
        src_fp = fingerprint(str(src))
    else:
        try:
            buf = base64.b64decode(str(data_base64 or ""), validate=False)
        except Exception as exc:
            raise PdfError("Uploaded PDF payload is not valid base64") from exc
        if len(buf) < 16 or b"%PDF-" not in buf[:1024]:
            raise PdfError("Dropped file is not a valid PDF")
        src_size = len(buf)
        src_fp = hashlib.sha256(buf).hexdigest()
        try:
            with tempfile.NamedTemporaryFile(dir=IMPORT_DIR, prefix=".upload-", suffix=".tmp", delete=False) as f:
                private_tmp = src = Path(f.name)
                f.write(buf)
        except BaseException:
            if private_tmp is not None:
                private_tmp.unlink(missing_ok=True)
            raise
    try:
        with FileLock(IMPORT_DIR / ".upload"):
            staged = False
            for i in range(1, 10_001):
                target = IMPORT_DIR / (f"{stem}.pdf" if i == 1 else f"{stem} ({i}).pdf")
                try:
                    existing = target.lstat()
                except FileNotFoundError:
                    try:
                        target, staged = _publish_upload_exclusive(src, target, src_size, src_fp)
                        break
                    except FileExistsError:
                        # A competing process won after lstat. Never overwrite.
                        if _same_upload(target, src_size, src_fp):
                            break
                        continue
                    except OSError as exc:
                        raise PdfError("Cannot safely import this PDF without replacing another file.") from exc
                if _same_upload(target, src_size, src_fp, existing):
                    break
            else:
                raise PdfError("Too many PDFs with this name. Rename the file before importing.")
            try:
                doc = register_doc(str(target), expected_fp=src_fp)
            except BaseException:
                # A private unpublished stage can be discarded. Never unlink a
                # public target (or a reused file) that someone could have changed.
                if staged:
                    _discard_unregistered_upload(target, src_fp)
                raise
            if temp_path:
                src.unlink(missing_ok=True)
    finally:
        if private_tmp is not None:
            private_tmp.unlink(missing_ok=True)
    return {"doc": public_doc(doc), "savedAs": str(target), "name": target.name}


# ---------------------------------------------------------------------------
# JSON-Lines stdio RPC worker (`python3 -u pdf_store.py --stdio-worker`)
# ---------------------------------------------------------------------------


def _require_doc(doc_id: str) -> dict:
    doc = get_doc(doc_id)
    if not doc:
        raise PdfError("Document not found in library; please reopen the PDF")
    return doc


_checked_book = None


def _verified_book(doc):
    """Reuse a hash only for a stable file generation. Never skip verification on writes to the PDF."""
    import pdf_index
    global _checked_book
    path = doc["path"]
    before = pdf_index._signature(path)
    key = path, doc["fp"], before
    now = time.monotonic()
    if os.name != "nt" and _checked_book and _checked_book[0] == key and now - _checked_book[1] < 5:
        return True
    if fingerprint(path) != doc["fp"] or pdf_index._signature(path) != before:
        return False
    _checked_book = key, now
    return True


_PREFERENCE_VALUES = {
    "color": ("yellow", "red", "green", "blue"), "defaultZoom": ("page-width", "page-fit"),
    "lang": ("zh", "en"), "night": (True, False), "autoHideBar": (True, False),
    "showNativeAnnots": (True, False), "linkPreviews": (True, False), "knowledgeEnabled": (True, False),
}


def _reader_preferences(params: dict) -> dict:
    """Serialize gateways and ignore delayed writes that predate a newer choice."""
    def valid(key, value):
        return isinstance(key, str) and any(type(value) is type(v) and value == v
                                            for v in _PREFERENCE_VALUES.get(key, ()))

    changes = params.get("seed", {})
    revision = 0  # Initial migration must never overwrite an explicit choice.
    if "key" in params:
        key, value, revision = params["key"], params.get("value"), params.get("revision")
        if not valid(key, value) or type(revision) is not int or not 0 < revision <= time.time_ns() // 1000 + 60000000:
            raise PdfError("Invalid reader preference")
        changes = {key: value}
    elif not isinstance(changes, dict) or any(not valid(k, v) for k, v in changes.items()):
        raise PdfError("Invalid reader preferences")

    path = DATA_DIR / "preferences.json"
    with FileLock(path, timeout=2):
        records = read_json(path, {})
        if not isinstance(records, dict):
            raise PdfError("Invalid preferences file")
        dirty = False
        for k, v in changes.items():
            if k not in records or revision > records[k]["revision"]:
                records[k] = {"value": v, "revision": revision}
                dirty = True
        if dirty:
            write_json_atomic(path, records)
        return {"ok": True, "preferences": {k: r["value"] for k, r in records.items()
                                            if isinstance(r, dict) and valid(k, r.get("value"))}}


def _dispatch_rpc(method: str, params: dict) -> Any:
    p = params if isinstance(params, dict) else {}

    if method == "reader_preferences":
        return _reader_preferences(p)

    if method == "reader_chat":
        import pdf_chat
        return pdf_chat.reader(p)

    if method in ("graph_run", "graph_batch"):
        import pdf_graph
        if method == "graph_batch":
            return pdf_graph.batch(p["token"], p.get("step"), p.get("proposal"), mode="direct")
        doc = _require_doc(str(p.get("doc") or ""))
        if not doc.get("fp") or doc["fp"] != p.get("fp"):
            raise PdfError("PDF changed. Reopen before generating.")
        return pdf_graph.reader(doc, p)

    if method == "book_index":
        import pdf_index
        doc = _require_doc(str(p.get("doc") or ""))
        if not doc.get("fp") or doc["fp"] != p.get("fp"):
            raise PdfError("Document changed. Reopen the PDF.")
        with contextlib.closing(_open_rw()) as conn:
            return pdf_index.request(conn, doc, p)

    if method == "knowledge_mastery":
        import pdf_mastery

        doc = _require_doc(str(p.get("doc") or ""))
        if not doc.get("fp") or p.get("fp") != doc["fp"] or not _verified_book(doc):
            raise PdfError("Document changed. Reopen the PDF.")
        open_conn = _open_ro if p.get("op", "read") == "read" else _open_rw
        with contextlib.closing(open_conn()) as conn:
            if conn is None:
                raise PdfError("Open the knowledge map before assessing.")
            result = pdf_mastery.request(conn, doc, p, verify=_verified_book)
        if result.get("changed"):
            import pdf_project

            pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc["fp"], ensure=False)
        return result

    if method == "agent_links":
        import pdf_card_agent
        import pdf_knowledge

        doc = _require_doc(str(p.get("doc") or ""))
        if not doc.get("fp") or p.get("fp") != doc["fp"] or not _verified_book(doc):
            raise PdfError("Document changed. Reopen before linking concepts.")
        if p.get("op") == "accept":
            try:
                with contextlib.closing(_open_rw()) as conn:
                    result = pdf_knowledge.request(conn, doc["id"], doc["fp"],
                        {"op": "commit_agent_links", "request": p.get("request"), "ids": p.get("ids")},
                        suggestions=True)
            except PdfError as exc:
                # The transaction rolled back or was refused before committing.
                # Transport or post-commit failures intentionally lack this marker.
                return {"ok": False, "transaction_rejected": True, "error": str(exc)}
            if not result.get("link_replayed"):
                import pdf_project
                pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc["fp"], ensure=True)
            return {"ok": True, "graph": result}
        open_conn = _open_ro if p.get("op") in ("preview", "status") else _open_rw
        with contextlib.closing(open_conn()) as conn:
            return pdf_card_agent.link_request(conn, doc, p)

    if method == "knowledge_links":
        # This RPC is called by the reader gateway, never exposed as an MCP tool.
        import pdf_knowledge
        import pdf_learning_budget
        import pdf_link_suggestions

        doc = _require_doc(str(p.get("doc") or ""))
        if not doc.get("fp") or p.get("fp") != doc["fp"] or not _verified_book(doc):
            raise PdfError("Document changed. Reopen before linking concepts.")
        scope = doc["id"], doc["fp"]
        op = p.get("op")
        if op in ("prepare", "reserve", "commit"):
            pdf_link_suggestions.check_range(p.get("first"), p.get("last"), _resolve_doc_page_count(doc))
        if op in ("budget", "prepare", "validate"):
            with contextlib.ExitStack() as stack:
                conn = _open_ro()
                if op == "budget":
                    return pdf_learning_budget.summary(stack.enter_context(contextlib.closing(conn)) if conn else None)
                if conn is None:
                    raise PdfError("Open the knowledge map first.")
                stack.callback(conn.close)
                conn.execute("BEGIN")
                if op == "prepare":
                    return pdf_link_suggestions.prepare(conn, scope, p)
                return pdf_link_suggestions.validate(conn, scope, p)
        if op == "reserve":
            with contextlib.closing(_open_rw()) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                pdf_link_suggestions._snapshot(conn, scope, p["node"], p["revision"])
                return pdf_learning_budget.reserve(conn)
        if op == "commit":
            with contextlib.closing(_open_rw()) as conn:
                result = pdf_knowledge.request(
                    conn, *scope, {**p, "op": "commit_link_suggestions"}, suggestions=True)
            import pdf_project

            if not result.get("link_replayed"):
                pdf_project.refresh_status_best_effort_by_id(scope[0], expected_fp=scope[1], ensure=True)
            return result
        raise PdfError("Unknown connection suggestion action.")

    if method == "knowledge":
        import pdf_knowledge
        doc = _require_doc(str(p.get("doc") or ""))
        if not doc.get("fp") or p.get("fp") != doc["fp"] or not _verified_book(doc):
            raise PdfError("Document changed. Reopen the PDF.")
        if (p.get("op") in ("pin", "unpin") or (p.get("op") in ("add", "edit") and p.get("origin") != "supplement")):
            p["page"] = _validate_doc_page(doc, p.get("page"))
        if p.get("bbox") is not None:
            rects = clean_rects([p["bbox"]])
            if not rects:
                raise PdfError("Invalid source area")
            p["bbox"] = rects[0]
        if p.get("op") == "read":
            with contextlib.ExitStack() as stack:
                conn = _open_ro()
                if conn is not None:
                    stack.callback(conn.close)
                if conn is None or not pdf_db.has_knowledge_schema_ro(conn):
                    return {"ok": True, "nodes": [], "edges": [], "revision": 0}
                return pdf_knowledge.request(conn, doc["id"], doc["fp"], p)
        with contextlib.closing(_open_rw()) as conn:
            res = pdf_knowledge.request(conn, doc["id"], doc["fp"], p)
        if not res.get("unchanged_graph"):
            import pdf_project
            pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc.get("fp"), ensure=True)
        return res

    if method == "ensure_book_project":
        import pdf_project

        doc = _require_doc(str(p.get("doc") or ""))
        return pdf_project.ensure_book_project(doc, refresh_status=True)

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
        updated = update_doc_meta(doc_id, patch, fp=str(fp) if fp is not None else None,
                                  last_page_intent=p.get("last_page_intent"))
        return {"doc": public_doc(updated)}

    if method == "forget_doc":
        return {"ok": forget_doc(str(p.get("doc") or ""))}

    if method == "load_doc_bundle":
        doc = _require_doc(str(p.get("doc") or ""))
        import pdf_project

        pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc.get("fp"), ensure=True)
        md = visible_notes_markdown(doc)
        return {**_reader_snapshot(doc["id"]), "mdPath": str(md) if md else ""}

    if method == "load_items":
        return _reader_snapshot(str(p.get("doc") or ""))

    if method == "upsert_item":
        doc = _require_doc(str(p.get("doc") or ""))
        raw_item = p.get("item") if isinstance(p.get("item"), dict) else {}
        img_b64 = p.get("image_base64")
        sync = {}
        item = upsert_item(
            doc["id"],
            raw_item,
            expected_fp=p.get("fp"),
            expected_version=(p.get("expected_version") or "") if raw_item.get("id") else None,
            restore=p.get("restore") is True,
            author=str(raw_item.get("author") or "user"),
            image_base64=str(img_b64) if img_b64 else None,
            sync=sync,
        )
        return {**sync, "item": item, "sig": items_sig(doc["id"])}

    if method == "delete_item":
        doc = _require_doc(str(p.get("doc") or ""))
        sync = {}
        gone = delete_item(doc["id"], str(p.get("id") or ""), sync=sync, expected_fp=p.get("fp"),
                           expected_version=(p.get("expected_version") or "") if "fp" in p else None)
        return {**sync, "item": gone, "sig": items_sig(doc["id"])}

    if method == "save_anchor":
        sync = {}
        ok = save_anchor(
            str(p.get("doc") or ""),
            str(p.get("fp") or ""),
            str(p.get("id") or ""),
            p.get("rects"),
            expected_version=p.get("expected_version"),
            sync=sync,
        )
        return {"ok": ok, **sync}

    if method == "write_markdown":
        doc = _require_doc(str(p.get("doc") or ""))
        sync = {}
        md = write_markdown(doc["id"], sync=sync, expected_fp=p.get("fp") or doc["fp"])
        return {"path": str(md) if md else "", **sync,
                "original": str(markdown_path(doc))}

    if method == "export_annotated_pdf":
        doc = _require_doc(str(p.get("doc") or ""))
        import pdf_export

        if p.get("fp") is not None and p["fp"] != doc.get("fp"):
            raise PdfError("Document changed. Reopen the PDF before exporting.")
        return pdf_export.export_annotated_pdf(
            doc, output_path=str(p.get("output_path") or ""), options=p.get("options"),
            deadline_ms=p.get("deadline_ms")
        )

    if method == "read_ocr_cache":
        doc_id = str(p.get("doc") or "")
        doc = get_doc(doc_id)
        try:
            page = int(p.get("page") or 1)
        except (TypeError, ValueError):
            page = 1
        fp = doc.get("fp") if doc else None
        if p.get("fp") is not None and p["fp"] != fp:
            raise PdfError("Document changed. Reopen the PDF.")
        return read_ocr_cache_page(doc_id, page, fp=fp)

    if method == "read_native_annots":
        doc = _require_doc(str(p.get("doc") or ""))
        fp = p.get("fp")
        if not fp or fp != doc["fp"]:
            return {"document_changed": True, "items": []}
        import pdf_index
        import pdf_layout  # lazy import to keep cold start <20ms

        try:
            signature = pdf_index._signature(doc["path"])
            if not _verified_book(doc) or pdf_index._signature(doc["path"]) != signature:
                return {"document_changed": True, "items": []}
            items = pdf_layout.read_native_annots(doc["path"])
            after = get_doc(doc["id"])
            if (pdf_index._signature(doc["path"]) != signature or not after
                    or after["fp"] != fp or after["path"] != doc["path"]):
                return {"document_changed": True, "items": []}
        except OSError:
            return {"document_changed": True, "items": []}
        return {"items": items}

    if method == "poll_sigs":
        doc_id = str(p.get("doc") or "")
        conn = _open_ro()
        if conn is None:
            return {"libSig": lib_sig(), "sig": items_sig(doc_id) if doc_id else "0:0",
                    "traySig": "0:0", "mdSig": "0:0", "draftSig": "0:0", "activeTasks": []}
        with contextlib.closing(conn):
            conn.execute("BEGIN")
            doc = pdf_db.get_doc_ro(conn, doc_id) if DOC_ID_RE.fullmatch(doc_id) else None
            out = {"libSig": pdf_db.lib_sig_ro(conn), "sig": "0:0", "traySig": "0:0",
                   "activeTasks": [], "mdSig": "0:0", "draftSig": "0:0"}
            if doc:
                out.update(_mirror_file_status(doc_id))
                if pdf_db.pending_markdown_ro(conn, doc_id) is not None:
                    out["markdown_pending"] = True
                out.update(sig=pdf_db.items_sig_ro(conn, doc_id), traySig=pdf_db.tray_sig_ro(conn, doc_id),
                           trayFp=doc["fp"],
                           activeTasks=pdf_db.list_ai_tasks_ro(conn, doc_id, target_mode="pdf_annotation"))
        if doc:
            out.update(mdSig=_poll_file_sig(markdown_path(doc)),
                       draftSig=_poll_file_sig(DRAFTS_DIR / f"{doc_id}.md"))
        return out

    if method == "tray_list":
        return tray_list(str(p.get("doc") or ""), selected_only=bool(p.get("selected_only", False)),
                         expected_fp=p.get("fp"))

    if method == "tray_add":
        return tray_add(
            str(p.get("doc") or ""),
            int(p.get("page") or 1),
            kind=str(p.get("kind") or "area"),
            quote=str(p.get("quote") or ""),
            bbox=p.get("bbox"),
            image_base64=p.get("image_base64") or p.get("image_data_url"),
            expected_fp=p.get("fp"),
        )

    if method == "tray_update":
        return tray_update(
            str(p.get("doc") or ""),
            str(p.get("id") or ""),
            selected=p["selected"] if "selected" in p else None,
            expected_sig=p.get("expected_sig"), expected_fp=p.get("fp"),
            sort_order=int(p["sort_order"]) if "sort_order" in p and p["sort_order"] is not None else None,
        )

    if method == "tray_remove":
        return tray_remove(str(p.get("doc") or ""), str(p.get("id") or ""), expected_sig=p.get("expected_sig"),
                           expected_fp=p.get("fp"))

    if method == "tray_clear":
        return tray_clear(str(p.get("doc") or ""), only_selected=bool(p.get("only_selected", False)),
                          expected_sig=p.get("expected_sig"), expected_fp=p.get("fp"))

    if method == "tray_handoff":
        if not isinstance(p.get("fp"), str) or not re.fullmatch(r"[0-9a-f]{64}", p["fp"]):
            raise PdfError("PDF edition is required. Reopen the book before sharing.")
        if (not isinstance(p.get("expected_sig"), str)
                or not re.fullmatch(r"db:[0-9]+", p["expected_sig"])):
            raise PdfError("A tray version is required. Review the current selection before sharing.")
        ids = p.get("tray_ids")
        if (not isinstance(ids, list) or not ids
                or any(not isinstance(tid, str) or not ITEM_ID_RE.fullmatch(tid) for tid in ids)
                or len(ids) != len(set(ids))):
            raise PdfError("Select and review the tray materials before sharing.")
        return tray_handoff(
            str(p.get("doc") or ""),
            prompt=str(p.get("prompt") or ""),
            tray_ids=ids,
            ttl_seconds=int(p.get("ttl_seconds") or CHAT_HANDOFF_TTL_SECONDS),
            request_token=p.get("request_token"), expected_fp=p["fp"], expected_sig=p["expected_sig"],
        )

    if method == "ai_task_create":
        selection_fields = {}
        if "single_selection" in p:
            if (not isinstance(p["single_selection"], dict)
                    or any(k in ("tray_ids", "annotation_binding", "auto_annotate") or k.startswith("anchor_")
                           for k in p)):
                raise PdfError("Single selection cannot be combined with tray, anchor or automatic annotation fields.")
            selection_fields = {
                "single_selection": p["single_selection"], "single_destination": p.get("single_destination"),
                "stage_capture": _stage_single_capture, "reader_view_id": p.get("reader_view_id"),
            }
        return ai_task_create(
            str(p.get("doc") or ""),
            execution_mode=str(p.get("execution_mode") or "mcp"),
            target_mode=str(p.get("target_mode") or "pdf_annotation"),
            prompt=p.get("prompt") if selection_fields else str(p.get("prompt") or ""),
            tray_ids=p.get("tray_ids"),
            anchor_page=int(p.get("anchor_page") or 0),
            anchor_bbox=p.get("anchor_bbox"),
            anchor_quote=str(p.get("anchor_quote") or ""),
            owner_id=p.get("owner_id"),
            lease_seconds=int(p.get("lease_seconds") or 90),
            idempotency_key=p.get("idempotency_key"),
            retry_of=p.get("retry_of"), requested_fp=p.get("fp"),
            annotation_binding=p.get("annotation_binding"),
            ttl_seconds=int(p.get("ttl_seconds") or MCP_TASK_TTL_SECONDS),
            **selection_fields,
        )

    if method == "ai_claim_direct":
        return ai_claim_direct(str(p.get("id") or ""), str(p.get("owner_id") or ""),
                               str(p.get("reader_view_id") or ""), str(p.get("single_destination") or ""))

    if method == "ai_revoke_view":
        return ai_revoke_view(str(p.get("doc") or ""), str(p.get("fp") or ""), str(p.get("reader_view_id") or ""))

    if method == "ai_task_update":
        return ai_task_update(
            str(p.get("id") or ""),
            owner_id=p.get("owner_id"),
            expected_status=str(p.get("expected_status") or ""),
            stage=str(p.get("stage") or ""),
            lease_seconds=int(p.get("lease_seconds") or 90),
        )

    if method == "ai_task_list":
        return {
            "tasks": ai_task_list(
                doc_id=str(p.get("doc") or "") or None,
                active_only=bool(p.get("active_only", True)),
                target_mode=str(p.get("target_mode") or "") or None,
            )
        }

    if method == "ai_task_get":
        return {"task": ai_task_get(str(p.get("id") or ""))}

    if method == "ai_task_cancel":
        return ai_task_cancel(
            str(p.get("id") or ""),
            doc_id=str(p.get("doc") or "") or None,
            owner_id=str(p.get("owner_id")) if p.get("owner_id") is not None else None,
        )

    if method == "ai_task_fail":
        return ai_task_fail(
            str(p.get("id") or ""),
            error_msg=str(p.get("error_msg") or "error"),
            owner_id=p.get("owner_id"),
            result_text=str(p.get("result_text") or ""),
        )

    if method == "ai_task_expire_stale":
        return {"expired": ai_task_expire_stale()}

    if method == "ai_task_complete":
        return ai_task_complete(
            str(p.get("id") or ""),
            comment=str(p.get("comment") or ""),
            quote=str(p.get("quote") or ""),
            bbox=p.get("bbox"),
            color=str(p.get("color") or "yellow"),
            page=int(p.get("page") or 0),
            owner_id=p.get("owner_id"),
            author=p.get("author"),
        )

    if method == "notes_my_read":
        return notes_my_read(str(p.get("doc") or ""))

    if method == "notes_my_write":
        return notes_my_write(
            str(p.get("doc") or ""),
            my_notes=str(p.get("my_notes") or ""),
            base_my_notes_version=str(p.get("base_my_notes_version") or ""),
            expected_draft_version=int(p.get("expected_draft_version") or 0),
        )

    if method == "notes_my_confirm":
        return notes_my_confirm(
            str(p.get("doc") or ""),
            expected_draft_version=int(p.get("expected_draft_version") or 0),
            expected_merged_md_hash=str(p.get("expected_merged_md_hash") or ""),
            merged_text=p.get("merged_text") if isinstance(p.get("merged_text"), str) else None,
        )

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
        ai_task_expire_stale()
    except Exception as exc:
        print(f"[pdf-reader] stale task sweep failed: {exc}", file=sys.stderr)
    # Published capture paths can be referenced by external editors at any time.
    # Expire access to stale tasks, but never delete their capture files at startup.
    next_card_cleanup = 0
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id: Any = None
        try:
            if time.monotonic() >= next_card_cleanup:
                next_card_cleanup = time.monotonic() + 60
                try:
                    import pdf_card_agent
                    import pdf_chat
                    pdf_card_agent.cleanup_expired()
                    pdf_chat.cleanup_expired()
                except (OSError, sqlite3.Error):
                    # Expiry is enforced on every token use even if pruning fails.
                    pass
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
