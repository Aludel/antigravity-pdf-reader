#!/usr/bin/env python3
"""PyMuPDF layout extraction, BM25 multi-doc search, bbox cropping, and native /Annot I/O.

Pure read-only functions in this module NEVER write to disk, create directories,
delete files, or spawn subprocesses so that read-only MCP tools satisfy strict
AST static-safety verification. Only `export_annotated_pdf` performs file I/O.
"""

from __future__ import annotations

import bisect
import math
import os
import re
import secrets
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any, Callable

import pdf_store
from pdf_store import PdfError

SKIP_CHARS = {chr(0xAD), chr(0x2010), chr(0x2011), "-"}
_RE_DIGITS = re.compile(r"\d+")
_RE_LINE_HYPHEN = re.compile(r"[-\u00ad\u2010\u2011]\s*\n\s*")
_RE_TOKEN_CHUNK = re.compile(
    r"[a-z0-9]+|[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]+"
)

# Color mapping between plugin palette and PDF RGB tuples (0..1)
PALETTE_RGB: dict[str, tuple[float, float, float]] = {
    "yellow": (1.0, 0.88, 0.2),
    "red": (0.95, 0.28, 0.28),
    "green": (0.22, 0.80, 0.38),
    "blue": (0.25, 0.56, 0.95),
}

NATIVE_ANNOT_TYPES: dict[int, tuple[str, str]] = {
    8: ("highlight", "Highlight"),
    9: ("highlight", "Underline"),
    10: ("highlight", "Squiggly"),
    11: ("highlight", "StrikeOut"),
    0: ("note", "Text"),
    2: ("note", "FreeText"),
    4: ("area", "Square"),
}


# ---------------------------------------------------------------------------
# PyMuPDF loader
# ---------------------------------------------------------------------------


def get_pymupdf():
    try:
        import pymupdf  # PyMuPDF >= 1.24

        return pymupdf
    except ImportError:
        pass
    try:
        import warnings

        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            import fitz  # legacy PyMuPDF

        return fitz
    except ImportError:
        return None


def get_engine() -> str:
    return "pymupdf" if get_pymupdf() else "pypdf"


def open_fitz(path: str):
    fz = get_pymupdf()
    if not fz:
        raise PdfError("PyMuPDF is required for this operation (pip install pymupdf)")
    d = fz.open(path)
    if d.needs_pass and not d.authenticate(""):
        d.close()
        raise PdfError(
            "This PDF is password-protected; text extraction is unavailable. "
            "Ask the user to unlock it in the reader or provide an unlocked copy."
        )
    return d


# ---------------------------------------------------------------------------
# Text normalization & compact matching
# ---------------------------------------------------------------------------


def compact_with_map(text: str) -> tuple[str, list[int]]:
    chars: list[str] = []
    idx: list[int] = []
    for i, ch in enumerate(text):
        if ch.isspace() or ch in SKIP_CHARS:
            continue
        for c in unicodedata.normalize("NFKC", ch).lower():
            if c.isspace() or c in SKIP_CHARS:
                continue
            chars.append(c)
            idx.append(i)
    return "".join(chars), idx


def compact(text: str) -> str:
    return compact_with_map(text)[0]


def additional_ocr_text(native: str, ocr: str) -> str:
    """Keep novel OCR lines without removing short substrings or repeated scan-only lines."""
    if not native:
        return ocr

    def key(line: str) -> str:
        return "".join(unicodedata.normalize("NFC", line).split()).casefold()

    if key(native) == key(ocr):
        return ""
    native_lines = {key(line) for line in native.splitlines()}
    return "\n".join(line for line in ocr.splitlines() if key(line) not in native_lines).strip()


# ---------------------------------------------------------------------------
# Dual-column reordering & repeating header/footer denoising (pure read-only)
# ---------------------------------------------------------------------------


def _normalize_edge_template(text: str) -> str:
    return _RE_DIGITS.sub("#", pdf_store.one_line(text)).lower()


def _page_text_blocks(page: Any) -> tuple[float, float, list[tuple[float, float, float, float, str]]]:
    rect = page.rect
    w = float(rect.width) or 1.0
    h = float(rect.height) or 1.0
    x_off = float(rect.x0)
    y_off = float(rect.y0)
    blocks: list[tuple[float, float, float, float, str]] = []
    for blk in page.get_text("blocks") or []:
        if len(blk) < 7 or blk[6] != 0:
            continue
        txt = str(blk[4] or "").strip()
        if not txt:
            continue
        x0 = float(blk[0]) - x_off
        y0 = float(blk[1]) - y_off
        x1 = float(blk[2]) - x_off
        y1 = float(blk[3]) - y_off
        blocks.append((x0, y0, x1, y1, txt))
    return w, h, blocks


