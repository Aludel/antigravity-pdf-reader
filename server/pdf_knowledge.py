"""Per-edition knowledge graph. Only explicit reader actions mutate this data."""

import json
import secrets
import sqlite3

from pdf_db import PdfError


def _text(data: dict, key: str, limit: int) -> str:
    value = data.get(key, "")
    if not isinstance(value, str) or len(value) > limit:
        raise PdfError(f"Invalid {key} (maximum {limit} characters)")
    return value.strip()


def _mutate(conn, scope, data):
    op = data["op"]
    node = _text(data, "id", 64)
    if op in ("add", "edit"):
        name = _text(data, "name", 100)
        origin = data.get("origin", "concept")
        if not name or origin not in ("concept", "author", "supplement", "method"):
            raise PdfError("Choose a name and a valid concept type.")
        summary = _text(data, "summary", 4000)
        aliases = _text(data, "aliases", 500)
        external = origin == "supplement"
        if external and not summary:
            raise PdfError("Provide the supplement text or source.")
        fields = (name, origin, summary, aliases, 0 if external else data["page"],
                  "" if external else _text(data, "quote", 1000),
                  json.dumps(None if external else data.get("bbox")))
        if conn.execute("SELECT 1 FROM knowledge_nodes WHERE doc_id=? AND fp=? AND name=? AND id<>?",
                        (*scope, name, node if op == "edit" else "")).fetchone():
            raise PdfError("This name already exists. Edit its card or add a qualifier.")
        if op == "add":
            node = secrets.token_hex(12)
            conn.execute("""INSERT INTO knowledge_nodes
                (doc_id,fp,id,name,origin,summary,aliases,page,quote,bbox)
                VALUES (?,?,?,?,?,?,?,?,?,?)""", (*scope, node, *fields))
        else:
            updated = conn.execute("""UPDATE knowledge_nodes SET
                name=?,origin=?,summary=?,aliases=?,page=?,quote=?,bbox=?
                WHERE doc_id=? AND fp=? AND id=?""", (*fields, *scope, node))
            if not updated.rowcount:
                raise PdfError("Unknown concept")
        return node

    if op in ("link", "unlink"):
        src, dst = _text(data, "source", 64), _text(data, "target", 64)
        relation = data.get("relation")
        if src == dst or relation not in ("requires", "related", "applies", "contrasts"):
            raise PdfError("Invalid relation")
        endpoints = conn.execute("""SELECT count(*) FROM knowledge_nodes
            WHERE doc_id=? AND fp=? AND id IN (?,?)""", (*scope, src, dst)).fetchone()[0]
        if endpoints != 2:
            raise PdfError("Unknown concept in this book")
        key = (*scope, src, dst, relation)
        if op == "unlink":
            conn.execute("""DELETE FROM knowledge_links
                WHERE doc_id=? AND fp=? AND source=? AND target=? AND relation=?""", key)
            return src
        weight = data.get("weight")
        if type(weight) is not int or weight not in range(1, 4):
            raise PdfError("Choose a strength between 1 and 3")
        # Arrows go from prerequisite to later concept. Only these edges
        # participate in the learning order. Other relationships may cycle.
        if relation == "requires" and conn.execute("""
            WITH RECURSIVE reachable(id) AS (
                SELECT ? UNION SELECT target FROM knowledge_links JOIN reachable ON source=reachable.id
                WHERE doc_id=? AND fp=? AND relation='requires'
            ) SELECT 1 FROM reachable WHERE id=?""", (dst, *scope, src)).fetchone():
            raise PdfError("Prerequisite cycle. Choose another direction or relation.")
        conn.execute("""INSERT INTO knowledge_links(doc_id,fp,source,target,relation,weight,reason)
            VALUES (?,?,?,?,?,?,?) ON CONFLICT(doc_id,fp,source,target,relation)
            DO UPDATE SET weight=excluded.weight,reason=excluded.reason""",
                     (*key, weight, _text(data, "reason", 500)))
        return src

    if op == "remove":
        changed = conn.execute("DELETE FROM knowledge_nodes WHERE doc_id=? AND fp=? AND id=?", (*scope, node))
    elif op in ("learn", "review", "mention"):
        stage = {"learn": 0, "review": 1, "mention": 2}[op]
        changed = conn.execute("""UPDATE knowledge_nodes
            SET stage=min(2,stage+1), mentions=mentions+(stage=2)
            WHERE doc_id=? AND fp=? AND id=? AND stage=?""", (*scope, node, stage))
    else:
        raise PdfError("Unknown knowledge action")
    if not changed.rowcount:
        raise PdfError("Unknown concept or invalid learning stage")
    return node


def request(conn: sqlite3.Connection, doc_id: str, fp: str, data: dict) -> dict:
    scope = (doc_id, fp)
    write = data.get("op") != "read"
    conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
    try:
        if not conn.execute("SELECT 1 FROM documents WHERE id=? AND fp=?", scope).fetchone():
            raise PdfError("Document changed. Reopen the PDF.")
        row = conn.execute("SELECT revision FROM knowledge_graphs WHERE doc_id=? AND fp=?", scope).fetchone()
        revision = row[0] if row else 0
        selected = None
        if write:
            if type(data.get("revision")) is not int or data["revision"] != revision:
                raise PdfError("Graph changed in another window. Reopen the map.")
            if not row:
                conn.execute("INSERT INTO knowledge_graphs(doc_id,fp) VALUES (?,?)", scope)
            selected = _mutate(conn, scope, data)
            conn.execute("UPDATE knowledge_graphs SET revision=revision+1 WHERE doc_id=? AND fp=?", scope)
            revision += 1
        nodes = [dict(r) for r in conn.execute("""SELECT id,name,origin,summary,aliases,page,quote,
            bbox,stage,mentions FROM knowledge_nodes WHERE doc_id=? AND fp=? ORDER BY rowid""", scope)]
        for node in nodes:
            node["bbox"] = json.loads(node["bbox"])
        edges = [dict(r) for r in conn.execute("""SELECT source,target,relation,weight,reason
            FROM knowledge_links WHERE doc_id=? AND fp=? ORDER BY rowid""", scope)]
        conn.execute("COMMIT")
        return {"ok": True, "nodes": nodes, "edges": edges, "revision": revision, "selected": selected}
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
