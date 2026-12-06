/**
 * On-disk store of the pdf-reader plugin (Node side).
 *
 *   <NOTES_ROOT>/<md_name>                   one Markdown note per PDF (Typora-friendly)
 *   <NOTES_ROOT>/.pdfnotes/library.json      registered PDFs
 *   <NOTES_ROOT>/.pdfnotes/docs/<id>.json    highlights / page notes / Q&A of one PDF
 *
 * server/mcp_server.py implements the same layout, ids and Markdown format;
 * keep the two in sync. Writers hold a mkdir lock (<file>.lock) and replace
 * files atomically, so the sidecar and the MCP server can both write.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOME = homedir();
export const NOTES_ROOT = process.env.PDF_READER_NOTES_DIR || join(HOME, 'Documents', 'PDF Notes');
export const DATA_DIR = join(NOTES_ROOT, '.pdfnotes');
export const DOCS_DIR = join(DATA_DIR, 'docs');
export const BACKUP_DIR = join(DATA_DIR, 'backups');
export const CAPTURES_DIR = join(DATA_DIR, 'captures');
export const LIBRARY_FILE = join(DATA_DIR, 'library.json');
export const IMPORT_DIR = join(NOTES_ROOT, 'Imported PDFs');

export const COLORS = ['yellow', 'red', 'green', 'blue'];
export const COLOR_LABELS = { yellow: 'Key Point', red: 'Hard', green: 'Concept', blue: 'Question' };
export const COLOR_EMOJI = { yellow: '🟨', red: '🟥', green: '🟩', blue: '🟦' };
const KINDS = new Set(['highlight', 'note', 'qa']);
const QA_STATUS = new Set(['pending', 'done', 'error', 'untracked']);

export const USER_START = '<!-- My Notes:start (content between these two comment lines is preserved across syncs) -->';
export const USER_END = '<!-- My Notes:end -->';
const USER_START_KEY = '<!-- My Notes:start';
const USER_END_KEY = '<!-- My Notes:end';

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

export function localISO(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function localStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

export function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return fallback;
  }
}

export function writeFileAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, text, 'utf-8');
  renameSync(tmp, path);
}

export function writeJsonAtomic(path, obj) {
  writeFileAtomic(path, JSON.stringify(obj, null, 2) + '\n');
}

/** Run fn while holding `<target>.lock` (shared with the Python MCP server). */
export function withLock(target, fn) {
  mkdirSync(dirname(target), { recursive: true });
  const lock = `${target}.lock`;
  const deadline = Date.now() + 4000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // released meanwhile
      }
      if (age > 15000 || Date.now() > deadline) {
        try { rmdirSync(lock); } catch {}
        continue;
      }
      sleepSync(15);
    }
  }
  try {
    return fn();
  } finally {
    try { rmdirSync(lock); } catch {}
  }
}

export function statSig(path) {
  try {
    const st = statSync(path);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return '0:0';
  }
}

function stemOf(name) {
  const n = String(name || '');
  const ext = extname(n);
  return ext ? n.slice(0, -ext.length) : n;
}

export function sanitizeFileStem(name) {
  let s = String(name || '')
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s || 'untitled';
}

// ---------------------------------------------------------------------------
// library (registered PDFs)
// ---------------------------------------------------------------------------

export function normalizeInputPath(input) {
  let p = String(input ?? '').trim();
  if (!p) throw new Error('Missing PDF path');
  if (/^file:\/\//i.test(p)) p = fileURLToPath(p);
  if (p === '~' || p.startsWith('~/')) p = join(HOME, p.slice(1));
  if (!isAbsolute(p)) throw new Error(`Absolute path required: ${p}`);
  return p;
}

export function fingerprint(path) {
  const fd = openSync(path, 'r');
  try {
    const digest = createHash('sha256');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      digest.update(buf.subarray(0, n));
    }
    return digest.digest('hex');
  } finally {
    closeSync(fd);
  }
}

