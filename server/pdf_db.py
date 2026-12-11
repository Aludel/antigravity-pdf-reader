#!/usr/bin/env python3
"""Pure-stdlib SQLite storage engine and v2->v3 migration kernel for pdf-reader.

Design invariants:
  - Top-level imports MUST remain 100% Python standard library.
  - `connect_ro()` and all `*_ro()` helpers are strictly separated from
    `connect_rw()` / write helpers so static AST call-graph checks can prove
    zero filesystem writes on read-only MCP tool paths.
  - `connect_ro()` checks `db_path.is_file()` before opening SQLite in URI
    read-only mode (`?mode=ro`) with `PRAGMA query_only = ON`, returning `None`
    on empty or pure-v2 directories without creating any files.
"""

from __future__ import annotations

import contextlib
import datetime as dt
import json
import os
import re
import sqlite3
import sys
from pathlib import Path
from typing import Any, Callable

TARGET_SCHEMA_VERSION = "3.1"
DOC_ID_RE = re.compile(r"^[a-f0-9]{6,40}$")
ACTIVE_TASK_EXCLUDED_STATUSES = ("done", "error", "cancelled")
_ANNOTATION_KNOWN_KEYS = frozenset({
    "id",
    "doc_id",
    "kind",
    "page",
    "color",
    "quote",
    "prefix",
    "suffix",
    "comment",
    "question",
    "answer",
    "conversation_id",
    "answered_at",
    "answer_status",
    "rects",
    "anchor_fp",
    "image",
    "author",
    "source_task_id",
    "created_at",
    "updated_at",
})


class PdfError(Exception):
    """User-facing error (message is shown to the agent or UI)."""


def _local_iso() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def _parse_version(raw: str) -> tuple[int, ...] | None:
    s = str(raw or "").strip()
    if not s or not re.fullmatch(r"\d+(?:\.\d+)*", s):
        return None
    return tuple(int(part) for part in s.split("."))


_TARGET_VERSION_TUPLE = _parse_version(TARGET_SCHEMA_VERSION) or (3, 1)


# ---------------------------------------------------------------------------
# Stage 1 DDL (schema_version = 3.1)
# ---------------------------------------------------------------------------

SCHEMA_3_1_DDL = """
CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_keys (
  id                TEXT PRIMARY KEY,
  items_version_seq INTEGER NOT NULL DEFAULT 0,
  tray_version_seq  INTEGER NOT NULL DEFAULT 0,
  ocr_version_seq   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS forgotten_documents (
  id         TEXT PRIMARY KEY REFERENCES document_keys(id),
  fp         TEXT NOT NULL,
  md_name    TEXT,
  pdf_offset INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS documents (
  id               TEXT PRIMARY KEY,
  fp               TEXT NOT NULL,
  path             TEXT NOT NULL,
  name             TEXT NOT NULL,
  title            TEXT NOT NULL,
  meta_title       TEXT NOT NULL DEFAULT '',
  pages            INTEGER NOT NULL DEFAULT 0,
  size             INTEGER NOT NULL DEFAULT 0,
  mtime            INTEGER NOT NULL DEFAULT 0,
  last_page        INTEGER NOT NULL DEFAULT 1,
  pdf_offset       INTEGER NOT NULL DEFAULT 0,
  page_labels_json TEXT DEFAULT NULL,
  md_name          TEXT NOT NULL,
  doc_kind         TEXT NOT NULL DEFAULT 'unknown',
  init_stage       TEXT NOT NULL DEFAULT 'L0',
  added_at         TEXT NOT NULL,
  opened_at        TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_fp ON documents(fp);
CREATE INDEX IF NOT EXISTS idx_documents_opened ON documents(opened_at DESC);

CREATE TABLE IF NOT EXISTS annotations (
  id               TEXT NOT NULL,
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL,
  page             INTEGER NOT NULL,
  color            TEXT NOT NULL DEFAULT 'yellow',
  quote            TEXT NOT NULL DEFAULT '',
  prefix           TEXT NOT NULL DEFAULT '',
  suffix           TEXT NOT NULL DEFAULT '',
  comment          TEXT NOT NULL DEFAULT '',
  question         TEXT NOT NULL DEFAULT '',
  answer           TEXT NOT NULL DEFAULT '',
  conversation_id  TEXT NOT NULL DEFAULT '',
  answered_at      TEXT NOT NULL DEFAULT '',
  answer_status    TEXT NOT NULL DEFAULT '',
  rects_json       TEXT NOT NULL DEFAULT '[]',
  anchor_fp        TEXT NOT NULL DEFAULT '',
  image            TEXT NOT NULL DEFAULT '',
  author           TEXT NOT NULL DEFAULT 'user',
  source_task_id   TEXT NOT NULL DEFAULT '',
  extra_json       TEXT NOT NULL DEFAULT '{}',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (doc_id, id)
);
CREATE INDEX IF NOT EXISTS idx_annotation_lookup ON annotations(id);
CREATE INDEX IF NOT EXISTS idx_annotations_doc_page ON annotations(doc_id, page);
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_note ON annotations(source_task_id) WHERE source_task_id <> '';

CREATE TABLE IF NOT EXISTS capture_tray (
  id               TEXT PRIMARY KEY,
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page             INTEGER NOT NULL,
  kind             TEXT NOT NULL,
  quote            TEXT NOT NULL DEFAULT '',
  bbox_json        TEXT DEFAULT NULL,
  image_rel        TEXT NOT NULL DEFAULT '',
  selected         INTEGER NOT NULL DEFAULT 1,
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tray_doc ON capture_tray(doc_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS ai_tasks (
  id               TEXT PRIMARY KEY,
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  owner_id         TEXT,
  lease_expires_at INTEGER,
  execution_mode   TEXT NOT NULL CHECK (execution_mode IN ('direct', 'mcp')),
  target_mode      TEXT NOT NULL,
  status           TEXT NOT NULL,
  prompt           TEXT NOT NULL,
  source_fp        TEXT NOT NULL,
  expires_at       INTEGER,
  snapshot_json    TEXT NOT NULL,
  anchor_page      INTEGER NOT NULL DEFAULT 0,
  anchor_bbox_json TEXT DEFAULT NULL,
  anchor_quote     TEXT NOT NULL DEFAULT '',
  result_text      TEXT NOT NULL DEFAULT '',
  result_note_id   TEXT NOT NULL DEFAULT '',
  error_msg        TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_doc_status ON ai_tasks(doc_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS ocr_pages (
  doc_id      TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page        INTEGER NOT NULL,
  fp          TEXT NOT NULL,
  lang        TEXT NOT NULL DEFAULT 'zh-Hans,en-US',
  text        TEXT NOT NULL DEFAULT '',
  blocks_json TEXT NOT NULL DEFAULT '[]',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (doc_id, page)
);

CREATE TABLE IF NOT EXISTS ocr_mirror_pending (
  doc_id         TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE,
  target_version INTEGER NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes_drafts (
  doc_id                TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE,
  draft_version         INTEGER NOT NULL DEFAULT 0,
  draft_text            TEXT DEFAULT NULL,
  base_my_notes_version TEXT NOT NULL DEFAULT '',
  draft_path            TEXT NOT NULL DEFAULT '',
  updated_at            TEXT NOT NULL
);
"""


