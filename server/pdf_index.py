"""Resumable local PDF text index. The reader schedules one bounded batch at a time."""

from __future__ import annotations

import os
import secrets
import sys
from contextlib import contextmanager

import pdf_db
import pdf_layout
import pdf_store
from pdf_db import PdfError

VERSION = 1
BATCH = 8
LOW_TEXT_THRESHOLD = 40
CHANGED = "Document changed. Reopen the PDF."
STALE = "Index job changed in another window. Refresh the index."
_RUNNING_TEMPLATES: dict[int, set[tuple[str, str]]] = {}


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


def _check(job, params):
    if not job or params.get("token") != job["token"] or params.get("next_page") != job["next_page"]:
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


def _summary(conn, scope):
    job = _job(conn, scope)
    counts = dict(conn.execute("""SELECT status, count(*) FROM index_pages
        WHERE doc_id=? AND fp=? AND version=? GROUP BY status""", (*scope, VERSION)))
    ocr_pages = {
        int(r["page"])
        for r in conn.execute("SELECT page, text FROM ocr_pages WHERE doc_id=? AND fp=?", scope)
        if str(r["text"] or "").strip()
    }
    indexed_pages = []
    low_text_pages = []
    for row in conn.execute(
        "SELECT page, text, status FROM index_pages WHERE doc_id=? AND fp=? AND version=? ORDER BY page",
        (*scope, VERSION),
    ):
        pno = int(row["page"])
        indexed_pages.append(pno)
        if row["status"] == "text" and pno not in ocr_pages:
            compact_len = len("".join(str(row["text"] or "").split()))
            if compact_len < LOW_TEXT_THRESHOLD:
                low_text_pages.append(pno)
    return {
        "ok": True,
        "indexed": sum(counts.values()),
        "failed": counts.get("failed", 0),
        "empty": counts.get("empty", 0),
        "low_text": len(low_text_pages),
        "low_text_pages": low_text_pages[:200],
        "ocr_done": len(ocr_pages),
        "ranges": _compress_ranges(indexed_pages),
        "job": {k: job[k] for k in ("token", "first_page", "last_page", "next_page", "status") if k in job},
    }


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
        _RUNNING_TEMPLATES[pdf_key] = pdf_layout.detect_running_templates(pdf)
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
                    conn.execute("UPDATE index_jobs SET next_page=?,status=? WHERE doc_id=? AND fp=?",
                                 (page + 1, job["status"], *scope))
        finally:
            _RUNNING_TEMPLATES.pop(pdf_key, None)
    with _transaction(conn, scope):
        if _job(conn, scope) != job:
            raise PdfError(STALE)
        return {**_summary(conn, scope), "signature": signature}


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
        # Ensure the OCR'd page also has an `index_pages` row so graph/init flows can read it immediately.
        with _transaction(conn, scope):
            has_row = conn.execute(
                "SELECT 1 FROM index_pages WHERE doc_id=? AND fp=? AND page=? AND version=?",
                (*scope, page, VERSION),
            ).fetchone() is not None
        if not has_row:
            with pdf_layout.open_fitz(path) as pdf:
                text, status = _read_page(pdf, page)
            with _transaction(conn, scope, write=True):
                if _signature(path) != signature:
                    raise PdfError(CHANGED)
                conn.execute(
                    "INSERT OR IGNORE INTO index_pages(doc_id,fp,version,page,text,status) VALUES (?,?,?,?,?,?)",
                    (*scope, VERSION, page, text, status),
                )
        return {
            "ok": True,
            "recognized": bool(result["pages"][page]["text"].strip()),
            "cached": page in (result.get("cached_skipped") or ()),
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
            if (params.get("signature") != signature or params.get("token") != job.get("token")
                    or params.get("next_page") != job.get("next_page")):
                raise PdfError(STALE)
            if not job:
                raise PdfError(STALE)
            return _pages(conn, scope, params, job["total"])
        if op == "start":
            if params.get("token") != job.get("token") or params.get("next_page") != job.get("next_page"):
                raise PdfError(STALE)
            first, last = _range(params, total)
            conn.execute("""INSERT OR REPLACE INTO index_jobs
                (doc_id,fp,version,token,status,first_page,last_page,next_page,signature,total)
                VALUES (?,?,?,?,'running',?,?,?,?,?)""",
                         (*scope, VERSION, secrets.token_hex(16), first, last, first, signature, total))
        elif op in ("pause", "resume"):
            if job.get("status") == "done" or not job or params.get("token") != job["token"]:
                raise PdfError(STALE)
            if op == "resume":
                _check(job, params)
            conn.execute("""UPDATE index_jobs SET token=?,status=?,signature=? WHERE doc_id=? AND fp=?""",
                         (secrets.token_hex(16), "paused" if op == "pause" else "running", signature, *scope))
        else:
            raise PdfError("Unknown indexing operation.")
        return {**_summary(conn, scope), "signature": signature}
