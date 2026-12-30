const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
export function cleanQuote(s, limit = 4000) {
  const lines = String(s || '').replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean);
  let out = '';
  for (const l of lines) {
    if (!out) {
      out = l;
      continue;
    }
    const a = out.slice(-1);
    const b = l[0];
    if (CJK.test(a) || CJK.test(b)) out += l;
    else if (a === '-' && /[a-z]/.test(b)) out = out.slice(0, -1) + l;
    else out += ` ${l}`;
  }
  return out.slice(0, limit);
}

// Count only pages actually included, even when a separator or a surrogate
// pair would take us past the end of the excerpt.
export function selectionExcerpt(parts, limit) {
  const page = parts[0].page;
  let text = '', lastPage = null, truncated = false;
  for (const part of parts) {
    const join = text ? '\n\n' : '';
    const remaining = limit - text.length - join.length;
    const fragment = part.quote.slice(0, Math.max(0, remaining)).replace(/[\ud800-\udbff]$/, '');
    if (fragment) {
      text += join + fragment;
      if (part.page !== page) lastPage = part.page;
    }
    if (fragment.length < part.quote.length) { truncated = true; break; }
  }
  return { page, lastPage, text, selected: true, truncated };
}

const SKIP_CHAR = /[\s\u00ad\u2010\u2011-]/;

// Selection offsets are UTF-16 indices within each original text node.
// A ligature can expand to several search characters with the same source offset.
function compact(parts, indices, offsets) {
  let text = '';
  for (let n = 0; n < parts.length; n++) {
    const part = parts[n];
    for (let i = 0; i < part.length; i++) {
      if (SKIP_CHAR.test(part[i])) continue;
      for (const c of part[i].normalize('NFKC').toLowerCase()) {
        if (SKIP_CHAR.test(c)) continue;
        text += c;
        if (indices) {
          indices.push(n);
          offsets.push(i);
        }
      }
    }
  }
  return text;
}

export function matchQuote(parts, quote) {
  const q = compact([String(quote || '')]);
  if (!q || !parts.length) return null;
  const indices = [], offsets = [];
  const text = compact(parts, indices, offsets);
  let start = text.indexOf(q);
  let end = start >= 0 ? start + q.length - 1 : -1;
  if (start < 0 && q.length >= 18) {
    const k = Math.min(16, Math.floor(q.length / 3));
    const head = q.slice(0, k);
    const tail = q.slice(-k);
    for (let s = text.indexOf(head); s >= 0; s = text.indexOf(head, s + 1)) {
      const e = text.indexOf(tail, s + k);
      if (e >= 0 && e + k - s <= q.length * 1.5 + 8) {
        start = s;
        end = e + k - 1;
        break;
      }
    }
  }
  if (start < 0) return null;
  return {
    startNode: indices[start], startOffset: offsets[start],
    endNode: indices[end], endOffset: offsets[end] + 1,
  };
}
