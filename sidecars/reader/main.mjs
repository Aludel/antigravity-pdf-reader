/**
 * PDF Reader backend (`pdf-reader/reader`) — Dual-Mode:
 *
 * 1. Antigravity Sidecar Mode: uses `sidecar_sdk` when launched by Antigravity.
 * 2. Standalone Local HTTP Mode (`--standalone` or when `sidecar_sdk` is absent):
 *    serves the exact same pdf.js UI + APIs over `node:http` on `127.0.0.1` so
 *    Claude Desktop, DeepSeek Harness (`dsh`), and CLI users get the full
 *    interactive reader, Night Mode, region crop, and live Typora sync.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './lib/store.mjs';
import { findAnswer } from './lib/transcript.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');
const RUN_DIR = process.env.PDF_READER_RUN_DIR || join(PLUGIN_ROOT, 'run');
const STATE_FILE = join(RUN_DIR, 'state.json');
const OPEN_REQUEST_FILE = join(RUN_DIR, 'open_request.json');
const STANDALONE_FILE = join(RUN_DIR, 'standalone.json');
const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const TYPORA_APP = IS_MAC
  ? (['/Applications/Typora.app', join(store.HOME, 'Applications', 'Typora.app')].find((p) => existsSync(p)) || '')
  : '';

const FORCE_STANDALONE = process.argv.includes('--standalone') || process.env.PDF_READER_STANDALONE === '1';

// Dynamic sidecar_sdk detection: native inside Antigravity, HTTP fallback everywhere else.
let SidecarApp = null;
let SdkResponse = null;
if (!FORCE_STANDALONE) {
  try {
    const sdk = await import('sidecar_sdk');
    SidecarApp = sdk.SidecarApp;
    SdkResponse = sdk.Response;
  } catch {
    SidecarApp = null;
  }
}
const IS_STANDALONE = !SidecarApp;
const STANDALONE_TOKEN = randomBytes(16).toString('hex');

class LocalResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status || 200;
    this.contentType = init.contentType || 'application/octet-stream';
    this.headers = init.headers || {};
  }
}
const ResponseClass = SdkResponse || LocalResponse;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };
const UI_FILES = ['index.html', 'loader.js', 'app.js', 'styles.css'];
const SERVER_FILES = ['main.mjs', 'lib/store.mjs', 'lib/transcript.mjs'];

mkdirSync(RUN_DIR, { recursive: true });

// In Antigravity sidecar mode (restart_policy "always"), exit on backend code update so host restarts it.
if (!IS_STANDALONE) {
  const serverSig = () => SERVER_FILES.map((f) => store.statSig(join(__dirname, f))).join('|');
  const bootSig = serverSig();
  setInterval(() => {
    if (serverSig() !== bootSig) {
      console.log('[pdf-reader] backend files changed, restarting');
      process.exit(0);
    }
  }, 2000).unref();
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function uiVersion() {
  return UI_FILES.map((f) => store.statSig(join(__dirname, f))).join('_');
}

function clip(s, n) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function publicDoc(d) {
  if (!d) return null;
  return {
    id: d.id,
    fp: d.fp,
    name: d.name,
    title: d.title,
    path: d.path,
    pages: d.pages || 0,
    last_page: d.last_page || 1,
    opened_at: d.opened_at || '',
    counts: d.counts || { highlights: 0, notes: 0, questions: 0 },
    md_name: d.md_name || '',
    missing: !existsSync(d.path),
  };
}

function requireDoc(id) {
  const doc = store.getDoc(id);
  if (!doc) throw new Error('Document not found in library; please reopen the PDF');
  return doc;
}

function run(file, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err });
    });
  });
}

async function openPathDefault(targetPath, { reveal = false, app = '' } = {}) {
  if (IS_MAC) {
    if (reveal) return run('/usr/bin/open', ['-R', targetPath]);
    if (app) return run('/usr/bin/open', ['-a', app, targetPath]);
    return run('/usr/bin/open', [targetPath]);
  }
  if (IS_WIN) {
    const args = reveal ? ['/select,', targetPath] : [targetPath];
    return run('explorer.exe', args);
  }
  return run('xdg-open', [reveal ? dirname(targetPath) : targetPath]);
}

function readOpenRequest() {
  const raw = store.readJson(OPEN_REQUEST_FILE, null);
  if (!raw || !raw.seq || !raw.doc_id) return null;
  const doc = store.getDoc(raw.doc_id);
  if (!doc) return null;
  return { seq: Number(raw.seq), page: Number(raw.page) || 0, doc: publicDoc(doc) };
}

// ---------------------------------------------------------------------------
// Q&A: message format + answer sync
// ---------------------------------------------------------------------------

const TAG_RE = /<\/?\s*PDF_READER_REQUEST[^>]*>/gi;

function buildAskMessage(doc, item, { standalone = false } = {}) {
  const quote = clip(String(item.quote || '').replace(TAG_RE, '').trim(), 3000);
  const question = String(item.question || '').replace(TAG_RE, '').trim();
  const lines = [`<PDF_READER_REQUEST id="${item.id}" doc_id="${doc.id}" page="${item.page}">`];
  lines.push(`Document: "${doc.name}"${doc.pages ? ` (${doc.pages} pages)` : ''}`);
  lines.push(`Path: ${doc.path}`);
  lines.push(`Location: Page ${item.page}`);
  const imgAbs = item.image ? store.captureAbsPath(item.image) : '';
  if (imgAbs && existsSync(imgAbs)) {
    lines.push(`Region capture: ${imgAbs}`);
  }
  if (quote) {
    lines.push('Selected text:');
    for (const l of quote.split(/\r?\n/)) lines.push(`> ${l}`);
  }
  lines.push('', `Question: ${question}`);
  if (standalone) {
    lines.push('', `(Note for MCP agent: after answering, call pdf_save_answer with qa_id="${item.id}" to archive your reply into this PDF's Q&A & Markdown notes.)`);
  }
  lines.push('</PDF_READER_REQUEST>');
  return lines.join('\n');
}

const pending = new Map(); // `${docId}|${itemId}` -> { docId, id, cid, since }

function trackPending(docId, item) {
  if (item?.kind !== 'qa' || item.answer_status !== 'pending' || !item.conversation_id) return;
  pending.set(`${docId}|${item.id}`, {
    docId,
    id: item.id,
    cid: item.conversation_id,
    since: Date.parse(item.created_at) || Date.now(),
  });
}

function rebuildPending() {
  for (const docId of store.listDocIdsWithItems()) {
    try {
      for (const it of store.loadItems(docId)) trackPending(docId, it);
    } catch {}
  }
}

function syncPending(onlyDoc = '') {
  for (const [key, p] of pending) {
    if (onlyDoc && p.docId !== onlyDoc) continue;
    let res;
    try {
      res = findAnswer(p.cid, p.id);
    } catch (err) {
      console.error('[pdf-reader] transcript read failed:', err.message);
      continue;
    }
    try {
      if (res.status === 'done') {
        store.patchItem(p.docId, p.id, res.answer
          ? { answer: res.answer, answer_status: 'done', answered_at: store.localISO() }
          : { answer_status: 'untracked' });
        pending.delete(key);
      } else if (Date.now() - p.since > 6 * 3600 * 1000) {
        store.patchItem(p.docId, p.id, { answer_status: 'error' });
        pending.delete(key);
      }
    } catch (err) {
      console.error('[pdf-reader] answer sync failed:', err.message);
    }
  }
}

rebuildPending();
setInterval(() => syncPending(), 3000).unref();

function pendingCount(docId) {
  let n = 0;
  for (const p of pending.values()) if (p.docId === docId) n += 1;
  return n;
}

// ---------------------------------------------------------------------------
// Route registration (shared between SidecarApp and Standalone HTTP server)
// ---------------------------------------------------------------------------

const pages = new Map();
const apis = new Map();

const app = SidecarApp ? new SidecarApp() : {
  page(urlPath, fn) { pages.set(urlPath, fn); },
  api(urlPath, fn) { apis.set(urlPath, fn); },
  run() { startStandaloneServer(); },
};

app.page('/', () => {
  const v = encodeURIComponent(uiVersion());
  const html = readFileSync(join(__dirname, 'index.html'), 'utf-8')
    .replace('href="/styles.css"', `href="/styles.css?v=${v}"`)
    .replace('src="/loader.js"', `src="/loader.js?v=${v}"`);
  return new ResponseClass(html, { contentType: MIME['.html'], headers: NO_CACHE });
});

// In standalone mode (Claude Desktop / DeepSeek Harness), Antigravity's gateway isn't injecting
// /preload.js, so serve a lightweight shim that syncs OS dark/light theme and adds the local token.
if (IS_STANDALONE) {
  const preloadJs = `(function () {
  window.__PDF_READER_STANDALONE__ = true;
  const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const dark = mq ? mq.matches : true;
    document.documentElement.style.setProperty('--background', dark ? '#141416' : '#ffffff');
  };
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  window.sidecar = {
    conversationId: '',
    fetch: (url, opts = {}) => fetch(url, {
      ...opts,
      headers: { 'Content-Type': 'application/json', 'x-pdf-reader-token': '${STANDALONE_TOKEN}', ...(opts.headers || {}) },
    }),
  };
})();\n`;
  app.page('/preload.js', () => new ResponseClass(preloadJs, { contentType: MIME['.js'], headers: NO_CACHE }));
}

for (const f of ['loader.js', 'app.js', 'styles.css']) {
  app.page(`/${f}`, () => new ResponseClass(readFileSync(join(__dirname, f)), {
    contentType: MIME[extname(f)],
    headers: NO_CACHE,
  }));
}

function registerStaticTree(urlPrefix, dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const url = `${urlPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      registerStaticTree(url, abs);
      continue;
    }
    const type = MIME[extname(entry.name).toLowerCase()] || 'application/octet-stream';
    app.page(url, () => new ResponseClass(readFileSync(abs), {
      contentType: type,
      headers: { 'Cache-Control': 'public, max-age=604800' },
    }));
  }
}
registerStaticTree('/vendor', join(__dirname, 'vendor'));

function api(urlPath, handler) {
  app.api(urlPath, async (data) => {
    try {
      return await handler(data || {});
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }, 'POST');
}

api('/api/health', () => ({ ok: true, mode: IS_STANDALONE ? 'standalone' : 'sidecar', pid: process.pid }));

api('/api/client-log', (d) => {
  const level = ['error', 'warn', 'info'].includes(d.level) ? d.level : 'info';
  const line = `[pdf-reader][client ${level}] ${clip(String(d.message || '').replace(/\s+/g, ' '), 600)}`;
  const stack = clip(String(d.stack || ''), 1500);
  if (level === 'error') console.error(line, stack ? `\n${stack}` : '');
  else console.log(line);
  return { ok: true };
});

api('/api/library', () => ({
  ok: true,
  docs: store.listDocs().slice(0, 200).map(publicDoc),
  notesRoot: store.NOTES_ROOT,
  typora: Boolean(TYPORA_APP),
  standalone: IS_STANDALONE,
}));

api('/api/open', (d) => {
  let doc;
  if (d.path) {
    doc = store.registerDoc(d.path);
  } else {
    doc = requireDoc(d.doc);
    if (!existsSync(doc.path)) throw new Error(`File not found: ${doc.path}`);
    doc = store.registerDoc(doc.path);
  }
  return { ok: true, doc: publicDoc(doc) };
});

api('/api/pick', async () => {
  if (!IS_MAC) {
    throw new Error('Native file picker is macOS-only; drag & drop a PDF onto the reader or use pdf_open(path) in chat');
  }
  const res = await run('/usr/bin/osascript', [
    '-e', 'activate',
    '-e', 'set f to choose file with prompt "Choose a PDF to read" of type {"com.adobe.pdf"}',
    '-e', 'POSIX path of f',
  ], 10 * 60 * 1000);
  if (!res.ok) {
    if (/-128|User canceled/i.test(res.stderr)) return { ok: false, cancelled: true };
    throw new Error(res.stderr.trim() || 'Could not open file chooser');
  }
  return { ok: true, doc: publicDoc(store.registerDoc(res.stdout.trim())) };
});

api('/api/upload', (d) => {
  const buf = Buffer.from(String(d.data || ''), 'base64');
  if (buf.length < 16 || !buf.subarray(0, 1024).includes('%PDF-')) throw new Error('Dropped file is not a valid PDF');
  let stem = store.sanitizeFileStem(basename(String(d.name || 'document.pdf')).replace(/\.pdf$/i, ''));
  mkdirSync(store.IMPORT_DIR, { recursive: true });
  let target = join(store.IMPORT_DIR, `${stem}.pdf`);
  for (let i = 2; existsSync(target); i += 1) {
    if (readFileSync(target).equals(buf)) break;
    target = join(store.IMPORT_DIR, `${stem} (${i}).pdf`);
  }
  if (!existsSync(target)) writeFileSync(target, buf);
  stem = basename(target);
  return { ok: true, doc: publicDoc(store.registerDoc(target)), savedAs: target, name: stem };
});

function jsonError(status, error) {
  return new ResponseClass(JSON.stringify({ ok: false, error }), { status, contentType: MIME['.json'] });
}

api('/api/pdf', (d) => {
  const doc = store.getDoc(d.doc);
  if (!doc || !existsSync(doc.path)) return jsonError(404, 'PDF file not found');
  return new ResponseClass(readFileSync(doc.path), { contentType: 'application/pdf', headers: NO_CACHE });
});

api('/api/pdf/info', (d) => {
  const doc = requireDoc(d.doc);
  if (!existsSync(doc.path)) throw new Error(`File not found: ${doc.path}`);
  return { ok: true, size: statSync(doc.path).size };
});

const MAX_RANGE = 8 * 1024 * 1024;
api('/api/pdf/range', (d) => {
  const doc = store.getDoc(d.doc);
  if (!doc || !existsSync(doc.path)) return jsonError(404, 'PDF file not found');
  const size = statSync(doc.path).size;
  const begin = Math.max(0, parseInt(d.begin, 10) || 0);
  const end = Math.min(size, parseInt(d.end, 10) || 0);
  if (end <= begin || end - begin > MAX_RANGE) return jsonError(400, 'Invalid byte range');
  const buf = Buffer.alloc(end - begin);
  const fd = openSync(doc.path, 'r');
  try {
    readSync(fd, buf, 0, buf.length, begin);
  } finally {
    closeSync(fd);
  }
  return new ResponseClass(buf, { contentType: 'application/octet-stream', headers: NO_CACHE });
});

api('/api/doc', (d) => {
  const doc = requireDoc(d.doc);
  syncPending(doc.id);
  const md = store.markdownPath(doc);
  return {
    ok: true,
    doc: publicDoc(doc),
    items: store.loadItems(doc.id),
    sig: store.itemsSig(doc.id),
    mdPath: existsSync(md) ? md : '',
    pendingQa: pendingCount(doc.id),
  };
});

api('/api/doc/meta', (d) => {
  const doc = store.updateDoc(String(d.doc || ''), {
    ...(d.pages != null ? { pages: d.pages } : {}),
    ...(d.last_page ? { last_page: d.last_page } : {}),
    ...(d.meta_title ? { meta_title: d.meta_title } : {}),
  }, d.fp);
  return { ok: Boolean(doc), doc: publicDoc(doc) };
});

api('/api/forget', (d) => ({ ok: store.forgetDoc(String(d.doc || '')) }));

api('/api/poll', (d) => {
  const docId = String(d.doc || '');
  const out = { ok: true, openRequest: readOpenRequest(), uiVersion: uiVersion() };
  if (docId && store.getDoc(docId)) {
    syncPending(docId);
    out.sig = store.itemsSig(docId);
    out.pendingQa = pendingCount(docId);
    if (d.sig !== out.sig) out.items = store.loadItems(docId);
  }
  return out;
});

api('/api/state', (d) => {
  const prev = store.readJson(STATE_FILE, {}) || {};
  const doc = d.doc ? store.getDoc(d.doc) : null;
  const sel = d.selection && typeof d.selection === 'object' && String(d.selection.text || '').trim()
    ? { page: parseInt(d.selection.page, 10) || 0, text: clip(d.selection.text, 4000), at: String(d.selection.at || store.localISO()) }
    : null;
  const state = {
    updated_at: store.localISO(),
    mode: IS_STANDALONE ? 'standalone' : 'sidecar',
    conversation_id: String(d.cid || ''),
    doc_id: doc?.id || '',
    name: doc?.name || '',
    path: doc?.path || '',
    pages: doc?.pages || 0,
    page: parseInt(d.page, 10) || 0,
    visible_pages: Array.isArray(d.visible) ? d.visible.map((n) => parseInt(n, 10)).filter((n) => n > 0).slice(0, 12) : [],
    selection: sel,
    pending_quote: d.quote && String(d.quote.text || '').trim()
      ? { page: parseInt(d.quote.page, 10) || 0, text: clip(d.quote.text, 4000) }
      : null,
    pending_qa: prev.pending_qa || null,
  };
  store.writeJsonAtomic(STATE_FILE, state);
  return { ok: true };
});

api('/api/annot/anchor', (d) => ({
  ok: store.saveAnchor(d.doc, d.fp, d.id, d.rects),
}));

api('/api/annot/upsert', (d) => {
  const doc = requireDoc(d.doc);
  const item = store.upsertItem(doc.id, d.item || {});
  return { ok: true, item, sig: store.itemsSig(doc.id) };
});

api('/api/annot/delete', (d) => {
  const doc = requireDoc(d.doc);
  const item = store.deleteItem(doc.id, String(d.id || ''));
  pending.delete(`${doc.id}|${d.id}`);
  return { ok: true, item, sig: store.itemsSig(doc.id) };
});

api('/api/capture', (d) => {
  const abs = store.captureAbsPath(d.image);
  if (!abs || !existsSync(abs)) return jsonError(404, 'Capture file not found');
  return new ResponseClass(readFileSync(abs), { contentType: MIME['.png'], headers: NO_CACHE });
});

api('/api/qa/create', (d) => {
  const doc = requireDoc(d.doc);
  const cid = String(d.cid || '');
  const standaloneAsk = IS_STANDALONE || Boolean(d.standalone);
  const id = store.newItemId('qa');
  const image = d.image ? store.saveCapturePng(id, d.image) : '';
  const item = store.upsertItem(doc.id, {
    id,
    kind: 'qa',
    page: d.page,
    quote: d.quote || '',
    prefix: d.prefix || '',
    suffix: d.suffix || '',
    rects: d.rects || [],
    image,
    question: String(d.question || '').trim(),
    conversation_id: cid,
    answer_status: (cid || standaloneAsk) ? 'pending' : 'untracked',
    color: 'blue',
  });
  if (cid) trackPending(doc.id, item);

  // Expose the latest unanswered question in state.json so Claude Desktop & DeepSeek Harness
  // can see and answer it via `pdf_current` + `pdf_save_answer` even without pasting!
  if (standaloneAsk) {
    const prev = store.readJson(STATE_FILE, {}) || {};
    const imgAbs = image ? store.captureAbsPath(image) : '';
    prev.pending_qa = {
      qa_id: item.id,
      doc_id: doc.id,
      doc_name: doc.name,
      page: item.page,
      question: item.question,
      quote: item.quote || '',
      capture_image: imgAbs && existsSync(imgAbs) ? imgAbs : null,
      created_at: item.created_at,
    };
    store.writeJsonAtomic(STATE_FILE, prev);
  }
  return {
    ok: true,
    item,
    message: buildAskMessage(doc, item, { standalone: standaloneAsk }),
    standalone: standaloneAsk,
    sig: store.itemsSig(doc.id),
  };
});

api('/api/export', async (d) => {
  const doc = requireDoc(d.doc);
  const md = store.writeMarkdown(doc.id);
  if (!md) return { ok: false, error: 'No notes yet for this PDF — highlight a passage or ask a question first' };
  if (d.open === 'typora') {
    const res = await openPathDefault(md, { app: TYPORA_APP });
    if (!res.ok) throw new Error(res.stderr.trim() || 'Failed to open notes');
  } else if (d.open === 'finder') {
    await openPathDefault(md, { reveal: true });
  }
  return { ok: true, path: md, typora: Boolean(TYPORA_APP) };
});

api('/api/reveal', async (d) => {
  if (d.what === 'notes-root') {
    mkdirSync(store.NOTES_ROOT, { recursive: true });
    await openPathDefault(store.NOTES_ROOT);
    return { ok: true };
  }
  const doc = requireDoc(d.doc);
  if (!existsSync(doc.path)) throw new Error('PDF file not found on disk');
  const res = d.what === 'external'
    ? await openPathDefault(doc.path)
    : await openPathDefault(doc.path, { reveal: true });
  return { ok: res.ok, error: res.ok ? undefined : res.stderr.trim() };
});

// ---------------------------------------------------------------------------
// Standalone Local HTTP Server (for Claude Desktop, DeepSeek Harness, CLI)
// ---------------------------------------------------------------------------

function sendHttp(res, out) {
  if (out instanceof LocalResponse) {
    res.writeHead(out.status, { 'Content-Type': out.contentType, ...out.headers });
    res.end(out.body);
    return;
  }
  const json = Buffer.from(JSON.stringify(out ?? {}), 'utf-8');
  res.writeHead(200, { 'Content-Type': MIME['.json'], ...NO_CACHE });
  res.end(json);
}

function startStandaloneServer() {
  const basePort = parseInt(process.env.PDF_READER_PORT || '18765', 10) || 18765;
  const server = http.createServer(async (req, res) => {
    try {
      const host = `127.0.0.1:${req.socket.localPort}`;
      const origin = req.headers.origin;
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (req.headers.host !== host || (origin !== undefined && origin !== `http://${host}`)) {
        res.writeHead(403).end();
        return;
      }
      const u = new URL(req.url || '/', `http://${host}`);
      if (req.method === 'GET' && u.pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': MIME['.json'] });
        res.end(JSON.stringify({ ok: true, mode: 'standalone', pid: process.pid }));
        return;
      }
      if (req.method === 'GET') {
        const handler = pages.get(u.pathname);
        if (!handler) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        sendHttp(res, await handler());
        return;
      }
      if (req.method === 'POST') {
        const tok = req.headers['x-pdf-reader-token'];
        if (tok !== STANDALONE_TOKEN) {
          res.writeHead(403, { 'Content-Type': MIME['.json'] });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden' }));
          return;
        }
        const handler = apis.get(u.pathname);
        if (!handler) {
          res.writeHead(404, { 'Content-Type': MIME['.json'] });
          res.end(JSON.stringify({ ok: false, error: 'Unknown API route' }));
          return;
        }
        const chunks = [];
        let total = 0;
        for await (const ch of req) {
          total += ch.length;
          if (total > 450 * 1024 * 1024) {
            res.writeHead(413, { 'Content-Type': MIME['.json'] });
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            return;
          }
          chunks.push(ch);
        }
        const raw = Buffer.concat(chunks).toString('utf-8');
        const payload = raw ? JSON.parse(raw) : {};
        sendHttp(res, await handler(payload));
        return;
      }
      res.writeHead(405).end();
    } catch (err) {
      res.writeHead(500, { 'Content-Type': MIME['.json'] });
      res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    }
  });

  const tryListen = (port, attemptsLeft) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
        tryListen(port + 1, attemptsLeft - 1);
      } else {
        console.error('[pdf-reader] standalone server failed:', err.message);
        process.exit(1);
      }
    });
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const url = `http://127.0.0.1:${actualPort}`;
      store.writeJsonAtomic(STANDALONE_FILE, {
        pid: process.pid,
        port: actualPort,
        url,
        started_at: store.localISO(),
      });
      console.log(`[pdf-reader] standalone reader listening on ${url}`);
      if (process.argv.includes('--self-test')) {
        setTimeout(() => {
          try { unlinkSync(STANDALONE_FILE); } catch {}
          process.exit(0);
        }, 150);
      }
    });
  };

  const cleanup = () => {
    try {
      const cur = store.readJson(STANDALONE_FILE, null);
      if (cur && cur.pid === process.pid) unlinkSync(STANDALONE_FILE);
    } catch {}
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  tryListen(basePort, 20);
}

app.run();
