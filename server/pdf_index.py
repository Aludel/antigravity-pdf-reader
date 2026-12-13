"""Resumable local PDF text index. The reader schedules one bounded batch at a time."""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import sys
from contextlib import contextmanager
from functools import lru_cache

import pdf_db
import pdf_layout
import pdf_store
from pdf_db import PdfError

VERSION = 1
BATCH = 8
LOW_TEXT_THRESHOLD = 40
HAS_SUFFICIENT_TEXT = re.compile(rf'^(?:\s*\S){{{LOW_TEXT_THRESHOLD}}}')
CHANGED = "Document changed. Reopen the PDF."
STALE = "Index job changed in another window. Refresh the index."
_RUNNING_TEMPLATES: dict[int, frozenset[tuple[str, str]]] = {}


def _signature(path):
    st = os.stat(path)
    return f"{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}:{st.st_ctime_ns}"


@contextmanager
def _transaction(conn, scope, write=False):
    conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
    try:
        if not conn.execute("SELECT 1 FROM documents WHERE id=? AND fp=?", scope).fetchone():
            raise PdfError(CHANGED)
        yield
        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def _job(conn, scope):
    row = conn.execute("SELECT * FROM index_jobs WHERE doc_id=? AND fp=? AND version=?",
                       (*scope, VERSION)).fetchone()
    return dict(row) if row else {}


def _public_token(job):
    # Reject cursor/consent tokens captured by a window before the scope
    # protocol upgrade. Older clients can still use a freshly loaded status.
    token = job.get("token")
    return hashlib.sha256(("reader-index-v2:" + token).encode("ascii")).hexdigest() if token else None


def _check(job, params):
    if not job or params.get("token") != _public_token(job) or params.get("next_page") != job["next_page"]:
        raise PdfError(STALE)


def _range(params, total):
    first, last = params.get("first", 1), params.get("last", total)
    if type(first) is not int or type(last) is not int or not 1 <= first <= last <= total:
        raise PdfError("Invalid PDF page range.")
    return first, last


def _compress_ranges(pages):
    ranges = []
    for page in pages:
        if ranges and ranges[-1][1] + 1 == page:
            ranges[-1][1] = page
        else:
            ranges.append([page, page])
    return ranges


def _indexed_pages(conn, scope):
    return [int(row[0]) for row in conn.execute(
        "SELECT page FROM index_pages WHERE doc_id=? AND fp=? AND version=? ORDER BY page",
        (*scope, VERSION),
    )]


def _index_scope(conn, scope, job, ranges):
    if not job:
        return None
    ocr = conn.execute("SELECT ocr_version_seq FROM document_keys WHERE id=?", (scope[0],)).fetchone()[0]
    state = [_public_token(job), job["next_page"], int(ocr), ranges]
    return hashlib.sha256(json.dumps(state, separators=(",", ":")).encode("ascii")).hexdigest()


def _summary(conn, scope, *, diagnostics=True):
    job = _job(conn, scope)
    counts = dict(conn.execute("""SELECT status, count(*) FROM index_pages
        WHERE doc_id=? AND fp=? AND version=? GROUP BY status""", (*scope, VERSION)))
    ranges = _compress_ranges(_indexed_pages(conn, scope))
    result = {
        "ok": True,
        "indexed": sum(counts.values()),
        "failed": counts.get("failed", 0),
        "empty": counts.get("empty", 0),
        "ranges": ranges,
        "index_scope": _index_scope(conn, scope, job, ranges),
        "job": {**{k: job[k] for k in ("first_page", "last_page", "next_page", "status") if k in job},
                **({"token": _public_token(job)} if job else {})},
    }
    # Progress only needs counters/page numbers. Reading all prior text on
    # every eight-page advance would turn indexing a long book quadratic.
    if diagnostics:
        ocr_pages = {
            int(r["page"])
            for r in conn.execute("SELECT page, text FROM ocr_pages WHERE doc_id=? AND fp=?", scope)
            if str(r["text"] or "").strip()
        }
        low_text = 0
        low_text_pages = []
        for row in conn.execute(
            "SELECT page, text FROM index_pages WHERE doc_id=? AND fp=? AND version=? AND status='text' ORDER BY page",
            (*scope, VERSION),
        ):
            pno = int(row["page"])
            if pno not in ocr_pages and not HAS_SUFFICIENT_TEXT.match(row["text"]):
                low_text += 1
                if len(low_text_pages) < 200:
                    low_text_pages.append(pno)
        result.update(low_text=low_text, low_text_pages=low_text_pages, ocr_done=len(ocr_pages))
    return result