function matchDoc(docs, path, fp) {
  const existing = docs.find((d) => d.path === path) || docs.find((d) => d.fp === fp);
  if (existing) return existing;

  // A legacy prefix is only a lookup hint. Verify the entire original before sharing notes.
  const legacy = docs.filter((d) => d.fp?.length === 12 && d.path);
  if (!legacy.length) return null;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(262144);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const prefix = createHash('sha1').update(buf.subarray(0, n)).digest('hex').slice(0, 12);
    for (const doc of legacy) {
      if (doc.fp !== prefix) continue;
      try {
        if (fingerprint(doc.path) === fp) return doc;
      } catch {
        // A missing original cannot establish identity.
      }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function looksLikePdf(path) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).includes('%PDF-');
  } finally {
    closeSync(fd);
  }
}

export function loadLibrary() {
  const raw = readJson(LIBRARY_FILE, null);
  const docs = raw && raw.docs && typeof raw.docs === 'object' ? raw.docs : {};
  return { version: 1, docs, forgotten: raw?.forgotten || {} };
}

function saveLibrary(lib) {
  writeJsonAtomic(LIBRARY_FILE, { version: 1, updated_at: localISO(), docs: lib.docs, forgotten: lib.forgotten });
}

function uniqueMdName(lib, stem, id) {
  const base = sanitizeFileStem(stem);
  const used = new Set(Object.values(lib.docs).filter((d) => d.id !== id).map((d) => d.md_name));
  for (const record of Object.values(lib.forgotten)) used.add(record.md_name);
  const name = `${base}.md`;
  return used.has(name) ? `${base} (${id.slice(0, 6)}).md` : name;
}

/** Register (or re-find) a PDF and return its library entry. */
export function registerDoc(inputPath, { touch = true } = {}) {
  let p = normalizeInputPath(inputPath);
  if (!existsSync(p)) throw new Error(`File not found: ${p}`);
  p = realpathSync(p);
  const st = statSync(p);
  if (!st.isFile()) throw new Error(`Not a file: ${p}`);
  if (!looksLikePdf(p)) throw new Error(`Not a valid PDF file: ${basename(p)}`);
  const fp = fingerprint(p);
  return withLock(LIBRARY_FILE, () => {
    const lib = loadLibrary();
    const all = Object.values(lib.docs);
    let doc = matchDoc(all, p, fp);
    const now = localISO();
    if (!doc) {
      const previous = Object.keys(lib.forgotten).find((key) => lib.forgotten[key].fp === fp && !lib.docs[key]);
      const restored = lib.forgotten[previous];
      if (previous) delete lib.forgotten[previous];
      let id = previous || fp.slice(0, 24);
      for (let i = 1; lib.docs[id] || lib.forgotten[id]; i += 1) id = `${fp.slice(0, 24)}${i}`;
      const name = basename(p);
      doc = {
        id,
        fp,
        path: p,
        name,
        title: stemOf(name),
        pages: 0,
        size: st.size,
        mtime: Math.floor(st.mtimeMs / 1000),
        added_at: now,
        opened_at: now,
        last_page: 1,
        md_name: restored?.md_name || uniqueMdName(lib, stemOf(name), id),
        counts: { highlights: 0, notes: 0, questions: 0 },
      };
      if (restored) doc.counts = countItems(loadItems(id));
      lib.docs[id] = doc;
    } else {
      if (doc.fp !== fp) {
        doc.pages = 0;
        doc.last_page = 1;
        delete doc.meta_title;
      }
      doc.path = p;
      doc.name = basename(p);
      doc.fp = fp;
      doc.size = st.size;
      doc.mtime = Math.floor(st.mtimeMs / 1000);
      if (!doc.md_name) doc.md_name = uniqueMdName(lib, stemOf(doc.name), doc.id);
      if (touch) doc.opened_at = now;
    }
    saveLibrary(lib);
    return { ...doc };
  });
}

export function getDoc(id) {
  const doc = loadLibrary().docs[String(id || '')];
  return doc ? { ...doc } : null;
}

const META_FIELDS = new Set(['pages', 'last_page', 'meta_title', 'opened_at']);

