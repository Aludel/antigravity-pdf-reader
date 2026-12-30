"""Library, annotation, and manual Markdown merge requests from the reader."""

from pdf_db import PdfError


def ensure_book_project(store, p: dict) -> dict:
    import pdf_project

    doc = store._require_doc(str(p.get("doc") or ""))
    return pdf_project.ensure_book_project(doc, refresh_status=True)


def list_docs(store, _params: dict) -> dict:
    return {"docs": store.list_docs(), "notesRoot": str(store.NOTES_ROOT)}


def get_doc(store, p: dict) -> dict:
    doc = store.get_doc(str(p.get("doc") or ""))
    if "verify_fp" in p:
        # Verify the file without re-registering a replacement or returning its path.
        try:
            if doc and doc["fp"] == p["verify_fp"] and store._verified_book(doc):
                # PDF.js posts the page count asynchronously after registration.
                return {"verified_pages": store._resolve_doc_page_count(doc)}
        except OSError:
            pass
        return {"verified_pages": None}
    return {"doc": store.public_doc(doc)}


def register_doc(store, p: dict) -> dict:
    touch = bool(p.get("touch", True))
    path = str(p.get("path") or "").strip()
    if not path and p.get("doc"):
        existing = store._require_doc(str(p.get("doc")))
        path = existing["path"]
    doc = store.register_doc(path, touch=touch)
    return {"doc": store.public_doc(doc)}


def update_doc(store, p: dict) -> dict:
    doc_id = str(p.get("doc") or "")
    fp = p.get("fp")
    patch = p.get("patch") if isinstance(p.get("patch"), dict) else {
        k: p[k] for k in store.META_FIELDS if k in p
    }
    updated = store.update_doc_meta(
        doc_id, patch, fp=str(fp) if fp is not None else None, last_page_intent=p.get("last_page_intent"),
    )
    return {"doc": store.public_doc(updated)}


def forget_doc(store, p: dict) -> dict:
    return {"ok": store.forget_doc(str(p.get("doc") or ""))}


def load_doc_bundle(store, p: dict) -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    import pdf_project

    pdf_project.refresh_status_best_effort_by_id(doc["id"], expected_fp=doc.get("fp"), ensure=True)
    md = store.visible_notes_markdown(doc)
    return {**store._reader_snapshot(doc["id"]), "mdPath": str(md) if md else ""}


def save_upload(store, p: dict) -> dict:
    return store.save_upload(
        str(p.get("name") or "document.pdf"),
        str(p.get("data_base64") or ""),
        temp_path=str(p.get("temp_path") or ""),
    )


def poll_sigs(store, p: dict) -> dict:
    return store.poll_sigs(str(p.get("doc") or ""))


def load_items(store, p: dict) -> dict:
    return store._reader_snapshot(str(p.get("doc") or ""))


def upsert_item(store, p: dict) -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    raw_item = p.get("item") if isinstance(p.get("item"), dict) else {}
    img_b64 = p.get("image_base64")
    sync = {}
    item = store.upsert_item(
        doc["id"],
        raw_item,
        expected_fp=p.get("fp"),
        expected_version=(p.get("expected_version") or "") if raw_item.get("id") else None,
        restore=p.get("restore") is True,
        author=str(raw_item.get("author") or "user"),
        image_base64=str(img_b64) if img_b64 else None,
        sync=sync,
    )
    return {**sync, "item": item, "sig": store.items_sig(doc["id"])}


def delete_item(store, p: dict) -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    sync = {}
    gone = store.delete_item(
        doc["id"], str(p.get("id") or ""), sync=sync, expected_fp=p.get("fp"),
        expected_version=(p.get("expected_version") or "") if "fp" in p else None,
    )
    return {**sync, "item": gone, "sig": store.items_sig(doc["id"])}


