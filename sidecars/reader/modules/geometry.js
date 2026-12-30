export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

// Persistent boxes are normalized in the PDF's default view, including
// each page's own /Rotate entry. Only turn the temporary reader rotation
// here. Server extraction, crop tools and annotated export use the same
// default view and must not apply the reader turn a second time.
export function quarterTurnRect(rect, rotation) {
  const [x, y, w, h] = rect;
  switch ((rotation % 360 + 360) % 360) {
    case 90: return [1 - y - h, x, h, w];
    case 180: return [1 - x - w, 1 - y - h, w, h];
    case 270: return [y, 1 - x - w, h, w];
    default: return rect;
  }
}

// Convert a client-space text fragment into a normalized document box.
// Ignore subpixel artifacts and oversized text-layer wrappers.
export function selectionRect(fragment, page, rotation) {
  if (!page.width || !page.height || fragment.width < 0.5 || fragment.height < 0.5) return null;
  const x = clamp((fragment.left - page.left) / page.width, 0, 1);
  const y = clamp((fragment.top - page.top) / page.height, 0, 1);
  const width = clamp((fragment.right - page.left) / page.width, 0, 1) - x;
  const height = clamp((fragment.bottom - page.top) / page.height, 0, 1) - y;
  if (width <= 0 || height <= 0 || Math.min(width, height) > 0.25) return null;
  return quarterTurnRect([x, y, width, height], -rotation);
}

export function mergeRects(rects) {
  const sorted = [...rects].sort((a, b) => (a[1] + a[3] / 2) - (b[1] + b[3] / 2) || a[0] - b[0]);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last) {
      const overlap = Math.min(last[1] + last[3], r[1] + r[3]) - Math.max(last[1], r[1]);
      const gap = r[0] - (last[0] + last[2]);
      if (overlap > Math.min(last[3], r[3]) * 0.55 && gap < 0.015 && r[0] + r[2] > last[0] - 0.015) {
        const x0 = Math.min(last[0], r[0]);
        const y0 = Math.min(last[1], r[1]);
        const x1 = Math.max(last[0] + last[2], r[0] + r[2]);
        const y1 = Math.max(last[1] + last[3], r[1] + r[3]);
        out[out.length - 1] = [x0, y0, x1 - x0, y1 - y0];
        continue;
      }
    }
    out.push(r);
  }
  return out.map((r) => r.map((v) => Math.round(v * 10000) / 10000));
}

function questionBbox(rect) {
  if (!rect) return null;
  const [x, y, w, h] = rect;
  const width = Math.min(w, 1 - x);
  const height = Math.min(h, 1 - y);
  return width > 0 && height > 0 ? [x, y, width, height] : null;
}

export function unionRects(rects) {
  if (!Array.isArray(rects) || !rects.length) return null;
  if (rects.length === 1) return questionBbox(rects[0]);
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const r of rects) {
    if (!Array.isArray(r) || r.length !== 4) continue;
    x0 = Math.min(x0, clamp(r[0], 0, 1));
    y0 = Math.min(y0, clamp(r[1], 0, 1));
    x1 = Math.max(x1, clamp(r[0] + r[2], 0, 1));
    y1 = Math.max(y1, clamp(r[1] + r[3], 0, 1));
  }
  const rx = Math.round(x0 * 10000) / 10000;
  const ry = Math.round(y0 * 10000) / 10000;
  const rw = Math.round((x1 - x0) * 10000) / 10000;
  const rh = Math.round((y1 - y0) * 10000) / 10000;
  return questionBbox([rx, ry, rw, rh]);
}
