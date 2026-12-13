"""One local PDF export path for the reader and MCP. Never modify the source."""

from __future__ import annotations

import os
import tempfile
import time
from pathlib import Path

import pdf_appendix
import pdf_layout
import pdf_store
from pdf_store import PdfError

DEFAULTS = {
    "include_ai": True,
    "include_highlights": True,
    "include_annotations": True,
    "include_page_notes": True,
    "include_book_notes": False,
    "include_summary": False,
    "include_knowledge": False,
}


def _selected(items: list[dict], opts: dict, fp: str):
    for item in pdf_store.sort_items(items):
        kind = item["kind"]
        ai = kind in ("ai_note", "qa") or item.get("author") in ("agent", "ai_direct")
        if ai and not opts["include_ai"]:
            continue
        if kind == "note" and not opts["include_page_notes"]:
            continue
        if kind == "area" and not opts["include_annotations"]:
            continue
        if kind == "highlight":
            if not opts["include_annotations"]:
                item = {**item, "comment": ""}
            if not opts["include_highlights"]:
                if not str(item.get("comment") or "").strip():
                    continue
                item = {**item, "kind": "comment"}
        # Match the viewer: cached rectangles belong to the edition that anchored them.
        if item.get("anchor_fp") and item["anchor_fp"] != fp:
            item = {**item, "rects": []}
        yield item, ai