def _edge_tag(y0: float, y1: float, h: float, text: str) -> str | None:
    if len(text) > 180 or text.count("\n") > 2:
        return None
    if y1 < 0.085 * h:
        return "top"
    if y0 > 0.915 * h:
        return "bot"
    return None


def detect_running_templates(fitz_doc: Any, max_sample: int = 24) -> set[tuple[str, str]]:
    """Detect repeating header/footer templates across pages when total pages >= 4."""
    total = int(fitz_doc.page_count)
    if total < 4:
        return set()
    if total <= max_sample:
        sample_indices = list(range(total))
    else:
        step = (total - 1) / float(max_sample - 1)
        sample_indices = sorted({int(round(i * step)) for i in range(max_sample)})

    counts: Counter[tuple[str, str]] = Counter()
    for idx in sample_indices:
        _w, h, blocks = _page_text_blocks(fitz_doc[idx])
        seen_on_page: set[tuple[str, str]] = set()
        for _x0, y0, _x1, y1, txt in blocks:
            edge = _edge_tag(y0, y1, h, txt)
            if edge is None:
                continue
            tmpl = _normalize_edge_template(txt)
            if tmpl:
                seen_on_page.add((edge, tmpl))
        for key in seen_on_page:
            counts[key] += 1

    threshold = 0.45 * len(sample_indices)
    return {key for key, cnt in counts.items() if cnt >= threshold}


def _reorder_blocks(
    w: float,
    h: float,
    blocks: list[tuple[float, float, float, float, str]],
    running_templates: set[tuple[str, str]] | None = None,
) -> str:
    filtered: list[tuple[float, float, float, float, str]] = []
    for blk in blocks:
        x0, y0, x1, y1, txt = blk
        if running_templates:
            edge = _edge_tag(y0, y1, h, txt)
            if edge is not None and (edge, _normalize_edge_template(txt)) in running_templates:
                continue
        filtered.append(blk)

    if not filtered:
        return ""

    full_width: list[tuple[float, float, float, float, str]] = []
    narrow: list[tuple[float, float, float, float, str]] = []
    total_area = 0.0
    narrow_area = 0.0

    for blk in filtered:
        x0, y0, x1, y1, _txt = blk
        bw = max(0.0, x1 - x0)
        bh = max(1.0, y1 - y0)
        area = max(1.0, bw) * bh
        total_area += area
        if bw > 0.62 * w:
            full_width.append(blk)
        else:
            narrow.append(blk)
            narrow_area += area

    left_narrow = [b for b in narrow if b[2] <= 0.53 * w]
    right_narrow = [b for b in narrow if b[0] >= 0.47 * w]
    crossing_narrow = [b for b in narrow if b[0] < 0.47 * w and b[2] > 0.53 * w]

    is_dual_column = False
    if narrow and total_area > 0 and (narrow_area / total_area) >= 0.55:
        crossing_ratio = len(crossing_narrow) / float(len(narrow))
        if crossing_ratio < 0.10:
            if len(left_narrow) >= 2 and len(right_narrow) >= 2:
                is_dual_column = True
            elif len(left_narrow) >= 1 and len(right_narrow) >= 1:
                left_lines = sum(b[4].count("\n") + 1 for b in left_narrow)
                right_lines = sum(b[4].count("\n") + 1 for b in right_narrow)
                l_y0 = min(b[1] for b in left_narrow)
                l_y1 = max(b[3] for b in left_narrow)
                r_y0 = min(b[1] for b in right_narrow)
                r_y1 = max(b[3] for b in right_narrow)
                if left_lines >= 2 and right_lines >= 2 and max(l_y0, r_y0) < min(l_y1, r_y1):
                    is_dual_column = True

    if not is_dual_column:
        ordered = sorted(filtered, key=lambda b: (round(b[1] / 8.0), b[0]))
        return "\n".join(b[4] for b in ordered)

    # Dual-column band splitting around full-width blocks
    fw_sorted = sorted(full_width, key=lambda b: (b[1], b[0]))
    bands: list[list[tuple[float, float, float, float, str]]] = [[] for _ in range(len(fw_sorted) + 1)]
    for blk in narrow:
        ym = 0.5 * (blk[1] + blk[3])
        band_idx = len(fw_sorted)
        for i, fw in enumerate(fw_sorted):
            if ym < fw[1]:
                band_idx = i
                break
        bands[band_idx].append(blk)

    ordered_out: list[str] = []
    for i, band in enumerate(bands):
        if band:
            left_col = [b for b in band if 0.5 * (b[0] + b[2]) < 0.5 * w]
            right_col = [b for b in band if 0.5 * (b[0] + b[2]) >= 0.5 * w]
            left_col.sort(key=lambda b: (round(b[1] / 4.0), b[0]))
            right_col.sort(key=lambda b: (round(b[1] / 4.0), b[0]))
            ordered_out.extend(b[4] for b in left_col)
            ordered_out.extend(b[4] for b in right_col)
        if i < len(fw_sorted):
            ordered_out.append(fw_sorted[i][4])

    return "\n".join(ordered_out)


