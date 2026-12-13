"""Bounded, evidence-backed relation proposals for one newly created card."""

from functools import lru_cache
from itertools import islice
import re
import unicodedata

import pdf_db
import pdf_index
import pdf_relations
from pdf_db import PdfError

MAX_RANGE = 20
MAX_EXCERPTS = 8
MAX_CANDIDATES = 8
MAX_LINKS = 3
_EXCERPT_WIDTH = 420


def _spacing(text):
    return " ".join(text.split())


def _clean(text):
    return _spacing(unicodedata.normalize("NFKC", text).casefold())


def _terms(node):
    parts = re.split(r"[,，;；]", node["aliases"] or "")
    return tuple(dict.fromkeys(_clean(a) for a in [node["name"], *parts[:5]] if a.strip()))


@lru_cache(maxsize=512)
def _term_pattern(term):
    value = re.escape(term)
    if term and term[0].isascii() and term[0].isalnum():
        value = r"(?<![a-z0-9_])" + value
    if term and term[-1].isascii() and term[-1].isalnum():
        value += r"(?![a-z0-9_])"
    return re.compile(value, re.IGNORECASE)


def _mentions_both(text, left, right):
    ends = [m.span() for t in left for m in _term_pattern(t).finditer(text)]
    return any(a1 <= b0 or b1 <= a0 for t in right
               for b0, b1 in (m.span() for m in _term_pattern(t).finditer(text))
               for a0, a1 in ends)


def _snapshot(conn, scope, node, revision):
    current = conn.execute("""SELECT revision FROM knowledge_graphs g JOIN documents d
        ON g.doc_id=d.id AND g.fp=d.fp WHERE g.doc_id=? AND g.fp=?""", scope).fetchone()
    if not current or type(revision) is not int or current[0] != revision:
        raise PdfError("The graph changed. Refresh it before asking AI to link this card.")
    row = conn.execute("""SELECT id,name,origin,page,aliases FROM knowledge_nodes
        WHERE doc_id=? AND fp=? AND id=?""", (*scope, node)).fetchone()
    if not row:
        raise PdfError("This card is no longer in the current book.")
    return row


def check_range(first, last, pages):
    if (type(first) is not int or type(last) is not int or not 1 <= first <= last <= pages
            or last - first + 1 > MAX_RANGE):
        raise PdfError(f"Choose at most {MAX_RANGE} PDF pages in this book.")


