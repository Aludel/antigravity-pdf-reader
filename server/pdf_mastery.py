"""Optional, local bookkeeping for evidence-bound, learner-initiated knowledge checks."""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
import unicodedata
from difflib import SequenceMatcher
from functools import lru_cache
from itertools import chain

import pdf_db
import pdf_index
import pdf_learning_budget as budget
from pdf_db import PdfError

ANSWER_LIMIT = 1200
SOURCE_LIMIT = 300
RUBRIC_VERSION = 3
PENDING_SECONDS = 75
AGENT_SECONDS = 15 * 60
REVIEW_DELAY_SECONDS = 86400
ATTEMPT_RE = re.compile(r"ma_[0-9a-f]{32}")
CRITERIA = ("core", "application")
_EDITORIAL = re.compile(
    r"\b(?:(?:is|are|was|were)\s+(?:(?:briefly|also|only|often)\s+)?"
    r"(?:mentioned|listed|introduced|discussed|noted|covered|presented|described)\b"
    r"|(?:chapter|section|appendix|paper|book|figure|table)\s+"
    r"(?:\w+\s+){0,2}(?:mentions?|lists?|introduces?|discusses?|describes?|covers?|surveys?)\b"
    r"|(?:topic|heading|term|item)\s+(?:for|in)\b"
    r"|(?:topic|heading|term|item|method|algorithm|concept|technique|formula|equation)\s+"
    r"(?:(?:briefly|also|only)\s+)?(?:listed|covered|discussed|mentioned|introduced|named)\b"
    r"|(?:read|refer|see)\s+(?:to\s+)?(?:chapter|section|page)\b)"
    r"|(?:本[章节书文]|上[章节文]|下[章节文])(?:中|里)?(?:会|将|曾|已|仅|也|主要)?(?:提到|提及|讨论|介绍|列出|涉及)"
    r"|(?:在|于)(?:第?[一二三四五六七八九十0-9]+|本|上|下)[章节](?:中|里)?"
    r"(?:会|也|将|曾|已|被)?(?:提到|提及|讨论|列出|介绍)"
    r"|被(?:提到|提及|列出|讨论|介绍)|(?:详|参)见(?:第|上|下|本)", re.I
)
_EXPLAINS = re.compile(
    r"\b(?:means?|defined\s+as|refers?\s+to|equals?|consists?\s+of|depends?\s+on|occurs?\s+when|"
    r"computes?|follows?|reduces?|increases?|implies?|yields?|prevents?|converges?|"
    r"requires?|must\s+(?:be|have|use|consume|produce)|uses?\s+\w+.+?\s+(?:to|for)\s+\w+)\b"
    r"|\b(?:is|are)\s+(?:an?\s+|the\s+)?"
    r"(?:[\w-]+\s+){0,4}(?:algorithm|method|process|function|operation|property|quantity|ratio|"
    r"measure|value|relation|mapping|structure|operator|matrix|vector|condition|constraint|probability)\b"
    r"|是指|指的是|定义为|意为|等于|由.{2,}组成|取决于|适用于|可用于|用于|"
    r"沿.{2,}(?:下降|迭代|更新)|条件是|通过.{2,}(?:计算|求得|实现|减少)|当.{2,}时.{2,}"
    r"|是(?:一种|一类|一个)?.{1,12}(?:算法|方法|过程|函数|比率|度量|关系|约束|性质|分布|矩阵|向量)",
    re.I
)
_EQUATION = re.compile(r"\b[a-zA-Z][a-zA-Z\d_]*(?:\([^()]{1,30}\))?\s*[=＝≥≤≈]\s*[^\s=＝<>]{2,}")
_CJK = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")