def extract_clean_page(
    fitz_doc: Any,
    pno: int,
    running_templates: set[tuple[str, str]] | None = None,
    clean_layout: bool = True,
) -> str:
    """Extract text for 1-based page `pno` from an open PyMuPDF document."""
    pg = fitz_doc[pno - 1]
    if not clean_layout:
        return pg.get_text("text", sort=True)
    w, h, blocks = _page_text_blocks(pg)
    return _reorder_blocks(w, h, blocks, running_templates=running_templates)


def extract_clean_pages(path: str, clean_layout: bool = True) -> list[str]:
    """Extract all pages from a PDF with optional dual-column reorder & header/footer denoising."""
    if get_pymupdf():
        with open_fitz(path) as d:
            if not clean_layout:
                return [page.get_text("text", sort=True) for page in d]
            running = detect_running_templates(d, max_sample=min(d.page_count, 48))
            out: list[str] = []
            for pno in range(1, d.page_count + 1):
                out.append(extract_clean_page(d, pno, running_templates=running, clean_layout=True))
            return out
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise PdfError("PyMuPDF or pypdf is required to read PDF text (pip install pymupdf)") from exc
    reader = PdfReader(path)
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception as exc:
            raise PdfError("This PDF is password-protected; text extraction is unavailable.") from exc
    out = []
    for page in reader.pages:
        try:
            out.append(page.extract_text() or "")
        except Exception:
            out.append("")
    return out


# ---------------------------------------------------------------------------
# Outline, TOC section attribution & embedded Page Labels (pure read-only)
# ---------------------------------------------------------------------------


def read_outline(path: str, doc: dict | None = None) -> dict[str, Any]:
    """Read metadata, embedded page labels summary, and TOC from a PDF."""
    if not os.path.exists(path):
        raise PdfError(f"PDF file not found on disk: {path}")
    toc: list[dict[str, Any]] = []
    meta: dict[str, Any] = {}
    pages = 0
    page_labels_summary: dict[str, Any] = {"has_labels": False, "rules": [], "sample": []}

    if get_pymupdf():
        with open_fitz(path) as f:
            pages = int(f.page_count)
            meta = {k: v for k, v in (f.metadata or {}).items() if v}
            raw_toc = f.get_toc(simple=True) or []
            offset = pdf_store.get_pdf_offset(doc)
            for item in raw_toc:
                lv, title, p = int(item[0]), str(item[1]), int(item[2])
                entry: dict[str, Any] = {"level": lv, "title": title, "page": p}
                if offset != 0 and p > 0:
                    entry["book_page"] = pdf_store.format_book_page(p, doc)
                toc.append(entry)
            try:
                raw_rules = f.get_page_labels() or []
            except Exception:
                raw_rules = []
            if raw_rules:
                rules = []
                inferred_offset: int | None = None
                for r in raw_rules[:30]:
                    sp = int(r.get("startpage", 0)) + 1
                    style = str(r.get("style") or "")
                    prefix = str(r.get("prefix") or "")
                    first_num = int(r.get("firstpagenum", 1))
                    rules.append(
                        {
                            "start_pdf_page": sp,
                            "style": style,
                            "prefix": prefix,
                            "first_page_num": first_num,
                        }
                    )
                    if inferred_offset is None and style == "D" and first_num == 1 and sp > 1 and not prefix:
                        inferred_offset = sp - 1
                sample = []
                for idx in range(min(pages, 10)):
                    try:
                        lbl = str(f[idx].get_label() or "")
                    except Exception:
                        lbl = ""
                    if lbl:
                        sample.append({"pdf_page": idx + 1, "label": lbl})
                page_labels_summary = {
                    "has_labels": True,
                    "rules": rules,
                    "sample": sample,
                    **({"inferred_pdf_offset": inferred_offset} if inferred_offset is not None else {}),
                }
    else:
        from pypdf import PdfReader

        reader = PdfReader(path)
        pages = len(reader.pages)
        meta = {k.lstrip("/"): str(v) for k, v in (reader.metadata or {}).items() if v}

        def walk(nodes: list, level: int) -> None:
            for node in nodes:
                if isinstance(node, list):
                    walk(node, level + 1)
                    continue
                try:
                    pno = reader.get_destination_page_number(node) + 1
                except Exception:
                    pno = 0
                toc.append({"level": level, "title": str(getattr(node, "title", "")), "page": pno})

        walk(reader.outline or [], 1)

    return {
        "pages": pages,
        "metadata": meta,
        "page_labels": page_labels_summary,
        "toc": toc,
    }