def _apply_schema_3_1(conn: sqlite3.Connection) -> None:
    for stmt in SCHEMA_3_1_DDL.split(";"):
        sql = stmt.strip()
        if sql:
            conn.execute(sql)
    cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(annotations)").fetchall()}
    if "extra_json" not in cols:
        conn.execute("ALTER TABLE annotations ADD COLUMN extra_json TEXT NOT NULL DEFAULT '{}'")


SCHEMA_UPGRADES: list[tuple[str, Callable[[sqlite3.Connection], None]]] = [
    ("3.1", _apply_schema_3_1),
]


# ---------------------------------------------------------------------------
# Row <-> Dict serializers (pure, no I/O)
# ---------------------------------------------------------------------------


def _safe_json_loads(raw: Any, fallback: Any) -> Any:
    if raw is None or raw == "":
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


def _row_to_doc(row: sqlite3.Row, counts: dict[str, int] | None = None) -> dict[str, Any]:
    doc: dict[str, Any] = {
        "id": row["id"],
        "fp": row["fp"],
        "path": row["path"],
        "name": row["name"],
        "title": row["title"],
        "pages": int(row["pages"] or 0),
        "size": int(row["size"] or 0),
        "mtime": int(row["mtime"] or 0),
        "last_page": int(row["last_page"] or 1),
        "pdf_offset": int(row["pdf_offset"] or 0),
        "md_name": row["md_name"] or "",
        "doc_kind": str(row["doc_kind"] or "unknown"),
        "init_stage": str(row["init_stage"] or "L0"),
        "added_at": row["added_at"] or "",
        "opened_at": row["opened_at"] or "",
        "updated_at": row["updated_at"] or "",
        "counts": counts if counts is not None else {"highlights": 0, "areas": 0, "notes": 0, "questions": 0},
    }
    if row["meta_title"]:
        doc["meta_title"] = row["meta_title"]
    page_labels = _safe_json_loads(row["page_labels_json"], None)
    if page_labels is not None:
        doc["page_labels"] = page_labels
    return doc


def _row_to_annotation(row: sqlite3.Row) -> dict[str, Any]:
    rects = _safe_json_loads(row["rects_json"], [])
    if not isinstance(rects, list):
        rects = []
    item: dict[str, Any] = {}
    if "extra_json" in row.keys():
        extra = _safe_json_loads(row["extra_json"], {})
        if isinstance(extra, dict):
            for k, v in extra.items():
                if k not in _ANNOTATION_KNOWN_KEYS:
                    item[k] = v
    item.update({
        "id": row["id"],
        "kind": row["kind"],
        "page": int(row["page"] or 1),
        "color": row["color"] or "yellow",
        "quote": row["quote"] or "",
        "comment": row["comment"] or "",
        "rects": rects,
        "author": row["author"] or "user",
        "created_at": row["created_at"] or "",
        "updated_at": row["updated_at"] or "",
    })
    if row["prefix"]:
        item["prefix"] = row["prefix"]
    if row["suffix"]:
        item["suffix"] = row["suffix"]
    if row["anchor_fp"]:
        item["anchor_fp"] = row["anchor_fp"]
    if row["image"]:
        item["image"] = row["image"]
    if row["source_task_id"]:
        item["source_task_id"] = row["source_task_id"]
    if row["kind"] == "qa" or row["question"] or row["answer"] or row["answer_status"] or row["conversation_id"] or row["answered_at"]:
        item["question"] = row["question"] or ""
        item["answer"] = row["answer"] or ""
        item["answer_status"] = row["answer_status"] or ("pending" if row["kind"] == "qa" else "")
        item["conversation_id"] = row["conversation_id"] or ""
        item["answered_at"] = row["answered_at"] or ""
    return item