_TABLE = """
CREATE TABLE IF NOT EXISTS mastery_assessments (
    id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES document_keys(id),
    fp TEXT NOT NULL, node_id TEXT NOT NULL, context_hash TEXT NOT NULL,
    answer_hash TEXT NOT NULL, answer_exact_hash TEXT, destination TEXT NOT NULL,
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
    # Flatten PDF line breaks without changing scientific notation or merging tokens.
    return " ".join(text.split())


def _settings(conn, doc_id):
    row = conn.execute("SELECT value FROM schema_meta WHERE key=?", ("knowledge-mastery:" + doc_id,)).fetchone()
    config = json.loads(row["value"]) if row else {}
    return {"enabled": config.get("enabled") is True, "auto_mark": config.get("auto_mark") is True,
            "generation": int(config.get("generation", 0))}


def _has_events(conn):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mastery_assessments'").fetchone() is not None


def _ensure_events(conn):
    conn.execute(_TABLE)
    if "answer_exact_hash" not in {column[1] for column in conn.execute("PRAGMA table_info(mastery_assessments)")}:
        conn.execute("ALTER TABLE mastery_assessments ADD COLUMN answer_exact_hash TEXT")


def _exact_answer_hash(answer):
    try:
        return _hash(answer.strip())
    except UnicodeEncodeError:
        return None


def _same_answer(event, answer):
    actual = _exact_answer_hash(answer)
    if actual is None:
        return False
    exact = event["answer_exact_hash"] if "answer_exact_hash" in event.keys() else None
    return actual == exact if exact else _hash(_canon(answer)) == event["answer_hash"]


def _retire_agent_attempt(conn, doc_id, aid, now):
    import pdf_card_agent
    conn.execute("""UPDATE mastery_assessments SET status='stale',finished_at=?
        WHERE doc_id=? AND id=? AND destination='agent' AND status='pending'""", (now, doc_id, aid))
    pdf_card_agent.revoke_mastery(conn, doc_id, aid)


def invalidate_agent_pending(conn, doc_id, fp=None, now=None):
    """A graph change or removal makes earlier card snapshots unusable."""
    if not _has_events(conn):
        return
    now = int(time.time()) if now is None else now
    rows = conn.execute("""SELECT id FROM mastery_assessments
        WHERE doc_id=? AND (? IS NULL OR fp=?) AND destination='agent' AND status='pending'""",
                        (doc_id, fp, fp)).fetchall()
    for row in rows:
        _retire_agent_attempt(conn, doc_id, row["id"], now)


def purge_card_assessments(conn: sqlite3.Connection, doc_id: str, fp: str, node_id: str) -> None:
    """Drop this edition's card history in the caller's card-removal transaction."""
    if _has_events(conn):
        conn.execute("DELETE FROM mastery_assessments WHERE doc_id=? AND fp=? AND node_id=?",
                     (doc_id, fp, node_id))


def invalidate_progress(conn: sqlite3.Connection, doc_id: str, fp: str, node_id: str, rolled_back: int) -> None:
    """Retire reverted progress without deleting history or spending more allowance."""
    if not _has_events(conn):
        return
    scope = (doc_id, fp, node_id)
    now = int(time.time())
    # A reviewed -> learned rollback retains the original valid learned
    # assessment. A learned -> unread rollback also clears that eligibility.
    conn.execute("""UPDATE mastery_assessments SET undone_at=?
        WHERE doc_id=? AND fp=? AND node_id=? AND undone_at IS NULL AND applied_stage>=?""",
                 (now, *scope, rolled_back))
    conn.execute("""UPDATE mastery_assessments SET status='stale',finished_at=?
        WHERE doc_id=? AND fp=? AND node_id=? AND destination<>'agent' AND status='pending'""", (now, *scope))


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


def _substantive_quote(quote: str) -> bool:
    # A term being listed or discussed is not evidence about its meaning.
    # Look for a definition, mechanism, explicit condition or formula in a
    # non-editorial clause. This intentionally errs toward manual review.
    for clause in re.split(r"[;；。！？]|[.!?](?=\s|$)", quote):
        if clause and not _EDITORIAL.search(clause) and (_EXPLAINS.search(clause) or _EQUATION.search(clause)):
            return True
    return False


def _evidence(conn, scope, node):
    if node["origin"] == "supplement":
        return []
    pins = conn.execute("""SELECT page,quote FROM knowledge_evidence
        WHERE doc_id=? AND fp=? AND node_id=? AND role IN ('definition','derivation','application')
        ORDER BY CASE role WHEN 'definition' THEN 0 WHEN 'derivation' THEN 1 ELSE 2 END,page,rowid""", scope)

    @lru_cache(maxsize=4)
    def page_texts(page):
        layers = []
        row = conn.execute("""SELECT text FROM index_pages
            WHERE doc_id=? AND fp=? AND version=? AND page=? AND status='text'""",
                           (scope[0], scope[1], pdf_index.VERSION, page)).fetchone()
        if row and row["text"]:
            layers.append(_line(row["text"]))
        ocr = pdf_db.read_ocr_page_ro(conn, scope[0], page, scope[1])
        if ocr["cached"] and ocr["text"]:
            layers.append(_line(ocr["text"]))
        return tuple(layers)

    out, seen = [], set()
    # A limit before verification can hide usable pins behind stale rows.
    for page, quote in chain(((node["page"], node["quote"]),), pins):
        quote = _line(quote)[:SOURCE_LIMIT]
        if not page or len(_canon(quote)) < 12 or quote in seen or not _substantive_quote(quote):
            continue
        if any(quote in layer for layer in page_texts(page)):
            seen.add(quote)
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


def _live_agent_attempt(conn, scope, event, cfg, context, now):
    import pdf_card_agent
    return (cfg["enabled"] and event["generation"] == cfg["generation"]
            and event["context_hash"] == context["context"]
            and pdf_card_agent.has_pending_answer(conn, scope, event["id"], now))


def _busy_assessment(conn, verify, now):
    """Release the shared pending slot if no valid request can use it."""
    rows = conn.execute("""SELECT * FROM mastery_assessments WHERE status='pending'
        AND created_at + (CASE WHEN destination='agent' THEN ? ELSE ? END)>?""",
                        (AGENT_SECONDS, PENDING_SECONDS, now)).fetchall()
    busy = False
    for event in rows:
        if event["destination"] != "agent":
            busy = True  # An older worker may still be finishing a provider request.
            continue
        scope = event["doc_id"], event["fp"], event["node_id"]
        doc = conn.execute("SELECT id,fp,path FROM documents WHERE id=? AND fp=?", scope[:2]).fetchone()
        live = False
        if doc:
            try:
                cfg = _settings(conn, scope[0])
                _, context = _context(conn, scope)
                live = _live_agent_attempt(conn, scope, event, cfg, context, now) and verify(doc)
            except (PdfError, OSError):
                pass
        if live:
            busy = True
        else:
            _retire_agent_attempt(conn, scope[0], event["id"], now)
    return busy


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
    timeout = AGENT_SECONDS if row["destination"] == "agent" else PENDING_SECONDS
    if status == "pending" and row["created_at"] + timeout <= now:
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


def _copy_form(text: str) -> str:
    # Whitespace, quotation marks and incidental punctuation don't make an
    # excerpt original. Retain letters, digits, and math symbols.
    return "".join(c for c in _canon(text) if not unicodedata.category(c).startswith("P"))


def _substantial_fragment(text: str) -> bool:
    return len(text) >= 24 or len(_CJK.findall(text)) >= 8


def _matching_copies(text: str, source: str):
    for block in SequenceMatcher(None, text, source, autojunk=False).get_matching_blocks():
        if _substantial_fragment(text[block.a:block.a + block.size]):
            yield block


def _copied(answer: str, sources: list[dict], answer_spans: list[str]) -> bool:
    source_text = [_copy_form(source["text"]) for source in sources]
    answer_text = _copy_form(answer)
    if not answer_text:
        return False
    if any(answer_text in text for text in source_text):
        return True
    # Each required check needs some original explanation. Surrounding a
    # copied answer quote with unrelated filler does not meet this criterion.
    for span in map(_copy_form, answer_spans):
        for text in source_text:
            matches = list(_matching_copies(span, text))
            if sum(block.size for block in matches) * 2 >= len(span) > 0:
                return True
            if any(block.size * 3 >= len(text) * 2 for block in matches):
                return True
    # Even if the model cites other wording, count substantial matching
    # spans across the bounded sources once, not once per repeated citation.
    copied = bytearray(len(answer_text))
    for text in source_text:
        for block in _matching_copies(answer_text, text):
            copied[block.a:block.a + block.size] = b"\x01" * block.size
    return sum(copied) * 2 >= len(answer_text)


def _parse_json_object(raw: str) -> Any:
    cleaned = raw.strip()
    try:
        return json.loads(cleaned)
    except ValueError:
        # Code fences inside quoted learner text are data, not delimiters.
        fenced = re.search(r"^[ \t]*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$",
                           cleaned, re.IGNORECASE | re.MULTILINE)
        if fenced:
            try:
                return json.loads(fenced.group(1))
            except ValueError:
                pass
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            return json.loads(cleaned[start:end + 1])
        raise


def _evaluate(raw, answer, sources):
    if not isinstance(raw, str) or len(raw) > 6000:
        raise ValueError("invalid assessment output")
    parsed = _parse_json_object(raw)
    if not isinstance(parsed, dict) or set(parsed) != set(CRITERIA):
        raise ValueError("invalid assessment rubric")
    source_by_id = {e["id"]: e for e in sources}
    source_lines = {key: _line(entry["text"]) for key, entry in source_by_id.items()}
    answer_line = _line(answer)
    output, answer_spans = {}, []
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
            # Use the exact quotation for proof, not the fuzzy form used to detect copying.
            source_excerpt = _line(source_part) if isinstance(source_part, str) else ""
            answer_excerpt = _line(answer_part) if isinstance(answer_part, str) else ""
            if (not e or len(_canon(source_excerpt)) < 6 or len(_canon(answer_excerpt)) < 6
                    or source_excerpt not in source_lines[e["id"]] or answer_excerpt not in answer_line):
                criterion["status"] = "unknown"
            else:
                criterion["page"] = e["page"]
                answer_spans.append(_canon(answer_excerpt))
        output[name] = criterion
    statuses = {item["status"] for item in output.values()}
    norm_answer = _canon(answer)
    copied = _copied(answer, sources, answer_spans) if statuses == {"covered"} else False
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


def _review_window(stage: int, prior, now: int) -> dict | None:
    if stage == 0:
        return None
    not_before = prior["applied_at"] + REVIEW_DELAY_SECONDS if prior else None
    return {"not_before": not_before, "practice_only": stage != 1 or not_before is None or now < not_before}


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
    invalidate_agent_pending(conn, *scope[:2], now=now)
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
    invalidate_agent_pending(conn, *scope[:2], now=now)
    conn.execute("UPDATE mastery_assessments SET undone_at=? WHERE id=?", (now, event["id"]))


def _status(conn, doc, data, now):
    cfg = _settings(conn, doc["id"])
    scope = _scope(doc, data.get("node_id"))
    node, context = _context(conn, scope)
    latest, undo = None, None
    prior = None
    if _has_events(conn):
        prior = _prior_learn(conn, scope) if node["stage"] == 1 else None
        row = (_get(conn, scope, data["attempt"]) if "attempt" in data else conn.execute(
            """SELECT * FROM mastery_assessments WHERE doc_id=? AND fp=? AND node_id=?
            ORDER BY created_at DESC,rowid DESC LIMIT 1""", scope).fetchone())
        latest = _public(row, now)
        if (latest and latest["status"] == "pending" and row["destination"] == "agent"
                and not _live_agent_attempt(conn, scope, row, cfg, context, now)):
            latest["status"] = "stale"
        if latest and latest["result"] and row["status"] == "done" and row["applied_at"] is None:
            current = (cfg["enabled"] and row["context_hash"] == context["context"]
                       and row["generation"] == cfg["generation"])
            if not current:
                latest["status"] = "stale"
            latest["can_apply"] = bool(current and latest["result"]["verdict"] == "strong"
                and (node["stage"] == 0 or (prior and row["created_at"] - prior["applied_at"] >= REVIEW_DELAY_SECONDS
                     and prior["answer_hash"] != row["answer_hash"])))
        applied = conn.execute("""SELECT * FROM mastery_assessments
            WHERE doc_id=? AND fp=? AND node_id=? AND applied_at IS NOT NULL AND undone_at IS NULL
            ORDER BY applied_at DESC,rowid DESC LIMIT 1""", scope).fetchone()
        if applied and applied["applied_stage"] == node["stage"] and applied["mentions"] == node["mentions"]:
            undo = applied["id"]
    return {"ok": True, "settings": cfg, "budget": budget.summary(conn, now=now),
            "preview": {**context, "question": _question(context["name"], context["mode"], data.get("lang")),
                        "review_window": _review_window(node["stage"], prior, now)}
                       if cfg["enabled"] else None,
            "assessment": latest, "undo": undo}


def request(conn: sqlite3.Connection, doc: dict, data: dict, *, verify, now: int | None = None) -> dict:
    """The reader alone can authorize an Agent handoff or change progress."""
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
                if _has_events(conn):
                    conn.execute("""UPDATE mastery_assessments SET status='stale',finished_at=?
                        WHERE doc_id=? AND destination='agent' AND status='pending'""", (now, doc["id"]))
                import pdf_card_agent
                pdf_card_agent.revoke_mastery(conn, doc["id"])
        elif op == "cancel":
            if not _has_events(conn):
                raise PdfError("No assessment is available.")
            event = _get(conn, scope, data.get("attempt"))
            if not event or event["destination"] != "agent":
                raise PdfError("No Agent assessment is available.")
            # The Agent may have staged a result while the previous pending
            # snapshot still showed Cancel. Retire that result too, but never
            # undo progress that the reader has already confirmed.
            conn.execute("""UPDATE mastery_assessments SET status='stale',finished_at=coalesce(finished_at,?)
                WHERE id=? AND applied_at IS NULL AND status IN ('pending','done')""", (now, event["id"]))
            import pdf_card_agent
            pdf_card_agent.revoke_mastery(conn, doc["id"], event["id"])
        elif op in ("start", "handoff"):
            if not cfg["enabled"]:
                raise PdfError("AI assessment is off for this book.")
            node, context = _context(conn, scope)
            aid, answer, destination = (data.get(k) for k in ("attempt", "answer", "destination"))
            if op == "handoff":
                if type(data.get("generation")) is not int or data["generation"] != cfg["generation"]:
                    raise PdfError("Self-check settings changed. Review the task again.")
                destination = "agent"
            if (not isinstance(aid, str) or not ATTEMPT_RE.fullmatch(aid) or not isinstance(answer, str)
                    or not 1 <= len(answer.strip()) <= ANSWER_LIMIT or data.get("own_answer") is not True
                    or not isinstance(destination, str) or not 1 <= len(destination) <= 500):
                raise PdfError("Confirm and submit your own answer of at most 1200 characters.")
            exact_hash = _exact_answer_hash(answer)
            if exact_hash is None:
                raise PdfError("The learner answer contains invalid text.")
            answer_hash = _hash(_canon(answer))
            existing = _get(conn, scope, aid) if _has_events(conn) else None
            if existing:
                if (not _same_answer(existing, answer) or existing["context_hash"] != data.get("context")
                        or existing["destination"] != destination):
                    raise PdfError("Assessment key already belongs to a different request.")
                return {**_status(conn, doc, data, now), "send": False}
            if not context["sources"] or data.get("context") != context["context"]:
                raise PdfError("No verified source is available or the preview changed. Review it again.")
            _ensure_events(conn)
            prior = _prior_learn(conn, scope) if node["stage"] == 1 else None
            window = _review_window(node["stage"], prior, now)
            practice = window is not None and window["practice_only"]
            # A previously completed practice answer cannot be reused as
            # evidence of a new submission inside the review window.
            not_before = window["not_before"] if window and not practice else 0
            cached = conn.execute("""SELECT id FROM mastery_assessments WHERE doc_id=? AND fp=? AND node_id=?
                AND context_hash=? AND answer_exact_hash=? AND destination=? AND generation=? AND status='done'
                AND created_at>=? ORDER BY created_at DESC,rowid DESC LIMIT 1""",
                 (*scope, context["context"], exact_hash, destination, cfg["generation"], not_before)).fetchone()
            if cached:
                return {**_status(conn, doc, {**data, "attempt": cached["id"]}, now), "send": False}
            if practice and data.get("practice") is not True:
                raise PdfError("This cannot count as a review yet. Confirm a practice attempt or wait for the review window.")
            if _busy_assessment(conn, verify, now):
                raise PdfError("An AI assessment is already in progress. Wait for it to finish.")
            if not verify(doc):
                raise PdfError("PDF changed. Review the assessment again.")
            budget.reserve(conn, now=now)
            conn.execute("""INSERT INTO mastery_assessments
                (id,doc_id,fp,node_id,context_hash,answer_hash,answer_exact_hash,destination,stage,mentions,generation,auto_mark,status,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)""",
                         (aid, *scope, context["context"], answer_hash, exact_hash, destination, node["stage"], node["mentions"],
                          cfg["generation"], False if op == "handoff" else cfg["auto_mark"], now))
            if op == "handoff":
                import pdf_card_agent

                fields = {"lang": "zh" if data.get("lang") == "zh" else "en",
                          "generation": cfg["generation"], "context": context["context"]}
                return pdf_card_agent.issue(conn, scope, "mastery", fields, aid, now, answer=answer.strip())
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
                    elif (not eligible or not isinstance(answer, str) or not _same_answer(event, answer)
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