export function updateDoc(id, patch, fp) {
  return withLock(LIBRARY_FILE, () => {
    const lib = loadLibrary();
    const doc = lib.docs[id];
    if (!doc || doc.fp !== fp) return null;
    for (const [k, v] of Object.entries(patch || {})) {
      if (!META_FIELDS.has(k)) continue;
      if (k === 'pages' || k === 'last_page') {
        const n = parseInt(v, 10);
        if (Number.isFinite(n) && n >= (k === 'pages' ? 0 : 1)) doc[k] = n;
      } else {
        doc[k] = String(v ?? '').slice(0, 300);
      }
    }
    saveLibrary(lib);
    return { ...doc };
  });
}

export function forgetDoc(id) {
  return withLock(LIBRARY_FILE, () => {
    const lib = loadLibrary();
    const doc = lib.docs[id];
    if (!doc) return false;
    const fp = doc.fp.length === 64 ? doc.fp : fingerprint(doc.path);
    lib.forgotten[id] = { fp, md_name: doc.md_name };
    delete lib.docs[id];
    saveLibrary(lib);
    return true;
  });
}

export function listDocs() {
  return Object.values(loadLibrary().docs)
    .map((d) => ({ ...d, missing: !existsSync(d.path) }))
    .sort((a, b) => cmp(b.opened_at, a.opened_at));
}

// ---------------------------------------------------------------------------
// annotations
// ---------------------------------------------------------------------------

export function docFile(id) {
  const s = String(id || '');
  if (!/^[a-f0-9]{6,40}$/.test(s)) throw new Error('Invalid doc id');
  return join(DOCS_DIR, `${s}.json`);
}

export function loadItems(id) {
  const raw = readJson(docFile(id), null);
  return raw && Array.isArray(raw.items) ? raw.items : [];
}

function saveItems(id, items) {
  writeJsonAtomic(docFile(id), { doc_id: id, updated_at: localISO(), items });
}

export function itemsSig(id) {
  return statSig(docFile(id));
}

export function newItemId(kind) {
  const prefix = kind === 'qa' ? 'qa' : kind === 'note' ? 'nt' : 'hl';
  const d = new Date();
  const ts = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${prefix}_${ts}_${randomBytes(2).toString('hex')}`;
}

const ITEM_ID_RE = /^[a-z]{2}_[A-Za-z0-9_]{6,60}$/;
const round4 = (v) => Math.round(v * 10000) / 10000;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

function cleanRects(rects) {
  if (!Array.isArray(rects)) return [];
  const out = [];
  for (const r of rects.slice(0, 300)) {
    if (!Array.isArray(r) || r.length !== 4) continue;
    const v = r.map(Number);
    if (v.some((x) => !Number.isFinite(x))) continue;
    const [x, y, w, h] = v;
    if (w <= 0 || h <= 0) continue;
    out.push([round4(clamp01(x)), round4(clamp01(y)), round4(Math.min(w, 1)), round4(Math.min(h, 1))]);
  }
  return out;
}

const STRING_FIELDS = [
  ['quote', 4000], ['prefix', 64], ['suffix', 64], ['comment', 20000],
  ['question', 8000], ['answer', 200000], ['conversation_id', 80], ['answered_at', 40],
  ['image', 500],
];

const CAPTURE_REL_RE = /^\.pdfnotes\/captures\/qa_[A-Za-z0-9_]{6,60}\.png$/;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function saveCapturePng(itemId, dataUrlOrBase64) {
  if (!ITEM_ID_RE.test(String(itemId || '')) || !String(itemId).startsWith('qa_')) {
    throw new Error('Invalid Q&A capture id');
  }
  const raw = String(dataUrlOrBase64 || '').replace(/^data:image\/png;base64,/i, '').trim();
  const buf = Buffer.from(raw, 'base64');
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('Capture is not a valid PNG image');
  if (buf.length > 12 * 1024 * 1024) throw new Error('Capture image exceeds 12 MB');
  mkdirSync(CAPTURES_DIR, { recursive: true });
  const rel = `.pdfnotes/captures/${itemId}.png`;
  const abs = join(NOTES_ROOT, rel);
  const tmp = `${abs}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, abs);
  return rel;
}

