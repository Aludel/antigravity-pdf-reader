"""Index, graph and knowledge-map requests from the reader."""

import contextlib

import pdf_db
from pdf_db import PdfError


def _verified_doc(store, p: dict, message: str = "Document changed. Reopen the PDF.") -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    if not doc.get("fp") or p.get("fp") != doc["fp"] or not store._verified_book(doc):
        raise PdfError(message)
    return doc


def graph_run(store, p: dict) -> dict:
    import pdf_graph

    doc = store._require_doc(str(p.get("doc") or ""))
    if not doc.get("fp") or doc["fp"] != p.get("fp"):
        raise PdfError("PDF changed. Reopen before generating.")
    return pdf_graph.reader(doc, p)


def graph_batch(_store, p: dict) -> dict:
    import pdf_graph

    return pdf_graph.batch(p["token"], p.get("step"), p.get("proposal"), mode="direct")


def book_index(store, p: dict) -> dict:
    import pdf_index

    doc = store._require_doc(str(p.get("doc") or ""))
    if not doc.get("fp") or doc["fp"] != p.get("fp"):
        raise PdfError("Document changed. Reopen the PDF.")
    with contextlib.closing(store._open_rw()) as conn:
        return pdf_index.request(conn, doc, p)


def knowledge_mastery(store, p: dict) -> dict:
    import pdf_mastery

    doc = _verified_doc(store, p)
    open_conn = store._open_ro if p.get("op", "read") == "read" else store._open_rw
    with contextlib.closing(open_conn()) as conn:
        if conn is None:
            raise PdfError("Open the knowledge map before assessing.")
        result = pdf_mastery.request(conn, doc, p, verify=store._verified_book)
    if result.get("changed"):
        import pdf_project

        pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc["fp"], ensure=False)
    return result


def agent_links(store, p: dict) -> dict:
    import pdf_card_agent
    import pdf_knowledge

    doc = _verified_doc(store, p, "Document changed. Reopen before linking concepts.")
    if p.get("op") == "accept":
        try:
            with contextlib.closing(store._open_rw()) as conn:
                result = pdf_knowledge.request(conn, doc["id"], doc["fp"],
                    {"op": "commit_agent_links", "request": p.get("request"), "ids": p.get("ids")},
                    suggestions=True)
        except PdfError as exc:
            # The transaction rolled back or was refused before committing.
            # Transport or post-commit failures intentionally lack this marker.
            return {"ok": False, "transaction_rejected": True, "error": str(exc)}
        if not result.get("link_replayed"):
            import pdf_project
            pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc["fp"], ensure=True)
        return {"ok": True, "graph": result}
    open_conn = store._open_ro if p.get("op") in ("preview", "status") else store._open_rw
    with contextlib.closing(open_conn()) as conn:
        return pdf_card_agent.link_request(conn, doc, p)


def knowledge_links(store, p: dict) -> dict:
    # This RPC is called by the reader gateway, never exposed as an MCP tool.
    import pdf_knowledge
    import pdf_learning_budget
    import pdf_link_suggestions

    doc = _verified_doc(store, p, "Document changed. Reopen before linking concepts.")
    scope = doc["id"], doc["fp"]
    op = p.get("op")
    if op in ("prepare", "reserve", "commit"):
        pdf_link_suggestions.check_range(p.get("first"), p.get("last"), store._resolve_doc_page_count(doc))
    if op in ("budget", "prepare", "validate"):
        with contextlib.ExitStack() as stack:
            conn = store._open_ro()
            if op == "budget":
                return pdf_learning_budget.summary(stack.enter_context(contextlib.closing(conn)) if conn else None)
            if conn is None:
                raise PdfError("Open the knowledge map first.")
            stack.callback(conn.close)
            conn.execute("BEGIN")
            if op == "prepare":
                return pdf_link_suggestions.prepare(conn, scope, p)
            return pdf_link_suggestions.validate(conn, scope, p)
    if op == "reserve":
        with contextlib.closing(store._open_rw()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            pdf_link_suggestions._snapshot(conn, scope, p["node"], p["revision"])
            return pdf_learning_budget.reserve(conn)
    if op == "commit":
        with contextlib.closing(store._open_rw()) as conn:
            result = pdf_knowledge.request(
                conn, *scope, {**p, "op": "commit_link_suggestions"}, suggestions=True)
        import pdf_project

        if not result.get("link_replayed"):
            pdf_project.refresh_status_best_effort_by_id(scope[0], expected_fp=scope[1], ensure=True)
        return result
    raise PdfError("Unknown connection suggestion action.")


def knowledge(store, p: dict) -> dict:
    import pdf_knowledge

    doc = _verified_doc(store, p)
    if (p.get("op") in ("pin", "unpin") or (p.get("op") in ("add", "edit") and p.get("origin") != "supplement")):
        p["page"] = store._validate_doc_page(doc, p.get("page"))
    if p.get("bbox") is not None:
        rects = store.clean_rects([p["bbox"]])
        if not rects:
            raise PdfError("Invalid source area")
        p["bbox"] = rects[0]
    if p.get("op") == "read":
        with contextlib.ExitStack() as stack:
            conn = store._open_ro()
            if conn is not None:
                stack.callback(conn.close)
            if conn is None or not pdf_db.has_knowledge_schema_ro(conn):
                return {"ok": True, "nodes": [], "edges": [], "revision": 0}
            return pdf_knowledge.request(conn, doc["id"], doc["fp"], p)
    with contextlib.closing(store._open_rw()) as conn:
        res = pdf_knowledge.request(conn, doc["id"], doc["fp"], p)
    if not res.get("unchanged_graph"):
        import pdf_project
        pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc.get("fp"), ensure=True)
    return res


ROUTES = {
    "graph_run": graph_run,
    "graph_batch": graph_batch,
    "book_index": book_index,
    "knowledge_mastery": knowledge_mastery,
    "agent_links": agent_links,
    "knowledge_links": knowledge_links,
    "knowledge": knowledge,
}