def build_toc_index(toc: list[dict[str, Any]]) -> tuple[list[int], list[str]]:
    """Build parallel sorted arrays `(pages, section_paths)` for O(log M) binary search."""
    if not toc:
        return [], []
    stack: list[tuple[int, str]] = []
    entries: list[tuple[int, str]] = []
    for item in toc:
        p = int(item.get("page") or 0)
        lv = max(1, int(item.get("level") or 1))
        title = pdf_store.one_line(item.get("title") or "")
        if p <= 0 or not title:
            continue
        while stack and stack[-1][0] >= lv:
            stack.pop()
        stack.append((lv, title))
        path_str = " > ".join(t for _, t in stack)
        entries.append((p, path_str))
    # Sort stably by page while preserving deepest heading order on the same page
    entries.sort(key=lambda e: e[0])
    pages = [e[0] for e in entries]
    paths = [e[1] for e in entries]
    return pages, paths


def section_for_page(toc_index: tuple[list[int], list[str]], page: int) -> str:
    pages, paths = toc_index
    if not pages:
        return ""
    pos = bisect.bisect_right(pages, int(page)) - 1
    if pos < 0:
        return ""
    return paths[pos]


# ---------------------------------------------------------------------------
# High-res local bbox cropping (pure read-only)
# ---------------------------------------------------------------------------


def validate_bbox(bbox: Any) -> list[float]:
    """Validate and clamp normalized `[x, y, w, h]` in 0..1."""
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        raise PdfError("bbox must be a 4-element list [x, y, w, h] with normalized values in 0..1")
    try:
        vals = [float(v) for v in bbox]
    except (TypeError, ValueError) as exc:
        raise PdfError("bbox elements must be finite numbers") from exc
    if not all(math.isfinite(v) for v in vals):
        raise PdfError("bbox elements must be finite numbers")
    x = max(0.0, min(1.0, vals[0]))
    y = max(0.0, min(1.0, vals[1]))
    w = max(0.0, vals[2])
    h = max(0.0, vals[3])
    x1 = min(1.0, x + w)
    y1 = min(1.0, y + h)
    w = x1 - x
    h = y1 - y
    if w <= 0.001 or h <= 0.001:
        raise PdfError("bbox width and height must be positive within page bounds [0..1]")
    return [round(x, 4), round(y, 4), round(w, 4), round(h, 4)]


def crop_page_png(
    path: str,
    page: int,
    bbox: list[float],
    dpi: int = 280,
    max_side: int = 2400,
) -> tuple[bytes, int, int, list[float]]:
    """Vector-resample normalized `[x, y, w, h]` crop from `page` to PNG bytes."""
    clean = validate_bbox(bbox)
    x, y, w, h = clean
    fz = get_pymupdf()
    if not fz:
        raise PdfError("Cropping page images requires PyMuPDF (pip install pymupdf)")
    with open_fitz(path) as f:
        if not 1 <= page <= f.page_count:
            raise PdfError(f"Page number out of range: this PDF has {f.page_count} pages")
        pg = f[page - 1]
        rect = pg.rect
        clip = fz.Rect(
            rect.x0 + x * rect.width,
            rect.y0 + y * rect.height,
            rect.x0 + (x + w) * rect.width,
            rect.y0 + (y + h) * rect.height,
        )
        longest = max(clip.width, clip.height) or 1.0
        eff_dpi = int(min(max(int(dpi), 50), max_side * 72 / longest))
        pix = pg.get_pixmap(dpi=max(eff_dpi, 50), clip=clip)
        return pix.tobytes("png"), int(pix.width), int(pix.height), clean