export function captureAbsPath(rel) {
  const s = String(rel || '').trim();
  if (!CAPTURE_REL_RE.test(s)) return '';
  return join(NOTES_ROOT, s);
}

/** Merge a client/agent patch into an item, keeping only known fields. */
export function sanitizeItem(patch, existing = null, { author = 'user' } = {}) {
  const base = existing ? { ...existing } : {};
  const kind = KINDS.has(base.kind) ? base.kind : KINDS.has(patch.kind) ? patch.kind : 'highlight';
  const item = { ...base, kind };
  item.id = base.id || (ITEM_ID_RE.test(String(patch.id || '')) ? patch.id : newItemId(kind));
  if ('page' in patch || !item.page) {
    const pg = parseInt(patch.page, 10);
    item.page = Number.isFinite(pg) && pg > 0 ? pg : item.page || 1;
  }
  if ('color' in patch || !item.color) {
    item.color = COLORS.includes(patch.color) ? patch.color : item.color || (kind === 'qa' ? 'blue' : 'yellow');
  }
  for (const [k, max] of STRING_FIELDS) {
    if (k in patch) item[k] = String(patch[k] ?? '').slice(0, max);
  }
  if ('rects' in patch) {
    item.rects = cleanRects(patch.rects);
    if (patch.anchor_fp) item.anchor_fp = patch.anchor_fp;
  }
  if (QA_STATUS.has(patch.answer_status)) item.answer_status = patch.answer_status;
  const now = localISO();
  const createdHint = typeof patch.created_at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(patch.created_at) ? patch.created_at : '';
  item.created_at = base.created_at || createdHint || now;
  item.updated_at = now;
  item.author = base.author || (patch.author === 'agent' ? 'agent' : author);
  if (typeof item.quote !== 'string') item.quote = '';
  if (typeof item.comment !== 'string') item.comment = '';
  if (!Array.isArray(item.rects)) item.rects = [];
  if (kind === 'qa') {
    if (typeof item.question !== 'string') item.question = '';
    if (typeof item.answer !== 'string') item.answer = '';
    if (!item.answer_status) item.answer_status = 'pending';
  }
  return item;
}

function validateItem(item) {
  if (item.kind === 'highlight' && !item.quote.trim() && !item.rects.length) throw new Error('Highlight requires quote or region');
  if (item.kind === 'note' && !item.comment.trim()) throw new Error('Page note is empty');
  if (item.kind === 'qa' && !item.question.trim()) throw new Error('Question is empty');
}

function countItems(items) {
  const counts = { highlights: 0, notes: 0, questions: 0 };
  for (const it of items) {
    if (it.kind === 'highlight') counts.highlights += 1;
    else if (it.kind === 'note') counts.notes += 1;
    else if (it.kind === 'qa') counts.questions += 1;
  }
  return counts;
}

function afterItemsChanged(docId) {
  const items = loadItems(docId);
  withLock(LIBRARY_FILE, () => {
    const lib = loadLibrary();
    if (!lib.docs[docId]) return;
    lib.docs[docId].counts = countItems(items);
    saveLibrary(lib);
  });
  try {
    writeMarkdown(docId);
  } catch (err) {
    console.error('[pdf-reader] markdown sync failed:', err.message);
  }
}

/** Create or update one item. `patch.id` of an unknown item re-creates it (undo). */
export function upsertItem(docId, patch, opts = {}) {
  const file = docFile(docId);
  const item = withLock(file, () => {
    const items = loadItems(docId);
    const idx = patch.id ? items.findIndex((x) => x.id === patch.id) : -1;
    const next = sanitizeItem(patch, idx >= 0 ? items[idx] : null, opts);
    validateItem(next);
    if (idx >= 0) items[idx] = next;
    else items.push(next);
    saveItems(docId, items);
    return next;
  });
  afterItemsChanged(docId);
  return item;
}