def _outline(pdf, doc=None):
    # Use only internal destinations and omit duplicate starts.
    try:
        entries = pdf.get_toc(simple=True) or []
    except Exception:
        # Corrupt optional bookmarks must not prevent indexing a readable PDF.
        return []
    starts = {}
    for entry in entries:
        if not isinstance(entry, (list, tuple)) or len(entry) != 3:
            continue
        depth, title, page = entry
        if (type(page) is int and 1 <= page <= len(pdf) and type(depth) is int and 1 <= depth <= 2
                and isinstance(title, str) and title.strip()):
            starts.setdefault(page, title.strip()[:120])
    offset = pdf_store.get_pdf_offset(doc) if doc else 0
    out = []
    for p in sorted(starts):
        entry = {"page": p, "title": starts[p]}
        if offset != 0:
            entry["book_page"] = pdf_store.format_book_page(p, doc)
        out.append(entry)
    return out


@lru_cache(maxsize=4)
def _sample_templates(path, signature):
    """Sample optional running headers once per file identity, not once per batch."""
    try:
        with pdf_layout.open_fitz(path) as pdf:
            return frozenset(pdf_layout.detect_running_templates(pdf, max_sample=BATCH))
    except (RuntimeError, ValueError, IndexError):
        # An unreadable sample elsewhere must not block this range, or bypass
        # _read_page's per-page failure accounting if it is in the range.
        return frozenset()


def _read_page(pdf, page):
    try:
        templates = _RUNNING_TEMPLATES.get(id(pdf))
        text = pdf_layout.extract_clean_page(pdf, page, running_templates=templates, clean_layout=True).strip()
    except (RuntimeError, ValueError, IndexError):
        return "", "failed"
    if len(text) > 500_000:
        return "", "failed"
    return text, "text" if any(c.isalpha() for c in text) else "empty"


def _advance(conn, doc, scope, params, signature):
    job = _job(conn, scope)
    _check(job, params)
    if job["status"] != "running" or job["signature"] != signature:
        raise PdfError(STALE)
    start = job["next_page"]
    with pdf_layout.open_fitz(doc["path"]) as pdf:
        pdf_key = id(pdf)
        _RUNNING_TEMPLATES[pdf_key] = _sample_templates(doc["path"], signature)
        try:
            for page in range(start, min(start + BATCH, job["last_page"] + 1)):
                # PDF work stays outside the write lock. A paused or superseded batch
                # cannot publish even one stale page or advance another job's cursor.
                text, status = _read_page(pdf, page)
                with _transaction(conn, scope, write=True):
                    live = _job(conn, scope)
                    if live != job or _signature(doc["path"]) != signature:
                        raise PdfError(STALE)
                    conn.execute("""INSERT OR REPLACE INTO index_pages(doc_id,fp,version,page,text,status)
                        VALUES (?,?,?,?,?,?)""", (*scope, VERSION, page, text, status))
                    job["next_page"] = page + 1
                    if page == job["last_page"]:
                        job["status"] = "done"
                        # Never authorize a finished page set with a working
                        # cursor that may have seen only a subset of those pages.
                        job["token"] = secrets.token_hex(16)
                    conn.execute("UPDATE index_jobs SET next_page=?,status=?,token=? WHERE doc_id=? AND fp=?",
                                 (page + 1, job["status"], job["token"], *scope))
        finally:
            _RUNNING_TEMPLATES.pop(pdf_key, None)
    with _transaction(conn, scope):
        if _job(conn, scope) != job:
            raise PdfError(STALE)
        return {**_summary(conn, scope, diagnostics=job["status"] == "done"), "signature": signature}


def _pages(conn, scope, params, total):
    first, last = _range(params, total)
    pages = []
    # OCR is joined at read time, so re-recognition never leaves stale blocks in this cache.
    rows = conn.execute("""SELECT page,text,status FROM index_pages
        WHERE doc_id=? AND fp=? AND version=? AND page BETWEEN ? AND ? ORDER BY page LIMIT 16""",
                        (*scope, VERSION, first, last))
    size = 0
    for row in rows:
        ocr = pdf_db.read_ocr_page_ro(conn, scope[0], row["page"], scope[1])
        pages.append({**dict(row), "ocr": ocr})
        size += len(row["text"]) + len(ocr["text"])
        if size >= 300_000:
            break
    return {"ok": True, "pages": pages}


def _has_index_page(conn, scope, page):
    return conn.execute(
        "SELECT 1 FROM index_pages WHERE doc_id=? AND fp=? AND page=? AND version=?",
        (*scope, page, VERSION),
    ).fetchone() is not None