# ---------------------------------------------------------------------------
# Pure-Python BM25 + Exact Phrase + TOC Multi-Doc Search (pure read-only)
# ---------------------------------------------------------------------------


def tokenize_bm25(text: str) -> list[str]:
    """Tokenize NFKC+lowercased text into EN alphanumeric words + CJK unigrams & bigrams."""
    cleaned = _RE_LINE_HYPHEN.sub("", str(text or ""))
    norm = unicodedata.normalize("NFKC", cleaned).lower()
    tokens: list[str] = []
    for m in _RE_TOKEN_CHUNK.finditer(norm):
        chunk = m.group(0)
        if chunk[0].isascii():
            tokens.append(chunk)
        else:
            n = len(chunk)
            for i in range(n):
                tokens.append(chunk[i])
                if i + 1 < n:
                    tokens.append(chunk[i : i + 2])
    return tokens


def _make_token_snippet(text: str, query_tokens: list[str], window: int = 70) -> str:
    if not text:
        return ""
    norm_text = unicodedata.normalize("NFKC", text)
    low = norm_text.lower()
    # Prefer longer/more specific query tokens for snippet anchoring
    ordered_q = sorted(set(query_tokens), key=lambda t: (-len(t), t))
    anchor_pos = -1
    anchor_len = 0
    for tok in ordered_q:
        pos = low.find(tok)
        if pos >= 0:
            anchor_pos = pos
            anchor_len = len(tok)
            break
    if anchor_pos < 0:
        return pdf_store.clip(pdf_store.one_line(norm_text), 160)
    a = max(0, anchor_pos - window)
    b = min(len(norm_text), anchor_pos + anchor_len + window)
    left = pdf_store.one_line(norm_text[a:anchor_pos])
    mid = pdf_store.one_line(norm_text[anchor_pos : anchor_pos + anchor_len])
    right = pdf_store.one_line(norm_text[anchor_pos + anchor_len : b])
    return f"…{left}[[{mid}]]{right}…"