// Automatic geometry belongs to a specific PDF revision. Never recreate a deleted item.
export function saveAnchor(docId, fp, id, rects) {
  return withLock(LIBRARY_FILE, () => {
    if (!fp || getDoc(docId)?.fp !== fp) return false;
    return withLock(docFile(docId), () => {
      const items = loadItems(docId);
      const item = items.find((entry) => entry.id === id);
      if (!item || (item.rects?.length && (!item.anchor_fp || item.anchor_fp === fp))) return false;
      const geometry = cleanRects(rects);
      if (!geometry.length) return false;
      item.rects = geometry;
      item.anchor_fp = fp;
      saveItems(docId, items);
      return true;
    });
  });
}

/** Update an existing item only; returns null when it was deleted meanwhile. */
export function patchItem(docId, id, patch) {
  const file = docFile(docId);
  const item = withLock(file, () => {
    const items = loadItems(docId);
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    items[idx] = sanitizeItem(patch, items[idx]);
    saveItems(docId, items);
    return items[idx];
  });
  if (item) afterItemsChanged(docId);
  return item;
}

export function deleteItem(docId, id) {
  const file = docFile(docId);
  const removed = withLock(file, () => {
    const items = loadItems(docId);
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const [gone] = items.splice(idx, 1);
    saveItems(docId, items);
    return gone;
  });
  if (removed) afterItemsChanged(docId);
  return removed;
}

