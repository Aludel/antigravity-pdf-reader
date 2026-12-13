"""Ephemeral, one-way Agent replies. No prompts, transcripts, notes or model calls."""
from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import re
import secrets
import time

import pdf_store
from pdf_db import PdfError


TTL = 15 * 60
LEASE = 90
MAX_ANSWER = 20_000
_UNAVAILABLE = "Reply unavailable. Check the instruction, PDF and expiry in the reader."
_TABLE = """CREATE TABLE IF NOT EXISTS reader_chat_turns (
    digest TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL,
    doc_id TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
    fp TEXT NOT NULL, expires INTEGER NOT NULL, lease INTEGER NOT NULL, receipt BLOB, ciphertext BLOB
)"""


def _exists(conn):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reader_chat_turns'").fetchone()


def revoke_document(conn, doc_id):
    # Metadata writes REPLACE documents; only an edition change or explicit
    # forget should revoke a live turn. Reference the stable document_keys row.
    if _exists(conn):
        conn.execute("DELETE FROM reader_chat_turns WHERE doc_id=?", (doc_id,))


def cleanup_expired():
    """Avoid opening a writer or migrating an unused notes folder to sweep."""
    conn = pdf_store._open_ro()
    if conn is None:
        return
    now = int(time.time())
    with contextlib.closing(conn):
        if not _exists(conn) or not conn.execute(
                "SELECT 1 FROM reader_chat_turns WHERE lease<=? LIMIT 1", (now,)).fetchone():
            return
    with contextlib.closing(pdf_store._open_rw()) as conn, conn:
        conn.execute("DELETE FROM reader_chat_turns WHERE lease<=?", (now,))


def _digest(token):
    if not isinstance(token, str) or not re.fullmatch("rc_[0-9a-f]{64}", token):
        raise PdfError(_UNAVAILABLE)
    return hashlib.sha256(token.encode()).hexdigest()


def _sealer(token):
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except (ImportError, OSError) as exc:
        raise PdfError("Update the PDF Reader and MCP dependencies to receive replies.") from exc
    return AESGCM(hmac.digest(token.encode(), b"reader-chat:seal:v1", "sha256"))


def _binding(row):
    return json.dumps([row[k] for k in ("digest", "owner", "doc_id", "fp", "expires")]).encode()


class _Closed(PdfError):
    """A terminal condition; don't poll a revoked/expired turn for 15 minutes."""


def _verify(conn, doc, fp):
    book = conn.execute("SELECT path,fp FROM documents WHERE id=? AND fp=?", (doc, fp)).fetchone()
    try:
        if book and pdf_store._verified_book(book):
            return
    except OSError:
        pass
    raise _Closed(_UNAVAILABLE)


def _turn(conn, digest, now):
    if _exists(conn):
        row = conn.execute("SELECT * FROM reader_chat_turns WHERE digest=? AND lease>?", (digest, now)).fetchone()
        if row:
            return row
    raise _Closed(_UNAVAILABLE)


