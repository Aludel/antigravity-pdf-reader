"""Optional, local bookkeeping for evidence-bound, learner-initiated knowledge checks."""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
import unicodedata

import pdf_db
import pdf_index
import pdf_learning_budget as budget
from pdf_db import PdfError

ANSWER_LIMIT = 1200
SOURCE_LIMIT = 300
RUBRIC_VERSION = 1
PENDING_SECONDS = 75
REVIEW_DELAY_SECONDS = 86400
ATTEMPT_RE = re.compile(r"ma_[0-9a-f]{32}")
ROLES = ("definition", "derivation", "application")
CRITERIA = ("core", "application")
_EXPLAINS = re.compile(
    r"\b(?:means?|defined|applies?|uses?|requires?|depends?|consists?|because|if|when|by|"
    r"follows?|reduces?|increases?|implies?|yields?|prevents?|describes?|is|are)\b"
    r"|是指|指的是|定义|等于|由.+组成|取决于|因此|因为|由于|适用|需要|沿|用于|可用|当.+时", re.I
)

_TABLE = """
CREATE TABLE IF NOT EXISTS mastery_assessments (
    id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES document_keys(id),
    fp TEXT NOT NULL, node_id TEXT NOT NULL, context_hash TEXT NOT NULL,
    answer_hash TEXT NOT NULL, destination TEXT NOT NULL,
    stage INTEGER NOT NULL, mentions INTEGER NOT NULL, generation INTEGER NOT NULL,
    auto_mark INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','done','error','unknown','stale')),
    result TEXT, created_at INTEGER NOT NULL, finished_at INTEGER,
    applied_stage INTEGER, applied_at INTEGER, undone_at INTEGER
)
"""


def _hash(*values) -> str:
    data = json.dumps(values, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def _canon(text: str) -> str:
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())


def _line(text: str) -> str:
    return " ".join(text.split())


def _settings(conn, doc_id):
    row = conn.execute("SELECT value FROM schema_meta WHERE key=?", ("knowledge-mastery:" + doc_id,)).fetchone()
    config = json.loads(row["value"]) if row else {}
    return {"enabled": config.get("enabled") is True, "auto_mark": config.get("auto_mark") is True,
            "generation": int(config.get("generation", 0))}


def _has_events(conn):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mastery_assessments'").fetchone() is not None


def _scope(doc, node_id):
    if not isinstance(node_id, str) or not 1 <= len(node_id) <= 64:
        raise PdfError("Choose a knowledge card first.")
    return doc["id"], doc["fp"], node_id


def _current(conn, scope):
    row = conn.execute("""SELECT n.name,n.origin,n.page,n.quote,n.stage,n.mentions,g.revision
        FROM knowledge_nodes n JOIN knowledge_graphs g USING (doc_id,fp)
        JOIN documents d ON d.id=n.doc_id AND d.fp=n.fp
        WHERE n.doc_id=? AND n.fp=? AND n.id=?""", scope).fetchone()
    if not row:
        raise PdfError("Knowledge card changed. Refresh the map.")
    return row


def _evidence(conn, scope, node):
    if node["origin"] == "supplement":
        return []
    # A card's untyped main quote may only name the concept. Confirmed
    # definition/derivation/application pins have a separately assigned role.
    rows = [(node["page"], node["quote"])] if _EXPLAINS.search(node["quote"]) else []
    rows += [(r["page"], r["quote"]) for r in conn.execute("""SELECT page,quote FROM knowledge_evidence
        WHERE doc_id=? AND fp=? AND node_id=? AND role IN ('definition','derivation','application')
        ORDER BY CASE role WHEN 'definition' THEN 0 WHEN 'derivation' THEN 1 ELSE 2 END,page,rowid LIMIT 12""", scope)]
    out, seen, by_page = [], set(), {}
    for page, quote in rows:
        quote = _line(quote)[:SOURCE_LIMIT]
        norm = _canon(quote)
        if not page or len(norm) < 12 or norm in seen:
            continue
        if page not in by_page:
            r = conn.execute("""SELECT text FROM index_pages
                WHERE doc_id=? AND fp=? AND version=? AND page=? AND status='text'""",
                             (scope[0], scope[1], pdf_index.VERSION, page)).fetchone()
            by_page[page] = _canon(r["text"]) if r else ""
        if norm in by_page[page]:
            seen.add(norm)
            out.append({"id": "source_" + str(len(out) + 1), "page": page, "text": quote})
            if len(out) == 2:
                break
    return out