def _add_annotations(pdf, fz, selected: list[tuple[dict, bool]]) -> tuple[list[tuple[dict, bool]], list[int], int]:
    offsets = {}
    exported: list[tuple[dict, bool]] = []
    skipped_pages: list[int] = []
    unanchored_highlights = 0
    current_page_number, page, text_page, page_text = 0, None, None, ""
    for item, ai in selected:
        pno = int(item.get("page") or 1)
        if pno != current_page_number:
            # PyMuPDF TextPage belongs to the exact Page object, not merely
            # the same page number. Keep both together while writing a page.
            current_page_number, page, text_page, page_text = pno, pdf[pno - 1], None, ""
        w, h = page.rect.width, page.rect.height
        # Reader rectangles use the displayed page. PyMuPDF writes in unrotated coordinates.
        rects = [
            fz.Rect(x * w, y * h, (x + rw) * w, (y + rh) * h) * page.derotation_matrix
            for x, y, rw, rh in item.get("rects") or []
        ]
        kind = item["kind"]
        quote = pdf_store.one_line(item.get("quote"))
        body = str(item.get("comment") or "").strip()
        rgb = pdf_layout.PALETTE_RGB.get(item.get("color"), pdf_layout.PALETTE_RGB["yellow"])
        title = "AI" if ai else "PDF Reader"
        if kind == "highlight" and not rects:
            # PyMuPDF returns a flat list of rectangles for all matches, not
            # an occurrence per match. With no saved coordinates, use the
            # complete quote only if the page's text makes it unambiguous.
            if quote:
                if text_page is None:
                    text_page = page.get_textpage(flags=fz.TEXTFLAGS_SEARCH)
                    page_text = pdf_store.one_line(text_page.extractText())
                folded_page, folded_quote = page_text.casefold(), quote.casefold()
                match = folded_page.find(folded_quote)
                if quote in page_text and match >= 0 and folded_page.find(folded_quote, match + 1) == -1:
                    rects = page.search_for(quote, textpage=text_page)
            if not rects and (body or quote):
                unanchored_highlights += 1
        if kind == "highlight" and rects:
            annot = page.add_highlight_annot(rects)
            annot.set_info(title=title, content=body)
            annot.set_colors(stroke=rgb)
            annot.update()
        elif kind == "area" and rects:
            for rect in rects:
                annot = page.add_rect_annot(rect)
                annot.set_colors(stroke=rgb, fill=rgb)
                annot.set_opacity(0.22)
                annot.set_border(width=1.5)
                annot.set_info(title=title, content=body)
                annot.update()
        else:
            if kind == "qa":
                body = f"Q: {pdf_store.one_line(item.get('question'))}"
                if item.get("answer"):
                    body += f"\n\nA:\n{item['answer']}"
                rgb = pdf_layout.PALETTE_RGB["blue"]
            elif quote:
                body = f'"{quote}"\n\n{body}'.strip()
            if not body and kind == "area" and item.get("image"):
                body = f"Saved image from page {pno}. See the original page in PDF Reader."
            if not body:
                skipped_pages.append(pno)
                continue
            if rects:
                point = rects[0].tl
            else:
                idx = offsets.get(pno, 0)
                offsets[pno] = idx + 1
                rows = max(1, int((h - 48) / 26))
                point = fz.Point(max(0, w - 34 - 26 * (idx // rows)), 24 + 26 * (idx % rows))
                point *= page.derotation_matrix
            annot = page.add_text_annot(point, body)
            annot.set_info(title=title)
            annot.set_colors(stroke=rgb)
            annot.update()
        exported.append((item, ai))
    return exported, skipped_pages, unanchored_highlights


def _check_deadline(deadline_ms):
    if deadline_ms is not None and time.time_ns() // 1_000_000 >= deadline_ms:
        raise PdfError("PDF export timed out. No copy was published.")


def _save_copy(pdf, dest: Path, custom: bool, check_publish) -> Path:
    check_publish()
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, prefix=dest.stem[:40] + "-",
                                     suffix=".pdf", delete=False) as handle:
        tmp = Path(handle.name)
        identity = os.fstat(handle.fileno())
    keep = False
    try:
        pdf.save(str(tmp), garbage=3, deflate=True)
        identity = tmp.lstat()  # PyMuPDF can recreate the file during save.
        candidate = dest
        n = 1
        while True:
            check_publish()
            try:
                # Exclusive create is the publication guard, including for dangling symlinks.
                os.link(tmp, candidate)
            except FileExistsError as exc:
                if custom:
                    raise PdfError("PDF destination changed or already exists. Choose a new output_path.") from exc
                n += 1
                candidate = dest.with_name(f"{dest.stem} ({n}).pdf")
                continue
            except OSError as exc:
                if custom:
                    raise PdfError("Cannot safely create output_path. Try automatic naming.") from exc
                # This unique file was exclusively created. Never rename over another writer.
                check_publish()
                if not os.path.samestat(identity, tmp.lstat()):
                    raise PdfError("Temporary PDF changed.") from exc
                keep = True
                return tmp
            try:
                # Bracket the link itself: the source could change inside the syscall.
                check_publish()
                if not os.path.samestat(identity, candidate.lstat()):
                    raise PdfError("PDF destination changed during export.")
            except Exception:
                if candidate.exists() and os.path.samestat(identity, candidate.lstat()):
                    candidate.unlink()
                raise
            return candidate
    finally:
        if not keep and tmp.exists() and os.path.samestat(identity, tmp.lstat()):
            tmp.unlink(missing_ok=True)


def _source_version(src: Path) -> tuple:
    stat = src.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def export_annotated_pdf(doc: dict, output_path: str = "", options: dict | None = None,
                         *, deadline_ms: int | None = None) -> dict:
    _check_deadline(deadline_ms)
    if options is None:
        options = {}
    if not isinstance(options, dict) or any(k not in DEFAULTS or type(v) is not bool for k, v in options.items()):
        raise PdfError("Invalid PDF export options. Use boolean include_* fields.")
    opts = {**DEFAULTS, **options}
    src = Path(doc["path"]).resolve()
    if not src.is_file():
        raise PdfError("Source PDF missing. Reopen it before exporting.")
    version = _source_version(src)
    custom = bool(output_path.strip())
    if custom:
        dest = Path(pdf_store.normalize_input_path(output_path))
    else:
        stem = pdf_store.sanitize_file_stem(src.stem)
        dest = pdf_store.NOTES_ROOT / f"{stem}_annotated.pdf"
    if dest.resolve() == src or (dest.exists() and dest.samefile(src)):
        raise PdfError("Refusing to overwrite the source PDF. Provide a different output_path.")
    if dest.suffix.lower() != ".pdf":
        raise PdfError("PDF output_path must end in .pdf")
    if doc.get("fp") and pdf_store.fingerprint(str(src)) != doc["fp"]:
        raise PdfError("Source PDF missing or changed. Reopen it before exporting.")

    def check_publish():
        _check_deadline(deadline_ms)
        if _source_version(src) != version:
            raise PdfError("Source PDF changed while preparing the export. Reopen the PDF.")

    items, text, source, graph = pdf_store.pdf_export_snapshot(
        doc, opts["include_book_notes"], opts["include_knowledge"]
    )
    selected, skipped = [], []
    skipped_editions = 0
    with pdf_layout.open_fitz(str(src)) as pdf:
        check_publish()
        for item, ai in _selected(items, opts, doc.get("fp", "")):
            if not pdf_store.annotation_matches_edition(item, doc["fp"]):
                skipped_editions += 1
                continue
            page = int(item.get("page") or 1)
            if 1 <= page <= pdf.page_count:
                selected.append((item, ai))
            else:
                skipped.append(page)
        fz = pdf_layout.get_pymupdf()
        exported, unanchored_skipped, unanchored_highlights = _add_annotations(pdf, fz, selected)
        skipped.extend(unanchored_skipped)
        appendix = pdf_appendix.append_sections(
            pdf, fz, doc, text, exported if opts["include_summary"] else [], graph
        )
        path = _save_copy(pdf, dest, custom, check_publish)
    return {"path": str(path), "exported_items": len(exported), "book_notes_source": source,
            "skipped_editions": skipped_editions, "unanchored_highlights": unanchored_highlights,
            "skipped_items": len(skipped), "skipped_pages": sorted(set(skipped)), **appendix}