def search_documents(
    docs: list[dict],
    query: str,
    max_results: int = 20,
    get_page_texts_fn: Callable[[dict], list[str]] | None = None,
    get_ocr_texts_fn: Callable[[dict], dict[int, str]] | None = None,
) -> dict[str, Any]:
    """BM25 (k1=1.5, b=0.75) + exact phrase boost + TOC section attribution across 1+ docs."""
    q_compact = compact(query)
    q_tokens = tokenize_bm25(query)
    if not q_compact and not q_tokens:
        raise PdfError("Search query is empty")

    unique_q_tokens = list(dict.fromkeys(q_tokens))
    # Collect corpus pages
    corpus: list[dict[str, Any]] = []
    df: Counter[str] = Counter()
    total_dl = 0

    for d in docs:
        if get_page_texts_fn is not None:
            texts = get_page_texts_fn(d)
        else:
            texts = extract_clean_pages(d["path"], clean_layout=True)

        # Read TOC once per doc (best-effort)
        toc_index: tuple[list[int], list[str]] = ([], [])
        try:
            outline = read_outline(d["path"], d)
            toc_index = build_toc_index(outline.get("toc") or [])
        except Exception:
            pass

        ocr = get_ocr_texts_fn(d) if get_ocr_texts_fn else {}
        for pno, raw_text in enumerate(texts, start=1):
            # Mixed scans may have a native header and only an image body.
            # Count overlapping terms once, and never match across layers.
            layers = [raw_text or ""]
            tf = Counter(tokenize_bm25(layers[0]))
            if ocr.get(pno):
                layers.append(ocr[pno])
                tf |= Counter(tokenize_bm25(ocr[pno]))
            dl = sum(tf.values())
            total_dl += dl
            for t in unique_q_tokens:
                if t in tf:
                    df[t] += 1
            corpus.append(
                {
                    "doc": d,
                    "page": pno,
                    "layers": layers,
                    "tf": tf,
                    "dl": dl,
                    "toc_index": toc_index,
                }
            )

    n_pages = len(corpus)
    avgdl = (total_dl / float(n_pages)) if n_pages > 0 else 1.0
    if avgdl <= 0:
        avgdl = 1.0

    k1 = 1.5
    b = 0.75
    idf: dict[str, float] = {
        t: math.log(((n_pages - df[t] + 0.5) / (df[t] + 0.5)) + 1.0)
        for t in unique_q_tokens
    }

    scored: list[dict[str, Any]] = []
    for entry in corpus:
        layers = entry["layers"]
        tf: Counter[str] = entry["tf"]
        dl: int = entry["dl"]

        bm25 = 0.0
        for t in unique_q_tokens:
            freq = tf.get(t, 0)
            if freq <= 0:
                continue
            denom = freq + k1 * (1.0 - b + b * (dl / avgdl))
            bm25 += idf[t] * ((freq * (k1 + 1.0)) / denom)

        exact_count = 0
        exact_snippet = ""
        for text in layers if q_compact else ():
            layer_count = 0
            comp, idx_map = compact_with_map(text)
            start = comp.find(q_compact)
            while start >= 0:
                layer_count += 1
                if layer_count == 1 and not exact_snippet:
                    a = idx_map[start]
                    b_pos = idx_map[start + len(q_compact) - 1] + 1
                    left = pdf_store.one_line(text[max(0, a - 70) : a])
                    right = pdf_store.one_line(text[b_pos : b_pos + 70])
                    exact_snippet = f"…{left}[[{pdf_store.one_line(text[a:b_pos])}]]{right}…"
                start = comp.find(q_compact, start + len(q_compact))
            exact_count = max(exact_count, layer_count)

        if exact_count == 0 and bm25 <= 0.0:
            continue

        score = bm25 + (10.0 + 2.0 * math.log1p(exact_count) if exact_count > 0 else 0.0)
        snippet = exact_snippet or _make_token_snippet("\n".join(layers), unique_q_tokens)
        d = entry["doc"]
        pno = entry["page"]
        scored.append(
            {
                "doc_id": d["id"],
                "doc_name": d.get("name"),
                "page": pno,
                "book_page": pdf_store.format_book_page(pno, d),
                "section": section_for_page(entry["toc_index"], pno),
                "score": round(score, 4),
                "exact_match": exact_count > 0,
                "exact_hits": exact_count,
                "snippet": snippet,
            }
        )

    scored.sort(key=lambda h: (-h["score"], str(h["doc_id"]), h["page"]))
    total_hits = len(scored)
    top_hits = scored[:max_results]

    result: dict[str, Any] = {
        "query": query,
        "total_hits": total_hits,
        "hits": top_hits,
    }
    if len(docs) == 1:
        result["doc_id"] = docs[0]["id"]
        result["name"] = docs[0].get("name")
    else:
        result["searched_docs"] = len(docs)

    if total_hits == 0:
        words = [compact(w) for w in re.split(r"\s+", query.strip()) if compact(w)]
        if len(words) > 1:
            matched_pages: list[Any] = []
            for entry in corpus:
                # Words may occur in either layer, but a word must not span layers.
                layers = [compact(text) for text in entry["layers"]]
                if all(any(w in layer for layer in layers) for w in words):
                    matched_pages.append(
                        entry["page"] if len(docs) == 1 else {"doc_id": entry["doc"]["id"], "page": entry["page"]}
                    )
            result["pages_with_all_words"] = matched_pages[:50]
        result["hint"] = (
            "No matching text found; try shorter keywords, run pdf_ocr on scanned pages, "
            "or use pdf_page_image if searching inside figures/equations."
        )
    return result


# ---------------------------------------------------------------------------
# Native PDF /Annot reading (pure read-only) & safe annotated PDF export
# ---------------------------------------------------------------------------


def _nearest_color_name(rgb: Any) -> str:
    if not isinstance(rgb, (list, tuple)) or len(rgb) < 3:
        return "yellow"
    try:
        r, g, b = float(rgb[0]), float(rgb[1]), float(rgb[2])
    except (TypeError, ValueError):
        return "yellow"
    best = "yellow"
    best_dist = float("inf")
    for name, (pr, pg, pb) in PALETTE_RGB.items():
        dist = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
        if dist < best_dist:
            best_dist = dist
            best = name
    return best