def prepare(conn, scope, data):
    """Only an opt-in request can build an outbound packet; never return private notes."""
    node = _snapshot(conn, scope, data["node"], data["revision"])
    first, last = data["first"], data["last"]
    subject = _terms(node)
    pages = list(conn.execute("""SELECT page,text FROM index_pages
        WHERE doc_id=? AND fp=? AND version=? AND page BETWEEN ? AND ?
        ORDER BY abs(page-?),page""", (*scope, pdf_index.VERSION, first, last, node["page"])))
    excerpts = []
    seen = set()
    for row in pages:
        for source, raw in (("PDF", row["text"]), ("OCR", pdf_db.read_ocr_page_ro(conn, scope[0], row["page"], scope[1])["text"])):
            text = _spacing(raw)
            matches = sorted((m.start() for term in subject for m in islice(_term_pattern(term).finditer(text), 4)))
            for at in matches:
                begin = max(0, at - _EXCERPT_WIDTH // 2)
                snippet = text[begin:begin + _EXCERPT_WIDTH]
                signature = (row["page"], snippet)
                if signature not in seen and not any(e["page"] == row["page"] and e["source"] == source
                                                     and abs(e["begin"] - begin) < 150 for e in excerpts):
                    excerpts.append(dict(id=len(excerpts) + 1, page=row["page"], source=source,
                                         text=snippet, begin=begin))
                    seen.add(signature)
                if len(excerpts) == MAX_EXCERPTS:
                    break
            if len(excerpts) == MAX_EXCERPTS:
                break
        if len(excerpts) == MAX_EXCERPTS:
            break

    ranked = []
    for other in conn.execute("""SELECT id,name,origin,page,aliases FROM knowledge_nodes
        WHERE doc_id=? AND fp=? AND id<>?""", (*scope, node["id"])):
        terms = _terms(other)
        # An alias shared with the subject does not distinguish this candidate.
        terms = tuple(t for t in terms if t not in subject)
        hits = [e for e in excerpts if _mentions_both(_clean(e["text"]), subject, terms)]
        if hits:
            ranked.append((-len(hits), abs(node["page"] - other["page"]), other["name"].casefold(),
                           other["id"], other["name"], other["origin"], [e["id"] for e in hits]))
    picked = sorted(ranked)[:MAX_CANDIDATES]
    candidates = [dict(id=p[3], name=p[4], kind=p[5], evidence=p[6]) for p in picked]
    used = {i for c in candidates for i in c["evidence"]}
    packet = dict(node=dict(name=node["name"], kind=node["origin"]), candidates=candidates,
                  excerpts=[{k: v for k, v in e.items() if k != "begin"} for e in excerpts if e["id"] in used])
    return packet


def _explicit(relation, quote, left, right):
    """Only whole, unqualified assertions may auto-save. Everything else needs review."""
    sentence = _clean(quote).rstrip(".。")
    phrases = {
        "related": ((" is related to ", ""), ("与", "相关"), ("和", "有关")),
        "contrasts": ((" differs from ", ""), (" is distinct from ", ""),
                      ("与", "不同"), ("和", "不同")),
    }.get(relation, ())
    return any(sentence == a + middle + b + end
               for xs, ys in ((left, right), (right, left))
               for a in xs for b in ys if a != b for middle, end in phrases)


def _source_text(conn, scope, page, origin):
    row = conn.execute("""SELECT text FROM index_pages
        WHERE doc_id=? AND fp=? AND version=? AND page=?""", (*scope, pdf_index.VERSION, page)).fetchone()
    if not row:
        return ""
    raw = pdf_db.read_ocr_page_ro(conn, scope[0], page, scope[1])["text"] if origin == "OCR" else row["text"]
    return _spacing(raw)


def _standalone_assertion(text, quote):
    for found in re.finditer(re.escape(quote), text):
        left = text[:found.start()].rstrip()
        right = text[found.end():].lstrip()
        if ((not left or left[-1] in ".!?。！？")
                and (quote[-1] in ".!?。！？" or not right or right[0] in ".!?。！？")):
            return True
    return False


def validate(conn, scope, data):
    """Validate the model result against the exact packet sent by the gateway."""
    node = _snapshot(conn, scope, data["node"], data["revision"])
    packet = data["packet"]
    candidates = {c["id"]: c for c in packet["candidates"]}
    excerpts = {e["id"]: e for e in packet["excerpts"]}
    rows = data.get("proposal")
    if not isinstance(rows, list) or len(rows) > MAX_LINKS:
        raise PdfError("AI returned an invalid connection list.")
    seen = {pdf_relations.key(e["source"], e["target"], e["relation"]) for e in pdf_relations.read_links(conn, scope)}
    subject = _terms(node)
    accepted = []
    staged_requires = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        tid, excerpt_id = row.get("candidate"), row.get("excerpt")
        if not isinstance(tid, str) or tid not in candidates or type(excerpt_id) is not int:
            continue
        cited = excerpts.get(excerpt_id)
        rv, direction = row.get("relation"), row.get("direction")
        if not isinstance(rv, str) or rv not in pdf_relations.RELATIONS:
            continue
        if not cited or excerpt_id not in candidates[tid]["evidence"] or direction not in (
            ("symmetric",) if rv in pdf_relations.SYMMETRIC else ("from_new", "to_new")
        ):
            continue
        quote, reason = row.get("quote"), row.get("reason")
        if not isinstance(quote, str) or not 0 < len(quote) <= 240 or not isinstance(reason, str) or not 0 < len(reason.strip()) <= 200:
            continue
        exact = _spacing(quote)
        other = conn.execute("""SELECT id,name,aliases FROM knowledge_nodes
            WHERE doc_id=? AND fp=? AND id=?""", (*scope, tid)).fetchone()
        if not other or not exact or exact not in cited["text"]:
            continue
        other_terms = _terms(other)
        if not _mentions_both(_clean(exact), subject, tuple(t for t in other_terms if t not in subject)):
            continue
        src, dst = (tid, node["id"]) if direction == "to_new" else (node["id"], tid)
        k = pdf_relations.key(src, dst, rv)
        if (k in seen or pdf_relations.makes_cycle(conn, scope, k, staged_requires)
                or (rv == "related" and any({e[0], e[1]} == {src, dst} for e in seen))):
            continue
        seen.add(k)
        if rv == "requires":
            staged_requires.append(k)
        explicit = _explicit(rv, exact, [_clean(node["name"])], [_clean(other["name"])])
        # Do not auto-save a positive clause clipped inside a negation or condition.
        standalone = explicit and _standalone_assertion(
            _source_text(conn, scope, cited["page"], cited["source"]), exact)
        accepted.append(dict(id=str(len(accepted) + 1), source=k[0], target=k[1], relation=rv, weight=2,
                             reason=reason.strip(), page=cited["page"], origin=cited["source"],
                             quote=exact, explicit=standalone))
    return accepted


def commit(conn, scope, data):
    """Commit only the staged selection, rechecking its evidence inside the write transaction."""
    edges = data.get("edges")
    if not isinstance(edges, list) or not 0 < len(edges) <= MAX_LINKS:
        raise PdfError("Select up to three staged connections.")
    picked = []
    for edge in edges:
        page = edge["page"]
        if not data["first"] <= page <= data["last"] or data["node"] not in (edge["source"], edge["target"]):
            raise PdfError("Connection falls outside the original AI scope.")
        text = _source_text(conn, scope, page, edge["origin"])
        if (not edge["quote"] or edge["quote"] not in text
                or (data.get("auto") and (not edge["explicit"] or not _standalone_assertion(text, edge["quote"])))):
            raise PdfError("Book evidence changed. Run suggestions again.")
        proof = f'AI · {edge["origin"]} p.{page} “{edge["quote"]}”'
        picked.append({**edge, "reason": proof if data.get("auto") else proof + "\n" + edge["reason"]})
    return data["node"], pdf_relations.add_new(conn, scope, picked)
