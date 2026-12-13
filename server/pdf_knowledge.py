"""Per-edition knowledge graph. Only explicit reader actions mutate this data."""

import json
import secrets
import sqlite3

import pdf_db
import pdf_relations
from pdf_db import PdfError


def _text(data: dict, key: str, limit: int) -> str:
    value = data.get(key, "")
    if not isinstance(value, str) or len(value) > limit:
        raise PdfError(f"Invalid {key} (maximum {limit} characters)")
    return value.strip()


def _accept_graph(conn, scope, data):
    """Import only new, evidence-backed proposals inside the existing revision transaction."""
    import pdf_index

    nodes, edges = data.get("nodes"), data.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list) or not 0 < len(nodes) + len(edges) <= 3000:
        raise PdfError("Invalid graph batch (1–3000 entries).")
    ids = {r["name"]: r["id"] for r in conn.execute(
        "SELECT id,name FROM knowledge_nodes WHERE doc_id=? AND fp=?", scope)}
    selected = None

    def evidence(item):
        if not isinstance(item, dict) or type(item.get("page")) is not int:
            raise PdfError("Invalid evidence page.")
        page = item["page"]
        quote = _text(item, "quote", 240)
        row = conn.execute("SELECT text FROM index_pages WHERE doc_id=? AND fp=? AND version=? AND page=?",
                           (*scope, pdf_index.VERSION, page)).fetchone()
        ocr = pdf_db.read_ocr_page_ro(conn, scope[0], page, scope[1])
        if not row or not quote or not any("".join(quote.split()) in "".join(text.split())
                                           for text in (row["text"], ocr["text"])):
            raise PdfError(f"Cannot verify evidence on page {page}. Refresh the index.")
        return page, quote

    for item in nodes:
        if not isinstance(item, dict):
            raise PdfError("Invalid concept.")
        name = _text(item, "name", 100)
        origin = item.get("origin", "concept")
        if not name or origin not in ("concept", "method", "author", "supplement"):
            raise PdfError("Invalid concept.")
        if origin == "supplement":
            summary = _text(item, "summary", 1000)
            if not summary:
                raise PdfError("Provide the supplement text or source.")
            if name in ids:
                selected = selected or ids[name]
                continue
            ids[name] = _mutate(conn, scope, dict(
                op="add", name=name, origin="supplement", page=0, quote="",
                summary=summary, aliases=_text(item, "aliases", 500),
            ))
            selected = selected or ids[name]
            continue
        page, quote = evidence(item)
        if name in ids:
            selected = selected or ids[name]
            continue
        ids[name] = _mutate(conn, scope, dict(op="add", name=name, origin=origin, page=page, quote=quote,
                                            summary=_text(item, "summary", 1000), aliases=_text(item, "aliases", 500)))
        selected = selected or ids[name]
    for edge in edges:
        page, quote = evidence(edge)
        src = ids.get(_text(edge, "source", 100))
        dst = ids.get(_text(edge, "target", 100))
        relation = _text(edge, "relation", 16)
        reason = _text(edge, "reason", 200)
        if not src or not dst or src == dst or not reason:
            raise PdfError("Unknown endpoint or invalid relationship.")
        exists = conn.execute(
            "SELECT 1 FROM knowledge_links WHERE doc_id=? AND fp=? AND source=? AND target=? AND relation=?",
            (*scope, src, dst, relation)).fetchone()
        if not exists and relation in ("related", "contrasts"):
            exists = conn.execute(
                "SELECT 1 FROM knowledge_links WHERE doc_id=? AND fp=? AND source=? AND target=? AND relation=?",
                (*scope, dst, src, relation)).fetchone()
        if exists:
            selected = selected or src
            continue
        _mutate(conn, scope, dict(op="link", source=src, target=dst, relation=relation,
                                  weight=edge.get("weight"), reason=f"{reason} · p.{page} “{quote}”"))
        selected = selected or src
    return selected


def _reviewed_selection(job, data):
    """Resolve the exact names the reader approved without reinterpreting spelling."""
    selected = {}
    for group, fields in (("nodes", ("name",)), ("edges", ("source", "target", "relation"))):
        offered = {tuple(item[field] for field in fields): item for item in job[group]}
        picks = data.get(group)
        if not isinstance(picks, list) or len(picks) > 3000:
            raise PdfError("Invalid graph selection.")
        selected[group] = []
        for item in picks:
            if not isinstance(item, dict):
                raise PdfError("Invalid graph selection.")
            key = tuple(_text(item, field, 100) for field in fields)
            if key not in offered:
                raise PdfError("Selection no longer matches the reviewed preview. Refresh and review again.")
            selected[group].append(offered.pop(key))
    return selected