# ---------------------------------------------------------------------------
# Strictly Read-Only Connection & Queries (ZERO writes, ZERO mkdir, ZERO locks)
# ---------------------------------------------------------------------------


def connect_ro(db_path: Path) -> sqlite3.Connection | None:
    """Open `db_path` strictly read-only. Returns `None` if `db_path` does not exist."""
    if not db_path.is_file():
        return None
    uri = db_path.resolve().as_uri() + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def _has_table_ro(conn: sqlite3.Connection, table_name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table_name,),
    ).fetchone()
    return row is not None


def _read_meta_ro(conn: sqlite3.Connection, key: str) -> str | None:
    if not _has_table_ro(conn, "schema_meta"):
        return None
    row = conn.execute("SELECT value FROM schema_meta WHERE key = ?", (key,)).fetchone()
    return str(row["value"]) if row is not None else None


def check_schema_version_ro(conn: sqlite3.Connection) -> str | None:
    """Validate database schema version; raise PdfError on higher or unknown versions."""
    ver = _read_meta_ro(conn, "schema_version")
    if ver is None:
        return None
    parsed = _parse_version(ver)
    if parsed is None or parsed > _TARGET_VERSION_TUPLE:
        raise PdfError(
            f"Unsupported database schema version '{ver}' (supported up to {TARGET_SCHEMA_VERSION}). "
            "Please upgrade antigravity-pdf-reader before opening this library."
        )
    return ver


def is_migrated_ro(conn: sqlite3.Connection) -> bool:
    """Return True if the DB has a valid schema version and completed v2 migration."""
    ver = check_schema_version_ro(conn)
    if ver is None:
        return False
    return bool(_read_meta_ro(conn, "v2_migrated"))