def _context(conn, scope):
    node = _current(conn, scope)
    sources = _evidence(conn, scope, node)
    mode = "learn" if node["stage"] == 0 else "review"
    stamp = _hash(RUBRIC_VERSION, scope, node["name"], node["stage"], node["mentions"], node["revision"], mode, sources)
    return node, {"mode": mode, "name": node["name"], "sources": sources, "context": stamp}


def _question(name, mode, lang):
    if lang == "zh":
        if mode == "learn":
            return f"用自己的话解释「{name}」的核心意思，再说明一种用法或适用条件。"
        return f"给出一个不同于课本原例的场景，解释如何运用或辨别「{name}」，以及为什么。"
    if mode == "learn":
        return f"Explain {name} in your own words, then describe one use or condition."
    return f"Give a new scenario for {name}, explain how it applies or how you would distinguish it, and why."


def _public(row, now):
    if not row:
        return None
    status = row["status"]
    if status == "pending" and row["created_at"] + PENDING_SECONDS <= now:
        status = "unknown"
    return {"id": row["id"], "status": status, "created_at": row["created_at"],
            "result": json.loads(row["result"]) if row["result"] else None,
            "applied_stage": row["applied_stage"] if row["undone_at"] is None else None,
            "undone": row["undone_at"] is not None, "can_apply": False}


def _get(conn, scope, aid):
    if not isinstance(aid, str) or not ATTEMPT_RE.fullmatch(aid):
        raise PdfError("Invalid assessment reference.")
    return conn.execute("SELECT * FROM mastery_assessments WHERE doc_id=? AND fp=? AND node_id=? AND id=?",
                        (*scope, aid)).fetchone()


def _evaluate(raw, answer, sources):
    if not isinstance(raw, str) or len(raw) > 6000:
        raise ValueError("invalid assessment output")
    parsed = json.loads(raw)
    if not isinstance(parsed, dict) or set(parsed) != set(CRITERIA):
        raise ValueError("invalid assessment rubric")
    source_by_id = {e["id"]: e for e in sources}
    output, answer_spans, citations = {}, [], []
    for name in CRITERIA:
        verdict = parsed[name]
        if not isinstance(verdict, dict) or verdict.get("status") not in ("covered", "missing", "incorrect", "unknown"):
            raise ValueError("invalid criterion")
        state = verdict["status"]
        criterion = {"status": state}
        if state == "covered":
            e = source_by_id.get(verdict.get("source_id")) if isinstance(verdict.get("source_id"), str) else None
            source_part = verdict.get("source_quote")
            answer_part = verdict.get("answer_quote")
            if (not e or not isinstance(source_part, str) or not isinstance(answer_part, str)
                    or len(_canon(source_part)) < 6 or len(_canon(answer_part)) < 6
                    or _canon(source_part) not in _canon(e["text"]) or _canon(answer_part) not in _canon(answer)):
                criterion["status"] = "unknown"
            else:
                criterion["page"] = e["page"]
                answer_spans.append(_canon(answer_part))
                citations.append(_canon(e["text"]))
        output[name] = criterion
    statuses = {item["status"] for item in output.values()}
    norm_answer = _canon(answer)
    copied = any(norm_answer in p for p in citations)
    independent = len(answer_spans) == 2 and not any(
        a in b for a, b in (answer_spans, answer_spans[::-1]))
    if statuses == {"covered"} and not copied and independent and len(norm_answer) >= 20:
        return {"verdict": "strong", "criteria": output}
    if statuses & {"missing", "incorrect"}:
        return {"verdict": "partial", "criteria": output}
    return {"verdict": "insufficient", "criteria": output}


def _prior_learn(conn, scope):
    return conn.execute("""SELECT answer_hash,applied_at FROM mastery_assessments
        WHERE doc_id=? AND fp=? AND node_id=? AND applied_stage=1 AND undone_at IS NULL
        ORDER BY applied_at DESC,rowid DESC LIMIT 1""", scope).fetchone()


def _advance(conn, scope, node, event, now):
    if not event["result"] or json.loads(event["result"]).get("verdict") != "strong":
        return False
    if event["applied_at"] is not None or node["stage"] != event["stage"] or node["stage"] >= 2:
        return False
    target = node["stage"] + 1
    if target == 2:
        prior = _prior_learn(conn, scope)
        if (not prior or event["created_at"] - prior["applied_at"] < REVIEW_DELAY_SECONDS
                or prior["answer_hash"] == event["answer_hash"]):
            return False
    conn.execute("UPDATE knowledge_nodes SET stage=? WHERE doc_id=? AND fp=? AND id=?", (target, *scope))
    conn.execute("UPDATE knowledge_graphs SET revision=revision+1 WHERE doc_id=? AND fp=?", scope[:2])
    conn.execute("UPDATE mastery_assessments SET applied_stage=?,applied_at=? WHERE id=?", (target, now, event["id"]))
    return True