def save_anchor(store, p: dict) -> dict:
    sync = {}
    ok = store.save_anchor(
        str(p.get("doc") or ""),
        str(p.get("fp") or ""),
        str(p.get("id") or ""),
        p.get("rects"),
        expected_version=p.get("expected_version"),
        sync=sync,
    )
    return {"ok": ok, **sync}


def write_markdown(store, p: dict) -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    sync = {}
    md = store.write_markdown(doc["id"], sync=sync, expected_fp=p.get("fp") or doc["fp"])
    return {"path": str(md) if md else "", **sync,
            "original": str(store.markdown_path(doc))}


def export_annotated_pdf(store, p: dict) -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    import pdf_export

    if p.get("fp") is not None and p["fp"] != doc.get("fp"):
        raise PdfError("Document changed. Reopen the PDF before exporting.")
    return pdf_export.export_annotated_pdf(
        doc, output_path=str(p.get("output_path") or ""), options=p.get("options"),
        deadline_ms=p.get("deadline_ms")
    )


def read_ocr_cache(store, p: dict) -> dict:
    doc_id = str(p.get("doc") or "")
    doc = store.get_doc(doc_id)
    try:
        page = int(p.get("page") or 1)
    except (TypeError, ValueError):
        page = 1
    fp = doc.get("fp") if doc else None
    if p.get("fp") is not None and p["fp"] != fp:
        raise PdfError("Document changed. Reopen the PDF.")
    return store.read_ocr_cache_page(doc_id, page, fp=fp)


def read_native_annots(store, p: dict) -> dict:
    doc = store._require_doc(str(p.get("doc") or ""))
    fp = p.get("fp")
    if not fp or fp != doc["fp"]:
        return {"document_changed": True, "items": []}
    import pdf_index
    import pdf_layout  # lazy import to keep cold start <20ms

    try:
        signature = pdf_index._signature(doc["path"])
        if not store._verified_book(doc) or pdf_index._signature(doc["path"]) != signature:
            return {"document_changed": True, "items": []}
        items = pdf_layout.read_native_annots(doc["path"])
        after = store.get_doc(doc["id"])
        if (pdf_index._signature(doc["path"]) != signature or not after
                or after["fp"] != fp or after["path"] != doc["path"]):
            return {"document_changed": True, "items": []}
    except OSError:
        return {"document_changed": True, "items": []}
    return {"items": items}


def notes_my_read(store, p: dict) -> dict:
    return store.notes_my_read(str(p.get("doc") or ""))


def notes_my_write(store, p: dict) -> dict:
    return store.notes_my_write(
        str(p.get("doc") or ""),
        my_notes=str(p.get("my_notes") or ""),
        base_my_notes_version=str(p.get("base_my_notes_version") or ""),
        expected_draft_version=int(p.get("expected_draft_version") or 0),
    )


def notes_my_confirm(store, p: dict) -> dict:
    return store.notes_my_confirm(
        str(p.get("doc") or ""),
        expected_draft_version=int(p.get("expected_draft_version") or 0),
        expected_merged_md_hash=str(p.get("expected_merged_md_hash") or ""),
        merged_text=p.get("merged_text") if isinstance(p.get("merged_text"), str) else None,
    )


ROUTES = {
    "ensure_book_project": ensure_book_project,
    "list_docs": list_docs,
    "get_doc": get_doc,
    "register_doc": register_doc,
    "update_doc": update_doc,
    "forget_doc": forget_doc,
    "load_doc_bundle": load_doc_bundle,
    "save_upload": save_upload,
    "poll_sigs": poll_sigs,
    "load_items": load_items,
    "upsert_item": upsert_item,
    "delete_item": delete_item,
    "save_anchor": save_anchor,
    "write_markdown": write_markdown,
    "export_annotated_pdf": export_annotated_pdf,
    "read_ocr_cache": read_ocr_cache,
    "read_native_annots": read_native_annots,
    "notes_my_read": notes_my_read,
    "notes_my_write": notes_my_write,
    "notes_my_confirm": notes_my_confirm,
}