def _norm_rect(rect: Any, page_rect: Any) -> list[float] | None:
    w = float(page_rect.width) or 1.0
    h = float(page_rect.height) or 1.0
    x = max(0.0, min(1.0, (float(rect.x0) - float(page_rect.x0)) / w))
    y = max(0.0, min(1.0, (float(rect.y0) - float(page_rect.y0)) / h))
    rw = max(0.0, min(1.0 - x, float(rect.width) / w))
    rh = max(0.0, min(1.0 - y, float(rect.height) / h))
    if rw <= 0.0 or rh <= 0.0:
        return None
    return [round(x, 4), round(y, 4), round(rw, 4), round(rh, 4)]


def read_native_annots(path: str) -> list[dict[str, Any]]:
    """Read standard PDF `/Annot` items (Highlight, Underline, Squiggly, StrikeOut, Text, FreeText, Square)."""
    fz = get_pymupdf()
    if not fz or not os.path.exists(path):
        return []
    out: list[dict[str, Any]] = []
    with open_fitz(path) as pdf:
        for pno in range(1, pdf.page_count + 1):
            pg = pdf[pno - 1]
            pg_rect = pg.rect
            idx = 0
            for annot in pg.annots() or []:
                atype = annot.type[0] if isinstance(annot.type, (list, tuple)) and annot.type else -1
                if atype not in NATIVE_ANNOT_TYPES:
                    continue
                kind, subtype = NATIVE_ANNOT_TYPES[atype]
                info = annot.info or {}
                comment = str(info.get("content") or "").strip()
                colors = annot.colors or {}
                color = _nearest_color_name(colors.get("stroke") or colors.get("fill"))

                norm_rects: list[list[float]] = []
                quote_parts: list[str] = []
                verts = annot.vertices
                if atype in (8, 9, 10, 11) and verts and len(verts) >= 4:
                    for i in range(0, len(verts) - 3, 4):
                        quad_pts = verts[i : i + 4]
                        xs = [float(pt[0]) for pt in quad_pts]
                        ys = [float(pt[1]) for pt in quad_pts]
                        qrect = fz.Rect(min(xs), min(ys), max(xs), max(ys))
                        nr = _norm_rect(qrect, pg_rect)
                        if nr:
                            norm_rects.append(nr)
                        txt = pdf_store.one_line(pg.get_textbox(qrect))
                        if txt:
                            quote_parts.append(txt)
                else:
                    nr = _norm_rect(annot.rect, pg_rect)
                    if nr:
                        norm_rects.append(nr)
                    if atype in (8, 9, 10, 11):
                        txt = pdf_store.one_line(pg.get_textbox(annot.rect))
                        if txt:
                            quote_parts.append(txt)

                quote = pdf_store.one_line(" ".join(quote_parts))
                nid = f"pdf_p{pno}_{idx}"
                idx += 1
                out.append(
                    {
                        "id": nid,
                        "note_id": nid,
                        "source": "pdf_native",
                        "kind": kind,
                        "subtype": subtype,
                        "page": pno,
                        "color": color,
                        "label": pdf_store.COLOR_LABELS.get(color, "Key Point") if kind != "note" else "PDF Note",
                        "quote": quote,
                        "comment": comment,
                        "rects": norm_rects,
                        "author": str(info.get("title") or "pdf"),
                        "created_at": str(info.get("creationDate") or ""),
                    }
                )
    return out