def _undo(conn, scope, node, event, now):
    if event["applied_at"] is None or event["undone_at"] is not None:
        raise PdfError("There is no active assessment change to undo.")
    latest = conn.execute("""SELECT id FROM mastery_assessments
        WHERE doc_id=? AND fp=? AND node_id=? AND applied_at IS NOT NULL AND undone_at IS NULL
        ORDER BY applied_at DESC,rowid DESC LIMIT 1""", scope).fetchone()
    if (not latest or latest["id"] != event["id"] or node["stage"] != event["applied_stage"]
            or node["mentions"] != event["mentions"]):
        raise PdfError("Learning progress changed. Use the card's manual controls.")
    conn.execute("UPDATE knowledge_nodes SET stage=? WHERE doc_id=? AND fp=? AND id=?",
                 (event["stage"], *scope))
    conn.execute("UPDATE knowledge_graphs SET revision=revision+1 WHERE doc_id=? AND fp=?", scope[:2])
    conn.execute("UPDATE mastery_assessments SET undone_at=? WHERE id=?", (now, event["id"]))


def _status(conn, doc, data, now):
    cfg = _settings(conn, doc["id"])
    scope = _scope(doc, data.get("node_id"))
    node, context = _context(conn, scope)
    latest, undo = None, None
    if _has_events(conn):
        row = (_get(conn, scope, data["attempt"]) if "attempt" in data else conn.execute(
            """SELECT * FROM mastery_assessments WHERE doc_id=? AND fp=? AND node_id=?
            ORDER BY created_at DESC,rowid DESC LIMIT 1""", scope).fetchone())
        latest = _public(row, now)
        if latest and latest["result"] and row["status"] == "done" and row["applied_at"] is None:
            prior = _prior_learn(conn, scope) if node["stage"] == 1 else None
            latest["can_apply"] = bool(cfg["enabled"] and row["context_hash"] == context["context"]
                and row["generation"] == cfg["generation"] and latest["result"]["verdict"] == "strong"
                and (node["stage"] == 0 or (prior and row["created_at"] - prior["applied_at"] >= REVIEW_DELAY_SECONDS
                     and prior["answer_hash"] != row["answer_hash"])))
        applied = conn.execute("""SELECT * FROM mastery_assessments
            WHERE doc_id=? AND fp=? AND node_id=? AND applied_at IS NOT NULL AND undone_at IS NULL
            ORDER BY applied_at DESC,rowid DESC LIMIT 1""", scope).fetchone()
        if applied and applied["applied_stage"] == node["stage"] and applied["mentions"] == node["mentions"]:
            undo = applied["id"]
    return {"ok": True, "settings": cfg, "budget": budget.summary(conn, now=now),
            "preview": {**context, "question": _question(context["name"], context["mode"], data.get("lang"))}
                       if cfg["enabled"] else None,
            "assessment": latest, "undo": undo}


