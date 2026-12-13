"""Shared knowledge-AI daily allowance. No provider or document data is recorded."""
from __future__ import annotations

import sqlite3
import time

from pdf_db import PdfError

DAILY_LIMIT = 5
_DAY = 86400
_PREFIX = "knowledge-ai-day:"


def summary(conn: sqlite3.Connection | None, *, now: int | None = None) -> dict:
    day = int(time.time() if now is None else now) // _DAY
    row = None if conn is None else conn.execute(
        "SELECT value FROM schema_meta WHERE key=?", (_PREFIX + str(day),)).fetchone()
    used = int(row[0]) if row else 0
    return {"limit": DAILY_LIMIT, "used": used, "remaining": max(0, DAILY_LIMIT - used), "reset_at": (day + 1) * _DAY}


def reserve(conn: sqlite3.Connection, *, now: int | None = None) -> dict:
    """Reserve one attempt before network use, in the caller's BEGIN IMMEDIATE."""
    if not conn.in_transaction:
        raise RuntimeError("Knowledge AI budget requires a write transaction")
    budget = summary(conn, now=now)
    if not budget["remaining"]:
        raise PdfError("Today's knowledge AI allowance is used up. Try tomorrow or continue manually.")
    day = budget["reset_at"] // _DAY - 1
    conn.execute("INSERT OR REPLACE INTO schema_meta(key,value) VALUES (?,?)",
                 (_PREFIX + str(day), str(budget["used"] + 1)))
    conn.execute("""DELETE FROM schema_meta WHERE key GLOB 'knowledge-ai-day:*'
        AND CAST(substr(key,?) AS INTEGER) < ?""", (len(_PREFIX) + 1, day - 7))
    return {**budget, "used": budget["used"] + 1, "remaining": budget["remaining"] - 1}