def request(conn, doc, params):
    scope = doc["id"], doc["fp"]
    op = params.get("op")
    path = doc["path"]
    signature = _signature(path)
    if op == "ocr":
        import pdf_ocr_mac
        page = params.get("page")
        lang = str(params.get("lang") or "zh-Hans,en-US")
        force = params.get("force") is True
        if type(page) is not int or page < 1:
            raise PdfError("Choose a valid PDF page number for OCR.")
        with pdf_layout.open_fitz(path) as pdf:
            total = len(pdf)
            if page > total:
                raise PdfError(f"Page number out of range: this PDF has {total} pages.")
        result = pdf_ocr_mac.ocr_pages(doc, [page], lang=lang, force=force)
        # Ensure the OCR'd page is available immediately, with a matching
        # cursor even when OCR ran before the first indexing job.
        with _transaction(conn, scope):
            has_row = _has_index_page(conn, scope, page)
        if not has_row:
            with pdf_layout.open_fitz(path) as pdf:
                pdf_key = id(pdf)
                _RUNNING_TEMPLATES[pdf_key] = _sample_templates(path, signature)
                try:
                    text, status = _read_page(pdf, page)
                finally:
                    _RUNNING_TEMPLATES.pop(pdf_key, None)
        with _transaction(conn, scope, write=True):
            if _signature(path) != signature:
                raise PdfError(CHANGED)
            if has_row:
                if not _has_index_page(conn, scope, page):
                    raise PdfError(STALE)
                inserted = False
            else:
                inserted = conn.execute(
                    "INSERT OR IGNORE INTO index_pages(doc_id,fp,version,page,text,status) VALUES (?,?,?,?,?,?)",
                    (*scope, VERSION, page, text, status),
                ).rowcount == 1
            job = _job(conn, scope)
            if not job:
                conn.execute("""INSERT OR REPLACE INTO index_jobs
                    (doc_id,fp,version,token,status,first_page,last_page,next_page,signature,total)
                    VALUES (?,?,?,?,'done',?,?,?,?,?)""",
                             (*scope, VERSION, secrets.token_hex(16), page, page, page + 1, signature, total))
            elif inserted and job["status"] != "running":
                # A stale reader may only submit the old job token, without
                # an exact scope snapshot. Invalidate it atomically with the
                # coverage change. A running job already blocks new graph
                # launches; keeping its token intact preserves active indexing.
                conn.execute("UPDATE index_jobs SET token=? WHERE doc_id=? AND fp=? AND version=?",
                             (secrets.token_hex(16), *scope, VERSION))
        return {
            "ok": True,
            "recognized": bool(result["pages"][page]["text"].strip()),
            "cached": page in (result.get("cached_skipped") or ()),
            "index_changed": inserted or not job,
        }
    if op == "advance":
        return _advance(conn, doc, scope, params, signature)
    if op in ("status", "start", "resume"):
        if pdf_store.fingerprint(path) != doc["fp"]:
            raise PdfError(CHANGED)
        with pdf_layout.open_fitz(path) as pdf:
            total = len(pdf)
            chapters = _outline(pdf, doc) if op == "status" else []
        if signature != _signature(path):
            raise PdfError(CHANGED)
    with _transaction(conn, scope, write=op not in ("status", "pages")):
        job = _job(conn, scope)
        if op == "status":
            reviews = conn.execute("SELECT candidate,node_id FROM index_reviews WHERE doc_id=? AND fp=?", scope)
            return {**_summary(conn, scope), "total": total, "chapters": chapters,
                    "reviews": dict(reviews), "signature": signature, "can_ocr": sys.platform == "darwin"}
        if op == "pages":
            if (params.get("signature") != signature or params.get("token") != _public_token(job)
                    or params.get("next_page") != job.get("next_page")):
                raise PdfError(STALE)
            if not job:
                raise PdfError(STALE)
            if "index_scope" in params:
                ranges = _compress_ranges(_indexed_pages(conn, scope))
                if params["index_scope"] != _index_scope(conn, scope, job, ranges):
                    raise PdfError(STALE)
            return _pages(conn, scope, params, job["total"])
        if op == "start":
            if params.get("token") != _public_token(job) or params.get("next_page") != job.get("next_page"):
                raise PdfError(STALE)
            first, last = _range(params, total)
            conn.execute("""INSERT OR REPLACE INTO index_jobs
                (doc_id,fp,version,token,status,first_page,last_page,next_page,signature,total)
                VALUES (?,?,?,?,'running',?,?,?,?,?)""",
                         (*scope, VERSION, secrets.token_hex(16), first, last, first, signature, total))
        elif op in ("pause", "resume"):
            if job.get("status") == "done" or not job or params.get("token") != _public_token(job):
                raise PdfError(STALE)
            if op == "resume":
                _check(job, params)
            conn.execute("""UPDATE index_jobs SET token=?,status=?,signature=? WHERE doc_id=? AND fp=?""",
                         (secrets.token_hex(16), "paused" if op == "pause" else "running", signature, *scope))
        else:
            raise PdfError("Unknown indexing operation.")
        return {**_summary(conn, scope, diagnostics=op == "pause"), "signature": signature}
