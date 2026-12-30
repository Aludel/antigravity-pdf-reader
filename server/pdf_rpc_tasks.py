"""Reader chat, material tray handoffs and annotation task requests."""

import re

from pdf_db import PdfError


def reader_chat(_store, p: dict) -> dict:
    import pdf_chat

    return pdf_chat.reader(p)


def tray_list(store, p: dict) -> dict:
    return store.tray_list(
        str(p.get("doc") or ""), selected_only=bool(p.get("selected_only", False)), expected_fp=p.get("fp"),
    )


def tray_add(store, p: dict) -> dict:
    return store.tray_add(
        str(p.get("doc") or ""),
        int(p.get("page") or 1),
        kind=str(p.get("kind") or "area"),
        quote=str(p.get("quote") or ""),
        bbox=p.get("bbox"),
        image_base64=p.get("image_base64") or p.get("image_data_url"),
        expected_fp=p.get("fp"),
    )


def tray_update(store, p: dict) -> dict:
    return store.tray_update(
        str(p.get("doc") or ""),
        str(p.get("id") or ""),
        selected=p.get("selected"),
        expected_sig=p.get("expected_sig"), expected_fp=p.get("fp"),
        sort_order=int(p["sort_order"]) if p.get("sort_order") is not None else None,
    )


def tray_remove(store, p: dict) -> dict:
    return store.tray_remove(
        str(p.get("doc") or ""), str(p.get("id") or ""),
        expected_sig=p.get("expected_sig"), expected_fp=p.get("fp"),
    )


def tray_clear(store, p: dict) -> dict:
    return store.tray_clear(
        str(p.get("doc") or ""), only_selected=bool(p.get("only_selected", False)),
        expected_sig=p.get("expected_sig"), expected_fp=p.get("fp"),
    )


def tray_handoff(store, p: dict) -> dict:
    if not isinstance(p.get("fp"), str) or not re.fullmatch(r"[0-9a-f]{64}", p["fp"]):
        raise PdfError("PDF edition is required. Reopen the book before sharing.")
    if (not isinstance(p.get("expected_sig"), str)
            or not re.fullmatch(r"db:[0-9]+", p["expected_sig"])):
        raise PdfError("A tray version is required. Review the current selection before sharing.")
    ids = p.get("tray_ids")
    if (not isinstance(ids, list) or not ids
            or any(not isinstance(tid, str) or not store.ITEM_ID_RE.fullmatch(tid) for tid in ids)
            or len(ids) != len(set(ids))):
        raise PdfError("Select and review the tray materials before sharing.")
    return store.tray_handoff(
        str(p.get("doc") or ""),
        prompt=str(p.get("prompt") or ""),
        tray_ids=ids,
        ttl_seconds=int(p.get("ttl_seconds") or store.CHAT_HANDOFF_TTL_SECONDS),
        request_token=p.get("request_token"), expected_fp=p["fp"], expected_sig=p["expected_sig"],
    )


def ai_task_create(store, p: dict) -> dict:
    selection_fields = {}
    if "single_selection" in p:
        if (not isinstance(p["single_selection"], dict)
                or any(k in ("tray_ids", "annotation_binding", "auto_annotate") or k.startswith("anchor_")
                       for k in p)):
            raise PdfError("Single selection cannot be combined with tray, anchor or automatic annotation fields.")
        selection_fields = {
            "single_selection": p["single_selection"], "single_destination": p.get("single_destination"),
            "stage_capture": store._stage_single_capture, "reader_view_id": p.get("reader_view_id"),
        }
    return store.ai_task_create(
        str(p.get("doc") or ""),
        execution_mode=str(p.get("execution_mode") or "mcp"),
        target_mode=str(p.get("target_mode") or "pdf_annotation"),
        prompt=p.get("prompt") if selection_fields else str(p.get("prompt") or ""),
        tray_ids=p.get("tray_ids"),
        anchor_page=int(p.get("anchor_page") or 0),
        anchor_bbox=p.get("anchor_bbox"),
        anchor_quote=str(p.get("anchor_quote") or ""),
        owner_id=p.get("owner_id"),
        lease_seconds=int(p.get("lease_seconds") or 90),
        idempotency_key=p.get("idempotency_key"),
        retry_of=p.get("retry_of"), requested_fp=p.get("fp"),
        annotation_binding=p.get("annotation_binding"),
        ttl_seconds=int(p.get("ttl_seconds") or store.MCP_TASK_TTL_SECONDS),
        **selection_fields,
    )


def ai_claim_direct(store, p: dict) -> dict:
    return store.ai_claim_direct(
        str(p.get("id") or ""), str(p.get("owner_id") or ""),
        str(p.get("reader_view_id") or ""), str(p.get("single_destination") or ""),
    )


def ai_revoke_view(store, p: dict) -> dict:
    return store.ai_revoke_view(str(p.get("doc") or ""), str(p.get("fp") or ""), str(p.get("reader_view_id") or ""))


def ai_task_update(store, p: dict) -> dict:
    return store.ai_task_update(
        str(p.get("id") or ""),
        owner_id=p.get("owner_id"),
        expected_status=str(p.get("expected_status") or ""),
        stage=str(p.get("stage") or ""),
        lease_seconds=int(p.get("lease_seconds") or 90),
    )


def ai_task_list(store, p: dict) -> dict:
    return {
        "tasks": store.ai_task_list(
            doc_id=str(p.get("doc") or "") or None,
            active_only=bool(p.get("active_only", True)),
            target_mode=str(p.get("target_mode") or "") or None,
        )
    }


def ai_task_get(store, p: dict) -> dict:
    return {"task": store.ai_task_get(str(p.get("id") or ""))}


def ai_task_cancel(store, p: dict) -> dict:
    return store.ai_task_cancel(
        str(p.get("id") or ""),
        doc_id=str(p.get("doc") or "") or None,
        owner_id=str(p.get("owner_id")) if p.get("owner_id") is not None else None,
    )


def ai_task_fail(store, p: dict) -> dict:
    return store.ai_task_fail(
        str(p.get("id") or ""),
        error_msg=str(p.get("error_msg") or "error"),
        owner_id=p.get("owner_id"),
        result_text=str(p.get("result_text") or ""),
    )


def ai_task_expire_stale(store, _params: dict) -> dict:
    return {"expired": store.ai_task_expire_stale()}


def ai_task_complete(store, p: dict) -> dict:
    return store.ai_task_complete(
        str(p.get("id") or ""),
        comment=str(p.get("comment") or ""),
        quote=str(p.get("quote") or ""),
        bbox=p.get("bbox"),
        color=str(p.get("color") or "yellow"),
        page=int(p.get("page") or 0),
        owner_id=p.get("owner_id"),
        author=p.get("author"),
    )


ROUTES = {
    "reader_chat": reader_chat,
    "tray_list": tray_list,
    "tray_add": tray_add,
    "tray_update": tray_update,
    "tray_remove": tray_remove,
    "tray_clear": tray_clear,
    "tray_handoff": tray_handoff,
    "ai_task_create": ai_task_create,
    "ai_claim_direct": ai_claim_direct,
    "ai_revoke_view": ai_revoke_view,
    "ai_task_update": ai_task_update,
    "ai_task_list": ai_task_list,
    "ai_task_get": ai_task_get,
    "ai_task_cancel": ai_task_cancel,
    "ai_task_fail": ai_task_fail,
    "ai_task_expire_stale": ai_task_expire_stale,
    "ai_task_complete": ai_task_complete,
}