def _counts_by_doc_ro(conn: sqlite3.Connection, doc_id: str | None = None) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    if doc_id is not None:
        rows = conn.execute(
            "SELECT doc_id, kind, COUNT(*) AS cnt FROM annotations WHERE doc_id = ? GROUP BY doc_id, kind",
            (doc_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT doc_id, kind, COUNT(*) AS cnt FROM annotations GROUP BY doc_id, kind"
        ).fetchall()
    for r in rows:
        did = str(r["doc_id"])
        bucket = out.setdefault(did, {"highlights": 0, "areas": 0, "notes": 0, "questions": 0})
        kind = str(r["kind"])
        cnt = int(r["cnt"] or 0)
        if kind == "highlight":
            bucket["highlights"] += cnt
        elif kind == "area":
            bucket["areas"] += cnt
        elif kind == "note":
            bucket["notes"] += cnt
        elif kind == "qa":
            bucket["questions"] += cnt
    return out


def load_library_ro(conn: sqlite3.Connection) -> dict[str, Any]:
    counts_map = _counts_by_doc_ro(conn)
    docs: dict[str, dict[str, Any]] = {}
    for row in conn.execute("SELECT * FROM documents").fetchall():
        did = str(row["id"])
        docs[did] = _row_to_doc(row, counts_map.get(did))
    forgotten: dict[str, dict[str, Any]] = {}
    for row in conn.execute("SELECT id, fp, md_name, pdf_offset FROM forgotten_documents").fetchall():
        forgotten[str(row["id"])] = {
            "fp": str(row["fp"] or ""),
            "md_name": row["md_name"],
            "pdf_offset": int(row["pdf_offset"] or 0),
        }
    return {"version": 1, "docs": docs, "forgotten": forgotten}


def get_doc_ro(conn: sqlite3.Connection, doc_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if row is None:
        return None
    counts_map = _counts_by_doc_ro(conn, doc_id)
    return _row_to_doc(row, counts_map.get(doc_id))


def load_items_ro(conn: sqlite3.Connection, doc_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM annotations WHERE doc_id = ? ORDER BY rowid ASC",
        (doc_id,),
    ).fetchall()
    return [_row_to_annotation(r) for r in rows]


def find_annotation_docs_ro(conn: sqlite3.Connection, note_id: str) -> list[str]:
    rows = conn.execute(
        "SELECT doc_id FROM annotations WHERE id = ? ORDER BY doc_id ASC",
        (note_id,),
    ).fetchall()
    return [str(r["doc_id"]) for r in rows]


def lib_sig_ro(conn: sqlite3.Connection) -> str:
    seq = _read_meta_ro(conn, "lib_version_seq") or "0"
    return f"db:{seq}"


def items_sig_ro(conn: sqlite3.Connection, doc_id: str) -> str:
    row = conn.execute(
        "SELECT items_version_seq FROM document_keys WHERE id = ?",
        (doc_id,),
    ).fetchone()
    if row is None:
        return "0:0"
    return f"db:{int(row['items_version_seq'] or 0)}"


def read_ocr_page_ro(conn: sqlite3.Connection, doc_id: str, page: int, fp: str | None = None) -> dict[str, Any]:
    row = conn.execute(
        "SELECT fp, text, blocks_json FROM ocr_pages WHERE doc_id = ? AND page = ?",
        (doc_id, int(page)),
    ).fetchone()
    if row is None:
        return {"blocks": [], "text": "", "cached": False}
    if fp and str(row["fp"] or "") != fp:
        return {"blocks": [], "text": "", "cached": False}
    blocks = _safe_json_loads(row["blocks_json"], [])
    if not isinstance(blocks, list):
        blocks = []
    return {"blocks": blocks, "text": str(row["text"] or ""), "cached": True}


def read_all_ocr_pages_ro(conn: sqlite3.Connection, doc_id: str) -> tuple[int, str, str, dict[str, dict[str, Any]]]:
    """Return `(ocr_version_seq, fp, lang, pages_dict)` for rebuilding `ocr_<doc_id>.json`."""
    key_row = conn.execute(
        "SELECT ocr_version_seq FROM document_keys WHERE id = ?",
        (doc_id,),
    ).fetchone()
    ver = int(key_row["ocr_version_seq"] or 0) if key_row is not None else 0
    rows = conn.execute(
        "SELECT page, fp, lang, text, blocks_json, updated_at FROM ocr_pages WHERE doc_id = ? ORDER BY page ASC",
        (doc_id,),
    ).fetchall()
    pages: dict[str, dict[str, Any]] = {}
    fp = ""
    lang = "zh-Hans,en-US"
    for r in rows:
        fp = str(r["fp"] or fp)
        lang = str(r["lang"] or lang)
        blocks = _safe_json_loads(r["blocks_json"], [])
        if not isinstance(blocks, list):
            blocks = []
        pages[str(int(r["page"]))] = {
            "text": str(r["text"] or ""),
            "blocks": blocks,
            "lang": str(r["lang"] or lang),
            "at": str(r["updated_at"] or ""),
        }
    return ver, fp, lang, pages


def list_pending_ocr_mirrors_ro(conn: sqlite3.Connection) -> list[tuple[str, int]]:
    rows = conn.execute(
        "SELECT doc_id, target_version FROM ocr_mirror_pending ORDER BY updated_at ASC"
    ).fetchall()
    return [(str(r["doc_id"]), int(r["target_version"] or 0)) for r in rows]


def _extract_snapshot_captures(snapshot_json: str) -> set[str]:
    refs: set[str] = set()
    snap = json.loads(snapshot_json)
    if not isinstance(snap, dict):
        raise ValueError("ai_tasks.snapshot_json must be a JSON object")
    items = snap.get("tray_items") or snap.get("captures") or snap.get("items") or []
    if not isinstance(items, list):
        raise ValueError("ai_tasks.snapshot_json items must be a list")
    for entry in items:
        if isinstance(entry, str):
            val = entry.strip()
            if val:
                refs.add(os.path.basename(val))
        elif isinstance(entry, dict):
            for key in ("image_rel", "image", "capture_path", "path"):
                val = entry.get(key)
                if isinstance(val, str) and val.strip():
                    refs.add(os.path.basename(val.strip()))
    for key in ("image_rel", "image", "capture_path"):
        val = snap.get(key)
        if isinstance(val, str) and val.strip():
            refs.add(os.path.basename(val.strip()))
    return refs


def list_referenced_captures_ro(conn: sqlite3.Connection) -> set[str]:
    """Return basenames of all captures referenced by annotations, tray, or non-terminal AI tasks."""
    refs: set[str] = set()
    for row in conn.execute("SELECT image FROM annotations WHERE image <> ''").fetchall():
        img = str(row["image"] or "").strip()
        if img:
            refs.add(os.path.basename(img))
    for row in conn.execute("SELECT image_rel FROM capture_tray WHERE image_rel <> ''").fetchall():
        img = str(row["image_rel"] or "").strip()
        if img:
            refs.add(os.path.basename(img))
    for row in conn.execute(
        "SELECT snapshot_json FROM ai_tasks WHERE status NOT IN (?, ?, ?)",
        ACTIVE_TASK_EXCLUDED_STATUSES,
    ).fetchall():
        raw_snap = str(row["snapshot_json"] or "").strip()
        if raw_snap:
            refs.update(_extract_snapshot_captures(raw_snap))
    return refs


# ---------------------------------------------------------------------------
# Read-Write Connection, Schema Upgrades & v2 -> v3 Lossless Migration
# ---------------------------------------------------------------------------


def connect_rw(db_path: Path) -> sqlite3.Connection:
    """Open `db_path` for read-write in WAL mode with manual transaction control."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def _bump_lib_version_tx(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT value FROM schema_meta WHERE key = 'lib_version_seq'").fetchone()
    cur = int(row["value"]) if row is not None and str(row["value"]).isdigit() else 0
    nxt = cur + 1
    conn.execute(
        "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('lib_version_seq', ?)",
        (str(nxt),),
    )
    return nxt


def _ensure_doc_key_tx(conn: sqlite3.Connection, doc_id: str) -> None:
    conn.execute("INSERT OR IGNORE INTO document_keys(id) VALUES (?)", (doc_id,))


def _bump_items_version_tx(conn: sqlite3.Connection, doc_id: str) -> int:
    _ensure_doc_key_tx(conn, doc_id)
    conn.execute(
        "UPDATE document_keys SET items_version_seq = items_version_seq + 1 WHERE id = ?",
        (doc_id,),
    )
    row = conn.execute("SELECT items_version_seq FROM document_keys WHERE id = ?", (doc_id,)).fetchone()
    return int(row["items_version_seq"] or 0) if row is not None else 0


def _bump_ocr_version_tx(conn: sqlite3.Connection, doc_id: str) -> int:
    _ensure_doc_key_tx(conn, doc_id)
    conn.execute(
        "UPDATE document_keys SET ocr_version_seq = ocr_version_seq + 1 WHERE id = ?",
        (doc_id,),
    )
    row = conn.execute("SELECT ocr_version_seq FROM document_keys WHERE id = ?", (doc_id,)).fetchone()
    return int(row["ocr_version_seq"] or 0) if row is not None else 0


def _upsert_doc_tx(conn: sqlite3.Connection, doc: dict[str, Any], now: str | None = None) -> None:
    ts = now or _local_iso()
    doc_id = str(doc["id"])
    _ensure_doc_key_tx(conn, doc_id)
    added_at = str(doc.get("added_at") or doc.get("opened_at") or ts)
    opened_at = str(doc.get("opened_at") or added_at)
    updated_at = str(doc.get("updated_at") or opened_at or added_at or ts)
    page_labels = doc.get("page_labels")
    page_labels_json = json.dumps(page_labels, ensure_ascii=False) if page_labels is not None else None
    conn.execute(
        """
        INSERT OR REPLACE INTO documents(
            id, fp, path, name, title, meta_title, pages, size, mtime,
            last_page, pdf_offset, page_labels_json, md_name, doc_kind, init_stage,
            added_at, opened_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            doc_id,
            str(doc.get("fp") or ""),
            str(doc.get("path") or ""),
            str(doc.get("name") or ""),
            str(doc.get("title") or ""),
            str(doc.get("meta_title") or ""),
            int(doc.get("pages") or 0),
            int(doc.get("size") or 0),
            int(doc.get("mtime") or 0),
            int(doc.get("last_page") or 1),
            int(doc.get("pdf_offset") or 0),
            page_labels_json,
            str(doc.get("md_name") or ""),
            str(doc.get("doc_kind") or "unknown"),
            str(doc.get("init_stage") or "L0"),
            added_at,
            opened_at,
            updated_at,
        ),
    )


def _annotation_params(doc_id: str, item: dict[str, Any], now: str | None = None) -> tuple[Any, ...]:
    ts = now or _local_iso()
    rects = item.get("rects")
    rects_json = json.dumps(rects if isinstance(rects, list) else [], ensure_ascii=False)
    extra = {k: v for k, v in item.items() if k not in _ANNOTATION_KNOWN_KEYS}
    extra_json = json.dumps(extra, ensure_ascii=False) if extra else "{}"
    created_at = str(item.get("created_at") or ts)
    updated_at = str(item.get("updated_at") or created_at)
    return (
        str(item["id"]),
        doc_id,
        str(item.get("kind") or "highlight"),
        int(item.get("page") or 1),
        str(item.get("color") or "yellow"),
        str(item.get("quote") or ""),
        str(item.get("prefix") or ""),
        str(item.get("suffix") or ""),
        str(item.get("comment") or ""),
        str(item.get("question") or ""),
        str(item.get("answer") or ""),
        str(item.get("conversation_id") or ""),
        str(item.get("answered_at") or ""),
        str(item.get("answer_status") or ""),
        rects_json,
        str(item.get("anchor_fp") or ""),
        str(item.get("image") or ""),
        str(item.get("author") or "user"),
        str(item.get("source_task_id") or ""),
        extra_json,
        created_at,
        updated_at,
    )


def _upsert_annotation_tx(conn: sqlite3.Connection, doc_id: str, item: dict[str, Any], now: str | None = None) -> None:
    _ensure_doc_key_tx(conn, doc_id)
    conn.execute(
        """
        INSERT INTO annotations(
            id, doc_id, kind, page, color, quote, prefix, suffix, comment,
            question, answer, conversation_id, answered_at, answer_status,
            rects_json, anchor_fp, image, author, source_task_id, extra_json,
            created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_id, id) DO UPDATE SET
            kind = excluded.kind,
            page = excluded.page,
            color = excluded.color,
            quote = excluded.quote,
            prefix = excluded.prefix,
            suffix = excluded.suffix,
            comment = excluded.comment,
            question = excluded.question,
            answer = excluded.answer,
            conversation_id = excluded.conversation_id,
            answered_at = excluded.answered_at,
            answer_status = excluded.answer_status,
            rects_json = excluded.rects_json,
            anchor_fp = excluded.anchor_fp,
            image = excluded.image,
            author = excluded.author,
            source_task_id = excluded.source_task_id,
            extra_json = excluded.extra_json,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at
        """,
        _annotation_params(doc_id, item, now=now),
    )


def _insert_annotation_tx(conn: sqlite3.Connection, doc_id: str, item: dict[str, Any], now: str | None = None) -> None:
    _ensure_doc_key_tx(conn, doc_id)
    try:
        conn.execute(
            """
            INSERT INTO annotations(
                id, doc_id, kind, page, color, quote, prefix, suffix, comment,
                question, answer, conversation_id, answered_at, answer_status,
                rects_json, anchor_fp, image, author, source_task_id, extra_json,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            _annotation_params(doc_id, item, now=now),
        )
    except sqlite3.IntegrityError as exc:
        raise PdfError(f"Annotation already exists: {item['id']}") from exc


def _legacy_file_sig(path: Path) -> str:
    try:
        st = path.stat()
        return f"{st.st_size}:{st.st_mtime_ns}"
    except OSError:
        return ""


def _snapshot_legacy_signatures(library_file: Path, docs_dir: Path) -> dict[str, Any]:
    docs_sigs: dict[str, str] = {}
    if docs_dir.is_dir():
        for p in sorted(docs_dir.glob("*.json")):
            if DOC_ID_RE.match(p.stem):
                sig = _legacy_file_sig(p)
                if sig:
                    docs_sigs[p.stem] = sig
    return {
        "library": _legacy_file_sig(library_file) if library_file.is_file() else None,
        "docs": docs_sigs,
    }


def check_legacy_writer_conflict_ro(
    conn: sqlite3.Connection,
    library_file: Path,
    docs_dir: Path,
) -> None:
    """Detect if a concurrent legacy v2 process modified legacy JSON files after SQLite migration."""
    raw_snap = _read_meta_ro(conn, "v2_legacy_snapshot")
    if not raw_snap:
        return
    snap = _safe_json_loads(raw_snap, None)
    if not isinstance(snap, dict):
        return
    expected_lib = snap.get("library")
    current_lib = _legacy_file_sig(library_file) if library_file.is_file() else None
    if current_lib is not None and current_lib != expected_lib:
        raise PdfError(
            "Concurrent legacy v2 write detected in library.json after SQLite migration. "
            "Close older antigravity-pdf-reader instances before continuing."
        )
    expected_docs = snap.get("docs") if isinstance(snap.get("docs"), dict) else {}
    if docs_dir.is_dir():
        for p in sorted(docs_dir.glob("*.json")):
            if not DOC_ID_RE.match(p.stem):
                continue
            cur_sig = _legacy_file_sig(p)
            if cur_sig and cur_sig != expected_docs.get(p.stem):
                raise PdfError(
                    f"Concurrent legacy v2 write detected in docs/{p.name} after SQLite migration. "
                    "Close older antigravity-pdf-reader instances before continuing."
                )


def _read_legacy_json(path: Path, skipped: list[dict[str, str]]) -> Any | None:
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        msg = f"{type(exc).__name__}: {exc}"
        print(f"[pdf-reader] Skipping unreadable legacy JSON {path}: {msg}", file=sys.stderr)
        skipped.append({"path": str(path), "error": msg})
        return None


def _import_v2_data_tx(
    conn: sqlite3.Connection,
    library_file: Path,
    docs_dir: Path,
    cache_dir: Path,
    now: str,
    ensure_locked: Callable[[Path], None] | None = None,
) -> list[dict[str, str]]:
    """Import legacy v2 JSON files into SQLite inside an active transaction (never deletes legacy files).

    Returns a list of skipped unreadable/corrupt files (`[{"path": ..., "error": ...}]`).
    """
    skipped: list[dict[str, str]] = []
    if library_file.is_file():
        if ensure_locked is not None:
            ensure_locked(library_file)
        raw_lib = _read_legacy_json(library_file, skipped)
        if isinstance(raw_lib, dict):
            raw_docs = raw_lib.get("docs")
            if isinstance(raw_docs, dict):
                for doc_id, doc in raw_docs.items():
                    if not isinstance(doc, dict):
                        continue
                    record = dict(doc)
                    record["id"] = str(record.get("id") or doc_id)
                    _upsert_doc_tx(conn, record, now=now)
            raw_forgotten = raw_lib.get("forgotten")
            if isinstance(raw_forgotten, dict):
                for doc_id, rec in raw_forgotten.items():
                    if not isinstance(rec, dict):
                        continue
                    did = str(doc_id)
                    _ensure_doc_key_tx(conn, did)
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO forgotten_documents(id, fp, md_name, pdf_offset)
                        VALUES (?, ?, ?, ?)
                        """,
                        (
                            did,
                            str(rec.get("fp") or ""),
                            rec.get("md_name"),
                            int(rec.get("pdf_offset") or 0),
                        ),
                    )

    if docs_dir.is_dir():
        for doc_path in sorted(docs_dir.glob("*.json")):
            doc_id = doc_path.stem
            if not DOC_ID_RE.match(doc_id):
                continue
            if ensure_locked is not None:
                ensure_locked(doc_path)
            raw_doc = _read_legacy_json(doc_path, skipped)
            items = raw_doc.get("items") if isinstance(raw_doc, dict) else None
            if not isinstance(items, list):
                continue
            _ensure_doc_key_tx(conn, doc_id)
            for item in items:
                if isinstance(item, dict) and item.get("id"):
                    _upsert_annotation_tx(conn, doc_id, item, now=now)
            if items:
                conn.execute(
                    "UPDATE document_keys SET items_version_seq = MAX(items_version_seq, 1) WHERE id = ?",
                    (doc_id,),
                )

    if cache_dir.is_dir():
        for ocr_path in sorted(cache_dir.glob("ocr_*.json")):
            doc_id = ocr_path.stem[4:]
            if not DOC_ID_RE.match(doc_id):
                continue
            if ensure_locked is not None:
                ensure_locked(ocr_path)
            raw_ocr = _read_legacy_json(ocr_path, skipped)
            if not isinstance(raw_ocr, dict):
                continue
            pages = raw_ocr.get("pages")
            if not isinstance(pages, dict):
                continue
            fp = str(raw_ocr.get("fp") or "")
            default_lang = str(raw_ocr.get("lang") or "zh-Hans,en-US")
            default_updated = str(raw_ocr.get("updated_at") or now)
            _ensure_doc_key_tx(conn, doc_id)
            imported_any = False
            for page_key, entry in pages.items():
                if not isinstance(entry, dict):
                    continue
                try:
                    page_num = int(page_key)
                except (TypeError, ValueError):
                    continue
                if page_num < 1:
                    continue
                blocks = entry.get("blocks") if isinstance(entry.get("blocks"), list) else []
                conn.execute(
                    """
                    INSERT OR REPLACE INTO ocr_pages(doc_id, page, fp, lang, text, blocks_json, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        doc_id,
                        page_num,
                        fp,
                        str(entry.get("lang") or default_lang),
                        str(entry.get("text") or ""),
                        json.dumps(blocks, ensure_ascii=False),
                        str(entry.get("at") or default_updated),
                    ),
                )
                imported_any = True
            if imported_any:
                conn.execute(
                    "UPDATE document_keys SET ocr_version_seq = MAX(ocr_version_seq, 1) WHERE id = ?",
                    (doc_id,),
                )
    return skipped


def migrate_v2_if_needed(
    conn: sqlite3.Connection,
    library_file: Path,
    docs_dir: Path,
    cache_dir: Path,
    legacy_lock_factory: Callable[[Path], Any] | None = None,
) -> bool:
    """Ensure schema is upgraded to TARGET_SCHEMA_VERSION and v2 JSON data is migrated exactly once.

    Holds legacy file locks (library, docs, and OCR cache files) from before reading through
    the SQLite commit so concurrent legacy edits cannot be lost during migration.
    Returns True if migration ran in this call, False if already migrated.
    """
    ver = check_schema_version_ro(conn)
    if ver == TARGET_SCHEMA_VERSION and _read_meta_ro(conn, "v2_migrated"):
        return False

    with contextlib.ExitStack() as stack:
        locked_paths: set[Path] = set()

        def _ensure_locked(path: Path) -> None:
            if legacy_lock_factory is None:
                return
            key = path.resolve()
            if key not in locked_paths:
                stack.enter_context(legacy_lock_factory(path))
                locked_paths.add(key)

        if legacy_lock_factory is not None:
            if library_file.is_file():
                _ensure_locked(library_file)
            if docs_dir.is_dir():
                for doc_path in sorted(docs_dir.glob("*.json")):
                    if DOC_ID_RE.match(doc_path.stem):
                        _ensure_locked(doc_path)
            if cache_dir.is_dir():
                for ocr_path in sorted(cache_dir.glob("ocr_*.json")):
                    if DOC_ID_RE.match(ocr_path.stem[4:]):
                        _ensure_locked(ocr_path)

        migrated_now = False
        conn.execute("BEGIN IMMEDIATE")
        try:
            cur_ver = check_schema_version_ro(conn)
            cur_tuple = _parse_version(cur_ver) if cur_ver is not None else None
            for step_ver, apply_fn in SCHEMA_UPGRADES:
                step_tuple = _parse_version(step_ver)
                if cur_tuple is None or (step_tuple is not None and step_tuple > cur_tuple):
                    apply_fn(conn)
                    conn.execute(
                        "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('schema_version', ?)",
                        (step_ver,),
                    )
                    cur_tuple = step_tuple

            if not _read_meta_ro(conn, "v2_migrated"):
                now = _local_iso()
                skipped = _import_v2_data_tx(
                    conn,
                    library_file,
                    docs_dir,
                    cache_dir,
                    now,
                    ensure_locked=_ensure_locked if legacy_lock_factory is not None else None,
                )
                if skipped:
                    conn.execute(
                        "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('v2_migration_warnings', ?)",
                        (json.dumps(skipped, ensure_ascii=False),),
                    )
                legacy_snap = _snapshot_legacy_signatures(library_file, docs_dir)
                conn.execute(
                    "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('v2_legacy_snapshot', ?)",
                    (json.dumps(legacy_snap, ensure_ascii=False),),
                )
                conn.execute(
                    "INSERT OR IGNORE INTO schema_meta(key, value) VALUES ('lib_version_seq', '1')"
                )
                conn.execute(
                    "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('v2_migrated', ?)",
                    (now,),
                )
                migrated_now = True
            conn.execute("COMMIT")
            return migrated_now
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise


# ---------------------------------------------------------------------------
# Transactional Write Operations
# ---------------------------------------------------------------------------


def save_library_rw(conn: sqlite3.Connection, lib: dict[str, Any]) -> int:
    """Replace active documents and forgotten map atomically (backward-compat for `save_library`)."""
    now = _local_iso()
    docs = lib.get("docs") if isinstance(lib.get("docs"), dict) else {}
    forgotten = lib.get("forgotten") if isinstance(lib.get("forgotten"), dict) else {}
    conn.execute("BEGIN IMMEDIATE")
    try:
        conn.execute("DELETE FROM documents")
        conn.execute("DELETE FROM forgotten_documents")
        for doc_id, doc in docs.items():
            if not isinstance(doc, dict):
                continue
            record = dict(doc)
            record["id"] = str(record.get("id") or doc_id)
            _upsert_doc_tx(conn, record, now=now)
        for doc_id, rec in forgotten.items():
            if not isinstance(rec, dict):
                continue
            did = str(doc_id)
            _ensure_doc_key_tx(conn, did)
            conn.execute(
                "INSERT OR REPLACE INTO forgotten_documents(id, fp, md_name, pdf_offset) VALUES (?, ?, ?, ?)",
                (did, str(rec.get("fp") or ""), rec.get("md_name"), int(rec.get("pdf_offset") or 0)),
            )
        seq = _bump_lib_version_tx(conn)
        conn.execute("COMMIT")
        return seq
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def save_items_rw(conn: sqlite3.Connection, doc_id: str, items: list[dict[str, Any]]) -> int:
    """Replace all annotations for `doc_id` atomically."""
    now = _local_iso()
    conn.execute("BEGIN IMMEDIATE")
    try:
        _ensure_doc_key_tx(conn, doc_id)
        conn.execute("DELETE FROM annotations WHERE doc_id = ?", (doc_id,))
        for item in items:
            if isinstance(item, dict) and item.get("id"):
                _upsert_annotation_tx(conn, doc_id, item, now=now)
        ver = _bump_items_version_tx(conn, doc_id)
        _bump_lib_version_tx(conn)
        conn.execute("COMMIT")
        return ver
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def insert_annotation_rw(conn: sqlite3.Connection, doc_id: str, item: dict[str, Any]) -> int:
    """Insert a new annotation row atomically, rejecting duplicate `(doc_id, id)`."""
    now = _local_iso()
    conn.execute("BEGIN IMMEDIATE")
    try:
        _insert_annotation_tx(conn, doc_id, item, now=now)
        ver = _bump_items_version_tx(conn, doc_id)
        _bump_lib_version_tx(conn)
        conn.execute("COMMIT")
        return ver
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def upsert_annotation_rw(conn: sqlite3.Connection, doc_id: str, item: dict[str, Any]) -> int:
    """Insert or update a single annotation row in place atomically."""
    now = _local_iso()
    conn.execute("BEGIN IMMEDIATE")
    try:
        _upsert_annotation_tx(conn, doc_id, item, now=now)
        ver = _bump_items_version_tx(conn, doc_id)
        _bump_lib_version_tx(conn)
        conn.execute("COMMIT")
        return ver
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def delete_annotation_rw(conn: sqlite3.Connection, doc_id: str, item_id: str) -> tuple[dict[str, Any] | None, int]:
    """Delete one annotation row and return `(deleted_item_or_None, remaining_count)`."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        row = conn.execute(
            "SELECT * FROM annotations WHERE doc_id = ? AND id = ?",
            (doc_id, item_id),
        ).fetchone()
        if row is None:
            conn.execute("COMMIT")
            return None, -1
        gone = _row_to_annotation(row)
        conn.execute("DELETE FROM annotations WHERE doc_id = ? AND id = ?", (doc_id, item_id))
        rem_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM annotations WHERE doc_id = ?",
            (doc_id,),
        ).fetchone()
        remaining = int(rem_row["cnt"] or 0) if rem_row is not None else 0
        _bump_items_version_tx(conn, doc_id)
        _bump_lib_version_tx(conn)
        conn.execute("COMMIT")
        return gone, remaining
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def save_ocr_pages_rw(
    conn: sqlite3.Connection,
    doc_id: str,
    fp: str,
    lang: str,
    pages: dict[int, dict[str, Any]],
) -> int:
    """Persist OCR pages and mark `ocr_mirror_pending` in one transaction; returns new `ocr_version_seq`."""
    now = _local_iso()
    conn.execute("BEGIN IMMEDIATE")
    try:
        _ensure_doc_key_tx(conn, doc_id)
        conn.execute("DELETE FROM ocr_pages WHERE doc_id = ? AND fp <> ?", (doc_id, fp))
        for pno, entry in pages.items():
            blocks = entry.get("blocks") if isinstance(entry.get("blocks"), list) else []
            conn.execute(
                """
                INSERT OR REPLACE INTO ocr_pages(doc_id, page, fp, lang, text, blocks_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    doc_id,
                    int(pno),
                    fp,
                    str(entry.get("lang") or lang),
                    str(entry.get("text") or ""),
                    json.dumps(blocks, ensure_ascii=False),
                    str(entry.get("at") or now),
                ),
            )
        new_ver = _bump_ocr_version_tx(conn, doc_id)
        conn.execute(
            """
            INSERT OR REPLACE INTO ocr_mirror_pending(doc_id, target_version, updated_at)
            VALUES (?, ?, ?)
            """,
            (doc_id, new_ver, now),
        )
        conn.execute("COMMIT")
        return new_ver
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def clear_ocr_mirror_pending_rw(conn: sqlite3.Connection, doc_id: str, synced_version: int) -> None:
    """Clear pending OCR mirror marker only if no newer OCR write superseded `synced_version`."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        conn.execute(
            "DELETE FROM ocr_mirror_pending WHERE doc_id = ? AND target_version <= ?",
            (doc_id, int(synced_version)),
        )
        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