def request(conn: sqlite3.Connection, doc: dict, data: dict, *, verify, now: int | None = None) -> dict:
    """Only the private reader gateway can call start and finish."""
    now = int(time.time()) if now is None else now
    op = data.get("op", "read")
    conn.execute("BEGIN" if op == "read" else "BEGIN IMMEDIATE")
    with conn:
        scope = _scope(doc, data.get("node_id"))
        node = _current(conn, scope)
        cfg = _settings(conn, doc["id"])
        changed = False
        if op == "settings":
            enabled, auto_mark = data.get("enabled"), data.get("auto_mark")
            if type(enabled) is not bool or type(auto_mark) is not bool or (auto_mark and not enabled):
                raise PdfError("Review both AI assessment settings.")
            if cfg["enabled"] != enabled or cfg["auto_mark"] != auto_mark:
                config = {"enabled": enabled, "auto_mark": auto_mark, "generation": cfg["generation"] + 1}
                conn.execute("INSERT OR REPLACE INTO schema_meta(key,value) VALUES (?,?)",
                             ("knowledge-mastery:" + doc["id"], json.dumps(config)))
        elif op == "start":
            if not cfg["enabled"]:
                raise PdfError("AI assessment is off for this book.")
            node, context = _context(conn, scope)
            aid, answer, destination = (data.get(k) for k in ("attempt", "answer", "destination"))
            if (not isinstance(aid, str) or not ATTEMPT_RE.fullmatch(aid) or not isinstance(answer, str)
                    or not 1 <= len(answer.strip()) <= ANSWER_LIMIT or data.get("own_answer") is not True
                    or not isinstance(destination, str) or not 1 <= len(destination) <= 500):
                raise PdfError("Confirm and submit your own answer of at most 1200 characters.")
            answer_hash = _hash(_canon(answer))
            existing = _get(conn, scope, aid) if _has_events(conn) else None
            if existing:
                if (existing["answer_hash"] != answer_hash or existing["context_hash"] != data.get("context")
                        or existing["destination"] != destination):
                    raise PdfError("Assessment key already belongs to a different request.")
                return {**_status(conn, doc, data, now), "send": False}
            if not context["sources"] or data.get("context") != context["context"]:
                raise PdfError("No verified source is available or the preview changed. Review it again.")
            conn.execute(_TABLE)
            cached = conn.execute("""SELECT id FROM mastery_assessments WHERE doc_id=? AND fp=? AND node_id=?
                AND context_hash=? AND answer_hash=? AND destination=? AND generation=? AND status='done'
                ORDER BY created_at DESC,rowid DESC LIMIT 1""",
                 (*scope, context["context"], answer_hash, destination, cfg["generation"])).fetchone()
            if cached:
                return {**_status(conn, doc, {**data, "attempt": cached["id"]}, now), "send": False}
            if conn.execute("SELECT 1 FROM mastery_assessments WHERE status='pending' AND created_at>? LIMIT 1",
                            (now - PENDING_SECONDS,)).fetchone():
                raise PdfError("An AI assessment is already in progress. Wait for it to finish.")
            if not verify(doc):
                raise PdfError("PDF changed. Review the assessment again.")
            budget.reserve(conn, now=now)
            conn.execute("""INSERT INTO mastery_assessments
                (id,doc_id,fp,node_id,context_hash,answer_hash,destination,stage,mentions,generation,auto_mark,status,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?)""",
                         (aid, *scope, context["context"], answer_hash, destination, node["stage"], node["mentions"],
                          cfg["generation"], cfg["auto_mark"], now))
            return {"ok": True, "send": True, "packet": {
                "question": _question(context["name"], context["mode"], data.get("lang")),
                "sources": context["sources"], "answer": answer.strip(), "mode": context["mode"],
            }}
        elif op in ("finish", "apply", "undo"):
            if not _has_events(conn):
                raise PdfError("No assessment is available.")
            event = _get(conn, scope, data.get("attempt"))
            if not event:
                raise PdfError("Assessment not found.")
            node, context = _context(conn, scope)
            eligible = (cfg["enabled"] and cfg["generation"] == event["generation"]
                        and event["context_hash"] == context["context"] and verify(doc))
            if op == "finish":
                if event["status"] == "pending":
                    raw, answer = data.get("response"), data.get("answer")
                    grade = None
                    if event["created_at"] + PENDING_SECONDS <= now:
                        status = "unknown"
                    elif (not eligible or not isinstance(answer, str) or _hash(_canon(answer)) != event["answer_hash"]
                          or data.get("destination") != event["destination"]):
                        status = "stale"
                    elif raw is None:
                        status = "error"
                    else:
                        try:
                            grade = _evaluate(raw, answer, context["sources"])
                            status = "done"
                        except (ValueError, KeyError, TypeError, RecursionError):
                            status = "error"
                    conn.execute("UPDATE mastery_assessments SET status=?,result=?,finished_at=? WHERE id=?",
                                 (status, json.dumps(grade) if grade else None, now, event["id"]))
                    if status == "done" and event["auto_mark"] and cfg["auto_mark"] and node["stage"] == 0:
                        changed = _advance(conn, scope, node, _get(conn, scope, event["id"]), now)
            elif op == "apply":
                if not eligible or event["status"] != "done" or not _advance(conn, scope, node, event, now):
                    raise PdfError("This assessment can no longer advance learning progress.")
                changed = True
            else:
                if not verify(doc):
                    raise PdfError("PDF changed. Reopen before undoing the assessment.")
                _undo(conn, scope, node, event, now)
                changed = True
        elif op != "read":
            raise PdfError("Unknown knowledge assessment action.")
        return {**_status(conn, doc, data, now), "changed": changed}