def reply(token, answer):
    """MCP has only a one-turn write capability. Never return the answer or owner."""
    digest = _digest(token)
    if (not isinstance(answer, str) or not 0 < len(answer) <= MAX_ANSWER or not answer.strip()
            or re.search(r"rc_[0-9a-f]{64}|[\ud800-\udfff]", answer)):
        raise PdfError("Use 1–20000 characters of answer text without reply tokens.")
    # An arbitrary well-formed token must not initialize a new notes directory
    # or take the writer lock. Recheck inside the transaction against cancellation.
    conn = pdf_store._open_ro()
    if conn is None:
        raise PdfError(_UNAVAILABLE)
    with contextlib.closing(conn):
        _turn(conn, digest, int(time.time()))
    raw = answer.encode()
    receipt = hmac.digest(token.encode(), b"reader-chat:answer:v1:" + raw, "sha256")
    with contextlib.closing(pdf_store._open_rw()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _turn(conn, digest, int(time.time()))
        _verify(conn, row["doc_id"], row["fp"])
        if row["lease"] <= time.time():
            raise PdfError(_UNAVAILABLE)
        if row["receipt"] is not None:
            if not hmac.compare_digest(receipt, row["receipt"]):
                raise PdfError("A different reply was already accepted.")
        else:
            # A copy of the database (including its WAL) cannot recover the answer.
            nonce = secrets.token_bytes(12)
            encrypted = nonce + _sealer(token).encrypt(nonce, raw, _binding(row))
            conn.execute("UPDATE reader_chat_turns SET receipt=?, ciphertext=? WHERE digest=?",
                         (receipt, encrypted, digest))
        return {"ok": True}


def _renew_pending(owner, digest):
    # The owner binds the destination as well as the viewer proof and edition.
    # A poll that lost the race to reply/ack must not change either deadline.
    with contextlib.closing(pdf_store._open_rw()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        now = int(time.time())
        renewed = conn.execute("""UPDATE reader_chat_turns SET lease=MIN(expires, MAX(lease, ?))
            WHERE digest=? AND owner=? AND receipt IS NULL AND lease>?""",
            (now + LEASE, digest, owner, now))
        return bool(renewed.rowcount)


def _status(owner, token):
    digest = _digest(token)
    conn = pdf_store._open_ro()
    if conn is None:
        raise _Closed(_UNAVAILABLE)
    with contextlib.closing(conn):
        now = int(time.time())
        row = _turn(conn, digest, now)
        if row["owner"] != owner:
            raise PdfError(_UNAVAILABLE)
        # Most polls need neither the writer lock nor a PDF hash.
        due = row["lease"] < row["expires"] and row["lease"] - now <= LEASE - 20
        if row["receipt"] is None and due and not _renew_pending(owner, digest):
            # A reply may already be waiting. Re-read after releasing the writer
            # instead of closing the turn or running a slow hash under the lock.
            row = _turn(conn, digest, int(time.time()))
            if row["owner"] != owner or row["receipt"] is None:
                raise _Closed(_UNAVAILABLE)
        if row["receipt"] is not None:
            packet = row["ciphertext"]
            if packet is None:
                return {"ok": True, "status": "collected"}
            _verify(conn, row["doc_id"], row["fp"])
            from cryptography.exceptions import InvalidTag
            try:
                answer = _sealer(token).decrypt(packet[:12], packet[12:], _binding(row)).decode()
            except (InvalidTag, ValueError) as exc:
                raise PdfError(_UNAVAILABLE) from exc
            # A file hash may be slow. A concurrent cancel or an elapsed lease
            # must take effect even if the read began before it.
            if _turn(conn, digest, int(time.time()))["ciphertext"] != packet:
                raise _Closed(_UNAVAILABLE)
            return {"ok": True, "status": "ready", "answer": answer}
    return {"ok": True, "status": "pending"}


def reader(data):
    """Reader-only protocol. A fresh per-turn proof never leaves the viewer/reader gateway."""
    op, doc, fp, proof, target, token = (data.get(k) for k in ("op", "doc", "fp", "proof", "target", "token"))
    if (op not in ("begin", "status", "ack", "cancel")
            or set(data) != ({"op", "doc", "fp", "proof", "target"} | (set() if op == "begin" else {"token"}))
            or not isinstance(doc, str) or not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", doc)
            or not isinstance(fp, str) or not re.fullmatch("[0-9a-f]{64}", fp)
            or not isinstance(proof, str) or not re.fullmatch("[0-9a-f]{64}", proof)
            or not isinstance(target, str) or not 0 < len(target) <= 1024
            or not (target == "clipboard" or (target.startswith("chat:") and target[5:].strip()))):
        raise PdfError("Invalid chat request.")
    owner = hashlib.sha256(json.dumps([doc, fp, proof, target]).encode()).hexdigest()
    if op == "status":
        try:
            return _status(owner, token)
        except _Closed:
            return {"ok": True, "status": "closed"}

    with contextlib.closing(pdf_store._open_rw()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        now = int(time.time())
        if op == "begin":
            _verify(conn, doc, fp)
            token = "rc_" + secrets.token_hex(32)
            _sealer(token)  # fail before sending anything if encryption is unavailable
            conn.execute(_TABLE)
            conn.execute("DELETE FROM reader_chat_turns WHERE lease<=?", (now,))
            if conn.execute("SELECT count(*) FROM reader_chat_turns").fetchone()[0] >= 512:
                raise PdfError("Too many recent requests. Try later.")
            created = conn.execute("""INSERT OR IGNORE INTO reader_chat_turns(digest,owner,doc_id,fp,expires,lease)
                VALUES(?,?,?,?,?,?)""", (_digest(token), owner, doc, fp, now + TTL, now + LEASE))
            if not created.rowcount:
                raise PdfError("Request already exists. Review the question again.")
            return {"ok": True, "token": token, "ttl": TTL}
        digest = _digest(token)
        if op == "cancel":
            if _exists(conn):
                conn.execute("DELETE FROM reader_chat_turns WHERE digest=? AND owner=?", (digest, owner))
        else:
            row = _turn(conn, digest, now)
            if row["owner"] != owner or row["receipt"] is None:
                raise PdfError(_UNAVAILABLE)
            # Keep the keyed receipt for safe MCP retries, but drop the ciphertext.
            conn.execute("UPDATE reader_chat_turns SET ciphertext=NULL, lease=expires WHERE digest=?", (digest,))
        return {"ok": True}