export function listDocIdsWithItems() {
  try {
    return readdirSync(DOCS_DIR)
      .filter((f) => /^[a-f0-9]{6,40}\.json$/.test(f))
      .map((f) => f.slice(0, -5));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Markdown notes (format shared with server/mcp_server.py — keep identical)
// ---------------------------------------------------------------------------

function oneLine(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function yamlStr(s) {
  return `"${String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function fileUrl(path) {
  return `file://${encodeURI(String(path || '')).replace(/[?#()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

function linkText(s) {
  return String(s ?? '').replace(/([[\]])/g, '\\$1');
}

function splitLines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '').split('\n');
}

function itemTop(it) {
  if (Array.isArray(it.rects) && it.rects.length) return Math.min(...it.rects.map((r) => Number(r[1]) || 0));
  return 2;
}

/** Plain code-point comparison (matches Python's str ordering; localeCompare would not). */
function cmp(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  return x < y ? -1 : x > y ? 1 : 0;
}

export function sortItems(items) {
  return [...items].sort((a, b) => (
    (Number(a.page) || 0) - (Number(b.page) || 0)
    || itemTop(a) - itemTop(b)
    || cmp(a.created_at, b.created_at)
    || cmp(a.id, b.id)
  ));
}

function renderItem(it) {
  const out = [];
  if (it.kind === 'note') {
    const [first, ...rest] = splitLines(it.comment);
    out.push(`- 📝 **Page Note**: ${first.trim()}`);
    for (const l of rest) out.push(l.trim() ? `  ${l.trimEnd()}` : '');
    return out;
  }
  if (it.kind === 'qa') {
    out.push(`- ❓ **Q**: ${oneLine(it.question)}`);
    const quote = oneLine(it.quote);
    if (quote) out.push(`  > Quote: "${quote.length > 300 ? `${quote.slice(0, 300)}…` : quote}"`, '  >');
    const image = oneLine(it.image);
    if (image) out.push(`  > ![Captured region](${image})`, '  >');
    const status = it.answer_status || 'pending';
    if (status === 'done' && String(it.answer || '').trim()) {
      out.push('  > **A**:');
      for (const l of splitLines(it.answer)) out.push(l.trim() ? `  > ${l.trimEnd()}` : '  >');
    } else if (status === 'error') {
      out.push('  > ⚠️ Answer could not be synced; check the conversation.');
    } else if (status === 'untracked' || status === 'done') {
      out.push('  > (See conversation for answer)');
    } else {
      out.push('  > ⏳ Waiting for answer…');
    }
    return out;
  }
  const color = COLORS.includes(it.color) ? it.color : 'yellow';
  const quote = oneLine(it.quote);
  out.push(`- ${COLOR_EMOJI[color]} **${COLOR_LABELS[color]}**: ${quote ? `==${quote}==` : '(Region highlight)'}`);
  if (String(it.comment || '').trim()) {
    const [first, ...rest] = splitLines(it.comment);
    out.push(`  - 💬 ${first.trim()}`);
    for (const l of rest) out.push(l.trim() ? `    ${l.trimEnd()}` : '');
  }
  return out;
}

/** Text between the "My Notes" markers; null when the markers are missing. */
export function extractUserSection(text) {
  const s = String(text ?? '');
  const a = s.indexOf(USER_START_KEY);
  if (a < 0) return null;
  const lineEnd = s.indexOf('\n', a);
  if (lineEnd < 0) return null;
  const b = s.indexOf(USER_END_KEY, lineEnd);
  if (b < 0) return null;
  return s.slice(lineEnd + 1, b).replace(/^\n+|\s+$/g, '');
}

export function renderMarkdown(doc, items, userSection = '', now = new Date()) {
  const stamp = localStamp(now);
  const title = doc.title || stemOf(doc.name) || doc.id;
  const c = countItems(items);
  const pagesPart = Number(doc.pages) > 0 ? `${Number(doc.pages)} pages · ` : '';
  const lines = [
    '---',
    `title: ${yamlStr(title)}`,
    `source_pdf: ${yamlStr(doc.path || '')}`,
    `doc_id: ${yamlStr(doc.id)}`,
    `pages: ${Number(doc.pages) || 0}`,
    `highlights: ${c.highlights}`,
    `page_notes: ${c.notes}`,
    `questions: ${c.questions}`,
    `updated: ${yamlStr(stamp)}`,
    'note_type: pdf_reading_notes',
    '---',
    '',
    `# 📄 ${title} · Reading Notes`,
    '',
    `> Source: [${linkText(doc.name || title)}](${fileUrl(doc.path)}) · ${pagesPart}${c.highlights} highlights · ${c.notes} page notes · ${c.questions} Q&A · Updated ${stamp}`,
    '> Auto-generated and synced live by the Antigravity PDF Reader plugin. Write your own summary between the `My Notes` markers below; it is preserved on every sync.',
    '',
    USER_START,
    String(userSection ?? '').replace(/^\n+|\s+$/g, ''),
    USER_END,
  ];
  let curPage = null;
  for (const it of sortItems(items)) {
    if (it.page !== curPage) {
      curPage = it.page;
      lines.push('', `## Page ${it.page}`, '');
    }
    lines.push(...renderItem(it));
  }
  return `${lines.join('\n').replace(/\s+$/, '')}\n`;
}

export function markdownPath(doc) {
  return join(NOTES_ROOT, doc.md_name || `${sanitizeFileStem(stemOf(doc.name))}.md`);
}

function backupFile(path, text) {
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  writeFileAtomic(join(BACKUP_DIR, `${basename(path, '.md')}.${stamp}.md`), text);
}

/** Regenerate the Markdown note of a document; returns its path (null if nothing to write). */
export function writeMarkdown(docId, { now = new Date() } = {}) {
  const doc = getDoc(docId);
  if (!doc) return null;
  const items = loadItems(docId);
  const mdPath = markdownPath(doc);
  let existing = null;
  try {
    existing = readFileSync(mdPath, 'utf-8');
  } catch {}
  let userSection = '';
  if (existing !== null) {
    const ext = extractUserSection(existing);
    if (ext === null) backupFile(mdPath, existing); // user removed the markers: keep a copy before rewriting
    else userSection = ext;
  }
  if (!items.length && !userSection.trim()) {
    if (existing !== null && extractUserSection(existing) !== null) {
      try { unlinkSync(mdPath); } catch {}
    }
    return null;
  }
  writeFileAtomic(mdPath, renderMarkdown(doc, items, userSection, now));
  return mdPath;
}