def _mutate(conn, scope, data):
    op = data["op"]
    node = _text(data, "id", 64)
    if op == "accept_graph":
        if "run" in data:
            import pdf_graph
            row = conn.execute("SELECT payload FROM graph_runs WHERE doc_id=? AND fp=? AND run=?",
                               (*scope, _text(data, "run", 64))).fetchone()
            if not row or (job := json.loads(row["payload"]))["phase"] != "done":
                raise PdfError("Graph generation changed. Refresh the preview.")
            pdf_graph._check(conn, scope, job)
            data = _reviewed_selection(job, data)
            conn.execute("DELETE FROM graph_runs WHERE doc_id=? AND fp=?", scope)
        return _accept_graph(conn, scope, data)
    if op in ("skip", "restore"):
        candidate = _text(data, "candidate", 256)
        if not candidate:
            raise PdfError("Missing candidate")
        if op == "skip":
            conn.execute("""INSERT OR IGNORE INTO index_reviews(doc_id,fp,candidate,node_id)
                VALUES (?,?,?,NULL)""", (*scope, candidate))
        else:
            conn.execute("""DELETE FROM index_reviews WHERE doc_id=? AND fp=? AND candidate=?
                AND node_id IS NULL""", (*scope, candidate))
        return None

    if op in ("pin", "unpin"):
        quote = _text(data, "quote", 500)
        role = data.get("role")
        if not quote or role not in ("definition", "derivation", "application", "mention", "passing"):
            raise PdfError("Invalid source evidence")
        if not conn.execute("SELECT 1 FROM knowledge_nodes WHERE doc_id=? AND fp=? AND id=?",
                            (*scope, node)).fetchone():
            raise PdfError("Unknown concept")
        key = (*scope, node, data["page"], quote)
        if op == "pin":
            # The graph revision does not change when another window runs OCR.
            # Compare the original block under the same write lock as the replacement.
            saved = conn.execute("""SELECT bbox FROM knowledge_evidence
                WHERE doc_id=? AND fp=? AND node_id=? AND page=? AND quote=?""", key).fetchone()
            if saved and json.loads(saved["bbox"]) != data.get("bbox"):
                ocr = pdf_db.read_ocr_page_ro(conn, scope[0], data["page"], scope[1])
                text = data.get("ocr_block")
                if not text or not data.get("bbox") or not any(
                    isinstance(block, dict) and block.get("text") == text
                    and (block.get("bbox") or block.get("rect")) == data["bbox"]
                    for block in ocr["blocks"]
                ):
                    raise PdfError("OCR changed. Refresh and check the region again. OCR 已变化，请刷新后重新核对区域。")
            conn.execute("""INSERT OR REPLACE INTO knowledge_evidence(doc_id,fp,node_id,page,quote,bbox,role)
                VALUES (?,?,?,?,?,?,?)""", (*key, json.dumps(data.get("bbox")), role))
        else:
            conn.execute("""DELETE FROM knowledge_evidence
                WHERE doc_id=? AND fp=? AND node_id=? AND page=? AND quote=?""", key)
        return node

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
            candidate = _text(data, "candidate", 256)
            if candidate:
                if conn.execute("SELECT 1 FROM index_reviews WHERE doc_id=? AND fp=? AND candidate=?",
                                (*scope, candidate)).fetchone():
                    raise PdfError("This candidate was already reviewed. Refresh the results.")
                conn.execute("INSERT INTO index_reviews(doc_id,fp,candidate,node_id) VALUES (?,?,?,?)",
                             (*scope, candidate, node))
        else:
            updated = conn.execute("""UPDATE knowledge_nodes SET
                name=?,origin=?,summary=?,aliases=?,page=?,quote=?,bbox=?
                WHERE doc_id=? AND fp=? AND id=?""", (*fields, *scope, node))
            if not updated.rowcount:
                raise PdfError("Unknown concept")
        return node

    if op == "link":
        return pdf_relations.edit(conn, scope, data)[0]

    if op == "remove":
        changed = conn.execute("DELETE FROM knowledge_nodes WHERE doc_id=? AND fp=? AND id=?", (*scope, node))
        if changed.rowcount:
            from pdf_mastery import purge_card_assessments

            purge_card_assessments(conn, *scope, node)
    elif op in ("learn", "review", "mention"):
        stage = {"learn": 0, "review": 1, "mention": 2}[op]
        changed = conn.execute("""UPDATE knowledge_nodes
            SET stage=min(2,stage+1), mentions=mentions+(stage=2)
            WHERE doc_id=? AND fp=? AND id=? AND stage=?""", (*scope, node, stage))
    elif op == "review_rollback":
        stage = data.get("expected_stage")
        if type(stage) is not int or stage not in (1, 2):
            raise PdfError("Choose a learned or reviewed card to roll back.")
        changed = conn.execute("""UPDATE knowledge_nodes SET stage=stage-1
            WHERE doc_id=? AND fp=? AND id=? AND stage=?""", (*scope, node, stage))
        if changed.rowcount:
            from pdf_mastery import invalidate_progress

            invalidate_progress(conn, *scope, node, stage)
    else:
        raise PdfError("Unknown knowledge action")
    if not changed.rowcount:
        raise PdfError("Unknown concept or invalid learning stage")
    return node


