#!/usr/bin/env python3
"""On-demand local OCR using macOS Vision.framework (VNRecognizeTextRequest).

- Only runs on `sys.platform == "darwin"`; raises a clear `PdfError` on Linux/Windows.
- Embeds the Swift CLI source directly as a constant and compiles/caches the binary
  at `<DATA_DIR>/bin/vision_ocr` on first use (~1.2s once; ~0.2s per page thereafter).
- Caches per-page OCR text & normalized top-left word/line bounding boxes at
  `<CACHE_DIR>/ocr_<doc_id>.json`, invalidated automatically when `fp` changes.
- Strictly non-destructive (never calls `unlink`, `os.remove`, `delete_item`, or `modify_item`).
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import pdf_layout
import pdf_store
from pdf_store import PdfError

MAX_OCR_PAGES = 20

VISION_OCR_SWIFT_SOURCE = r"""
import Foundation
import ImageIO
import Vision

struct OcrBlock: Encodable {
    let text: String
    let bbox: [Double]
    let confidence: Float
}

struct OcrResult: Encodable {
    let blocks: [OcrBlock]
    let text: String
}

func fail(_ msg: String) -> Never {
    fputs(msg + "\n", stderr)
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 2 else { fail("Usage: vision_ocr <image_path> [langs] [mode]") }
let imageUrl = URL(fileURLWithPath: args[1])
let langs: [String] = args.count >= 3
    ? args[2].split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    : ["zh-Hans", "en-US"]
let mode = args.count >= 4 ? args[3] : "default"

guard let src = CGImageSourceCreateWithURL(imageUrl as CFURL, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    fail("Failed to load image: \(args[1])")
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = mode == "fast" ? .fast : .accurate
if mode == "compat" || mode == "fast" {
    request.revision = 2
    request.usesCPUOnly = true
    request.usesLanguageCorrection = false
} else {
    request.usesLanguageCorrection = true
}
if !langs.isEmpty {
    request.recognitionLanguages = langs
}

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fail("Vision OCR failed: \(error.localizedDescription)")
}

let observations = request.results ?? []
var blocks: [OcrBlock] = []
for obs in observations {
    guard let top = obs.topCandidates(1).first else { continue }
    let box = obs.boundingBox
    let x = max(0.0, min(1.0, Double(box.origin.x)))
    let y = max(0.0, min(1.0, Double(1.0 - box.origin.y - box.size.height)))
    let w = max(0.0, min(1.0 - x, Double(box.size.width)))
    let h = max(0.0, min(1.0 - y, Double(box.size.height)))
    let r4: (Double) -> Double = { v in (v * 10000.0).rounded() / 10000.0 }
    blocks.append(OcrBlock(text: top.string, bbox: [r4(x), r4(y), r4(w), r4(h)], confidence: top.confidence))
}

blocks.sort { a, b in
    let ay = (a.bbox[1] * 100.0).rounded()
    let by = (b.bbox[1] * 100.0).rounded()
    if ay != by { return ay < by }
    return a.bbox[0] < b.bbox[0]
}

let fullText = blocks.map { $0.text }.joined(separator: "\n")
let encoder = JSONEncoder()
guard let data = try? encoder.encode(OcrResult(blocks: blocks, text: fullText)),
      let json = String(data: data, encoding: .utf8) else {
    fail("Failed to encode OCR JSON")
}
print(json)
""".lstrip()


def _find_swiftc() -> str | None:
    for candidate in ("/usr/bin/swiftc", shutil.which("swiftc") or ""):
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def ensure_vision_binary() -> Path:
    """Compile and cache `<DATA_DIR>/bin/vision_ocr_<hash>` on macOS."""
    if sys.platform != "darwin":
        raise PdfError(
            "pdf_ocr uses macOS Vision.framework and is only available on macOS. "
            "On Linux/Windows, use pdf_page_image or pdf_crop_image to inspect scanned pages visually."
        )
    bin_dir = pdf_store.DATA_DIR / "bin"
    src_hash = hashlib.sha256(VISION_OCR_SWIFT_SOURCE.encode("utf-8")).hexdigest()[:12]
    bin_path = bin_dir / f"vision_ocr_{src_hash}"
    if bin_path.is_file() and os.access(bin_path, os.X_OK):
        return bin_path

    swiftc = _find_swiftc()
    if not swiftc:
        raise PdfError(
            "macOS Swift compiler (swiftc) not found. Install Xcode Command Line Tools "
            "(`xcode-select --install`) or use pdf_page_image / pdf_crop_image."
        )

    bin_dir.mkdir(parents=True, exist_ok=True)
    with pdf_store.FileLock(bin_path, timeout=75.0):
        if bin_path.is_file() and os.access(bin_path, os.X_OK):
            return bin_path
        tmp_out = bin_dir / f"vision_ocr.{os.getpid()}.{secrets.token_hex(3)}.tmp"
        with tempfile.TemporaryDirectory() as td:
            src_file = Path(td) / "vision_ocr.swift"
            src_file.write_text(VISION_OCR_SWIFT_SOURCE, "utf-8")
            proc = subprocess.run(
                [swiftc, "-O", str(src_file), "-o", str(tmp_out)],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if proc.returncode != 0:
                err_msg = (proc.stderr or proc.stdout or "unknown compiler error").strip()
                raise PdfError(f"Failed to compile macOS Vision OCR helper: {err_msg[:400]}")
        os.replace(tmp_out, bin_path)
    return bin_path


_preferred_fallbacks: set[str] = set()


def _run_vision_cli(bin_path: Path, img_path: Path, lang: str, mode: str, timeout: int) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(bin_path), str(img_path), lang, mode],
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def _ocr_single_png(bin_path: Path, png_bytes: bytes, lang: str) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as td:
        img_path = Path(td) / "page.png"
        img_path.write_bytes(png_bytes)
        # The CPU-only accurate path can also time out on English pages.
        # Cache successful fallbacks per language, never across languages.
        language = lang.strip().lower()
        fallback = "fast" if any(tag.strip().split("-")[0] == "en" for tag in language.split(",")) else "compat"
        modes = [fallback] if language in _preferred_fallbacks else ["default", fallback]
        for mode in modes:
            try:
                proc = _run_vision_cli(bin_path, img_path, lang, mode, timeout=15 if mode == "default" else 30)
                break
            except subprocess.TimeoutExpired as exc:
                if mode != "default":
                    _preferred_fallbacks.discard(language)
                    raise PdfError("macOS Vision OCR timed out. Try pdf_page_image or pdf_crop_image.") from exc
        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or "Vision OCR execution failed").strip()
            raise PdfError(f"macOS Vision OCR error: {err_msg[:400]}")
        try:
            payload = json.loads(proc.stdout)
        except Exception as exc:
            raise PdfError(f"Invalid JSON returned by Vision OCR helper: {exc}") from exc
        if not isinstance(payload, dict):
            raise PdfError("Unexpected OCR output structure")
        if mode == fallback and payload.get("text"):
            _preferred_fallbacks.add(language)
        return {
            "text": str(payload.get("text") or ""),
            "blocks": payload.get("blocks") if isinstance(payload.get("blocks"), list) else [],
        }


def ocr_pages(
    doc: dict, pages: list[int], lang: str = "zh-Hans,en-US", dpi: int = 200, *, force: bool = False
) -> dict[str, Any]:
    """Run macOS Vision OCR on `pages` (max 20) and merge results into `CACHE_DIR/ocr_<doc_id>.json`."""
    if sys.platform != "darwin":
        raise PdfError(
            "pdf_ocr uses macOS Vision.framework and is only available on macOS. "
            "On Linux/Windows, use pdf_page_image or pdf_crop_image to inspect scanned pages visually."
        )
    if not pages:
        raise PdfError("No valid pages specified for OCR")
    if len(pages) > MAX_OCR_PAGES:
        raise PdfError(
            f"pdf_ocr supports at most {MAX_OCR_PAGES} pages per call (requested {len(pages)}). "
            "Split your page range into smaller batches."
        )

    path = str(doc.get("path") or "")
    if not path or not os.path.exists(path):
        raise PdfError(f"PDF file not found on disk: {path}")
    before = os.stat(path)
    fp = pdf_store.fingerprint(path)
    if doc.get("fp") and doc["fp"] != fp:
        raise PdfError("Document changed before OCR. Reopen the PDF.")
    clean_lang = ",".join(s.strip() for s in str(lang or "zh-Hans,en-US").split(",") if s.strip()) or "zh-Hans,en-US"

    results: dict[int, dict[str, Any]] = {}
    new_results: dict[int, dict[str, Any]] = {}
    cached_skipped: list[int] = []
    todo: list[int] = []
    for pno in pages:
        if not force:
            cached = pdf_store.read_ocr_cache_page_with_lang(doc["id"], pno, fp=fp)
            # A cached no-text attempt is not a successful recognition.
            # Keep manual Retry and subsequent MCP OCR able to run again.
            if cached.get("cached") and cached.get("lang") == clean_lang and cached["text"].strip():
                results[pno] = {
                    "text": cached["text"],
                    "blocks": cached["blocks"],
                    "lang": clean_lang,
                    "at": cached.get("at") or pdf_store.local_iso(),
                }
                cached_skipped.append(pno)
                continue
        todo.append(pno)

    if todo:
        bin_path = ensure_vision_binary()
        with pdf_layout.open_fitz(path) as pdf:
            for pno in todo:
                if not 1 <= pno <= pdf.page_count:
                    raise PdfError(f"Page number out of range: this PDF has {pdf.page_count} pages")
                pg = pdf[pno - 1]
                longest = max(pg.rect.width, pg.rect.height) or 1.0
                eff_dpi = int(min(dpi, 2400 * 72 / longest))
                pix = pg.get_pixmap(dpi=max(eff_dpi, 72))
                png = pix.tobytes("png")
                ocr_out = _ocr_single_png(bin_path, png, clean_lang)
                entry = {
                    "text": ocr_out["text"],
                    "blocks": ocr_out["blocks"],
                    "lang": clean_lang,
                    "at": pdf_store.local_iso(),
                }
                results[pno] = entry
                new_results[pno] = entry

    after = os.stat(path)
    if (not os.path.samestat(before, after) or before.st_mtime_ns != after.st_mtime_ns
            or before.st_size != after.st_size or pdf_store.fingerprint(path) != fp):
        raise PdfError("Document changed during OCR. Reopen the PDF.")
    if new_results:
        cache_path = pdf_store.save_ocr_pages(doc["id"], fp, clean_lang, new_results)
    else:
        cache_path = pdf_store.retry_ocr_mirror(doc["id"])

    return {
        "cache_path": str(cache_path),
        "fp": fp,
        "lang": clean_lang,
        "pages": results,
        "cached_skipped": cached_skipped,
    }