def export_annotated_pdf(doc: dict, items: list[dict], output_path: str = "") -> Path:
    """Export plugin notes as native PDF `/Annot` entries into a NEW copy (never overwrites source)."""
    fz = get_pymupdf()
    if not fz:
        raise PdfError("Exporting annotated PDF requires PyMuPDF (pip install pymupdf)")
    src_str = str(doc.get("path") or "")
    if not src_str or not os.path.exists(src_str):
        raise PdfError(f"Source PDF not found on disk: {src_str}")
    src_real = os.path.realpath(src_str)

    if str(output_path or "").strip():
        dest = Path(pdf_store.normalize_input_path(output_path))
    else:
        stem = pdf_store.sanitize_file_stem(pdf_store.stem_of(doc.get("name") or "document"))
        dest = pdf_store.NOTES_ROOT / f"{stem}_annotated.pdf"

    dest_real = os.path.realpath(str(dest))
    if dest_real == src_real:
        raise PdfError("Refusing to overwrite the source PDF. Provide a different output_path.")

    with open_fitz(src_real) as pdf:
        note_offsets: dict[int, int] = {}
        for it in pdf_store.sort_items(items):
            try:
                pno = int(it.get("page") or 1)
            except (TypeError, ValueError):
                continue
            if not 1 <= pno <= pdf.page_count:
                continue
            pg = pdf[pno - 1]
            pg_rect = pg.rect
            w, h = float(pg_rect.width), float(pg_rect.height)
            x0, y0 = float(pg_rect.x0), float(pg_rect.y0)
            color = it.get("color") if it.get("color") in PALETTE_RGB else "yellow"
            rgb = PALETTE_RGB[color]
            kind = it.get("kind")

            def _next_note_point() -> Any:
                idx = note_offsets.get(pno, 0)
                note_offsets[pno] = idx + 1
                px = x0 + max(18.0, w - 34.0)
                py = y0 + min(max(24.0, h - 24.0), 28.0 + idx * 26.0)
                return fz.Point(px, py)

            if kind == "highlight":
                rects = [
                    fz.Rect(x0 + r[0] * w, y0 + r[1] * h, x0 + (r[0] + r[2]) * w, y0 + (r[1] + r[3]) * h)
                    for r in (it.get("rects") or [])
                    if isinstance(r, (list, tuple)) and len(r) == 4
                ]
                if not rects and str(it.get("quote") or "").strip():
                    q = pdf_store.one_line(it["quote"])
                    rects = pg.search_for(q[:180]) or pg.search_for(q[:60])
                if rects:
                    annot = pg.add_highlight_annot(rects)
                    annot.set_colors(stroke=rgb)
                    if str(it.get("comment") or "").strip():
                        annot.set_info(content=str(it["comment"]))
                    annot.update()
                else:
                    body = str(it.get("quote") or "")
                    if str(it.get("comment") or "").strip():
                        body = f"{body}\n\n{it['comment']}" if body else str(it["comment"])
                    if body.strip():
                        annot = pg.add_text_annot(_next_note_point(), body)
                        annot.set_colors(stroke=rgb)
                        annot.update()
            elif kind == "area":
                rects = [
                    fz.Rect(x0 + r[0] * w, y0 + r[1] * h, x0 + (r[0] + r[2]) * w, y0 + (r[1] + r[3]) * h)
                    for r in (it.get("rects") or [])
                    if isinstance(r, (list, tuple)) and len(r) == 4
                ]
                for rect in rects:
                    annot = pg.add_rect_annot(rect)
                    annot.set_colors(stroke=rgb, fill=rgb)
                    annot.set_opacity(0.22)
                    annot.set_border(width=1.5)
                    comment = str(it.get("comment") or "").strip()
                    if comment:
                        annot.set_info(content=comment)
                    annot.update()
            elif kind in ("note", "ai_note"):
                body = str(it.get("comment") or "").strip()
                quote = pdf_store.one_line(it.get("quote"))
                if kind == "ai_note" and quote:
                    body = f'"{quote}"\n\n{body}' if body else quote
                if body:
                    rects = [
                        fz.Rect(x0 + r[0] * w, y0 + r[1] * h, x0 + (r[0] + r[2]) * w, y0 + (r[1] + r[3]) * h)
                        for r in (it.get("rects") or [])
                        if isinstance(r, (list, tuple)) and len(r) == 4
                    ]
                    pt = fz.Point(rects[0].x0, rects[0].y0) if (kind == "ai_note" and rects) else _next_note_point()
                    annot = pg.add_text_annot(pt, body)
                    annot.set_colors(stroke=rgb)
                    annot.update()
            elif kind == "qa":
                parts = [f"Q: {pdf_store.one_line(it.get('question'))}"]
                if str(it.get("answer") or "").strip():
                    parts.append(f"A:\n{str(it['answer']).strip()}")
                annot = pg.add_text_annot(_next_note_point(), "\n\n".join(parts))
                annot.set_colors(stroke=PALETTE_RGB["blue"])
                annot.update()

        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(f".{dest.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
        pdf.save(str(tmp), garbage=3, deflate=True)
        os.replace(tmp, dest)

    return dest
