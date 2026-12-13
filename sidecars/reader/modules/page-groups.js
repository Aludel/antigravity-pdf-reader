// Physical page ranges used by the TOC and optional book indexing.
// These are not inferred chapters or permission to process text.
export function pdfPageGroups(total) {
  if (!Number.isSafeInteger(total) || total < 1) return [];
  // Keep short handouts useful; cap the drawer at 100 items for large books.
  const size = total <= 10 ? 1 : total <= 40 ? 5 : 20 * Math.ceil(total / 2000);
  return Array.from({ length: Math.ceil(total / size) }, (_, i) => {
    const first = i * size + 1;
    const last = Math.min(total, first + size - 1);
    return { first, last, label: 'PDF ' + (first === last ? String(first) : `${first}–${last}`) };
  });
}