def read_graph(conn: sqlite3.Connection, doc_id: str, fp: str, *, only_node=None) -> tuple[list[dict], list[dict]]:
    """Read one edition in the caller's existing transaction."""
    scope = (doc_id, fp)
    # Keep the full and single-card queries separate so SQLite can use the
    # complete primary key for deltas rather than scanning the whole edition.
    if only_node is None:
        rows = conn.execute("""SELECT id,name,origin,summary,aliases,page,quote,bbox,stage,mentions
            FROM knowledge_nodes WHERE doc_id=? AND fp=? ORDER BY rowid""", scope)
    else:
        rows = conn.execute("""SELECT id,name,origin,summary,aliases,page,quote,bbox,stage,mentions
            FROM knowledge_nodes WHERE doc_id=? AND fp=? AND id=?""", (*scope, only_node))
    nodes = [dict(r) for r in rows]
    for node in nodes:
        node["bbox"] = json.loads(node["bbox"])
    if pdf_db.has_index_schema_ro(conn):
        by_id = {node["id"]: node for node in nodes}
        if only_node is None:
            evidence = conn.execute("""SELECT node_id,page,quote,bbox,role FROM knowledge_evidence
                WHERE doc_id=? AND fp=? ORDER BY page,rowid""", scope)
        else:
            evidence = conn.execute("""SELECT node_id,page,quote,bbox,role FROM knowledge_evidence
                WHERE doc_id=? AND fp=? AND node_id=? ORDER BY page,rowid""", (*scope, only_node))
        for row in evidence:
            entry = dict(row)
            node = by_id[entry.pop("node_id")]
            entry["bbox"] = json.loads(entry["bbox"])
            node.setdefault("evidence", []).append(entry)
    if only_node is not None:
        return nodes, []
    return nodes, pdf_relations.read_links(conn, scope)


def request(conn: sqlite3.Connection, doc_id: str, fp: str, data: dict, *, suggestions=False) -> dict:
    scope = (doc_id, fp)
    write = data.get("op") != "read"
    conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
    try:
        if not conn.execute("SELECT 1 FROM documents WHERE id=? AND fp=?", scope).fetchone():
            raise PdfError("Document changed. Reopen the PDF.")
        row = conn.execute("SELECT revision FROM knowledge_graphs WHERE doc_id=? AND fp=?", scope).fetchone()
        revision = row[0] if row else 0
        selected = None
        link_edit = {}
        if suggestions and data.get("op") == "commit_agent_links":
            from pdf_card_agent import selected_links
            data = selected_links(conn, scope, data)
        link_commit = suggestions and data.get("op") == "commit_link_suggestions"
        if link_commit:
            identity = pdf_relations.commit_identity(data)
            saved = pdf_relations.committed(conn, scope, identity)
            if saved is not None:
                # Lookup happens before the stale-revision check. Return a current
                # snapshot but distinguish its revision from this save's revision.
                nodes, edges = read_graph(conn, doc_id, fp)
                conn.execute("COMMIT")
                result = {"ok": True, "nodes": nodes, "edges": edges, "revision": revision,
                          "selected": saved["selected"], "link_committed_revision": saved["revision"],
                          "link_replayed": True}
                if saved["undo_token"] and saved["revision"] == revision:
                    result["link_undo"] = saved["undo_token"]
                return result
        if write:
            if type(data.get("revision")) is not int or data["revision"] != revision:
                raise PdfError("Graph changed in another window. Reopen the map.")
            if not row:
                conn.execute("INSERT INTO knowledge_graphs(doc_id,fp) VALUES (?,?)", scope)
            if data.get("op") in pdf_relations.MUTATIONS:
                selected, link_edit = pdf_relations.edit(conn, scope, data, revision)
            elif link_commit:
                import pdf_link_suggestions
                selected, link_edit = pdf_link_suggestions.commit(conn, scope, data)
            else:
                selected = _mutate(conn, scope, data)
            conn.execute("UPDATE knowledge_graphs SET revision=revision+1 WHERE doc_id=? AND fp=?", scope)
            from pdf_mastery import invalidate_agent_pending
            invalidate_agent_pending(conn, *scope)
            revision += 1
        if data.get("delta") is True and data.get("op") in ("skip", "restore"):
            conn.execute("COMMIT")
            return {"ok": True, "revision": revision, "unchanged_graph": True}
        if data.get("delta") is True and data.get("op") in (
            "add", "edit", "pin", "unpin", "learn", "review", "mention", "review_rollback",
        ):
            nodes, _ = read_graph(conn, doc_id, fp, only_node=selected)
            conn.execute("COMMIT")
            return {"ok": True, "revision": revision, "changed_node": nodes[0], "selected": selected}
        nodes, edges = read_graph(conn, doc_id, fp)
        result = {"ok": True, "nodes": nodes, "edges": edges, "revision": revision, "selected": selected}
        if link_commit:
            token = pdf_relations.remember_commit(conn, scope, identity, revision, selected, link_edit)
            result["link_committed_revision"] = revision
            if token:
                result["link_undo"] = token
        conn.execute("COMMIT")
        if link_edit and not link_commit:
            result["link_undo"] = pdf_relations.remember(scope, revision, selected, link_edit)
        return result
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
