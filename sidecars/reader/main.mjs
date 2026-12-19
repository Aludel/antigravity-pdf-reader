/**
 * PDF Reader v2 Thin Node Gateway (`pdf-reader/reader`) — Dual-Mode:
 *
 * 1. Antigravity Sidecar Mode: uses `sidecar_sdk` when launched by Antigravity.
 * 2. Standalone Local HTTP Mode (`--standalone` or when `sidecar_sdk` is absent):
 *    serves the exact same pdf.js UI + APIs over `node:http` on `127.0.0.1` so
 *    Claude Desktop, DeepSeek Harness (`dsh`), and CLI users get the full
 *    interactive reader, 1-step area crop, book page offset, and live Typora sync.
 *
 * Storage architecture:
 * - Zero-IPC fast paths in Node: static files, /preload.js, /vendor/*,
 *   /api/pdf + /api/pdf/info + /api/pdf/range, /api/capture,
 *   and /api/state (atomic, versioned viewer state and context capture).
 * - Storage mutations & bundle reads delegate to ONE lazily-spawned persistent
 *   `python3 -u pdf_store.py --stdio-worker` child process (JSON Lines RPC).
 */

import { knowledgeLinkRoutes } from './knowledge-link-routes.mjs';
import { MAX_PNG_BYTES, MAX_STORED_PNG_BYTES, PdfUploads, requestBodyLimit } from './transfers.mjs';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');
const IS_WHEEL_LAYOUT = basename(__dirname) === 'antigravity_pdf_reader_assets';
const HOME = homedir();
const NOTES_ROOT = process.env.PDF_READER_NOTES_DIR || join(HOME, 'Documents', 'PDF Notes');
const DATA_DIR = join(NOTES_ROOT, '.pdfnotes');
const CAPTURES_DIR = join(DATA_DIR, 'captures');
// Shared with server/mcp_server.py and loader.js; not the release version.
const READER_PROTOCOL = 4;
const FORCE_STANDALONE = process.argv.includes('--standalone') || process.env.PDF_READER_STANDALONE === '1';
// Only adopt the shared runtime directory when the spawning MCP launcher
// has the same protocol. Old entry points use the private bootstrap path.
const compatibleRunDir = FORCE_STANDALONE && process.env.PDF_READER_GATEWAY_PROTOCOL === String(READER_PROTOCOL)
  ? process.env.PDF_READER_GATEWAY_RUN_DIR : '';
const RUN_DIR = compatibleRunDir || process.env.PDF_READER_RUN_DIR
  || join(DATA_DIR, 'run');
const STATE_FILE = join(RUN_DIR, `state-v${READER_PROTOCOL}.json`);
const CONTEXT_CAPTURE_FILE = join(RUN_DIR, `context_capture-v${READER_PROTOCOL}.png`);

const MAX_SINGLE_CAPTURE_BYTES = 12 * 1024 * 1024;
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const MAX_SINGLE_CAPTURE_URL_LENGTH = PNG_DATA_URL_PREFIX.length + 4 * Math.ceil(MAX_SINGLE_CAPTURE_BYTES / 3);

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const TYPORA_APP = IS_MAC
  ? (['/Applications/Typora.app', join(HOME, 'Applications', 'Typora.app')].find((p) => existsSync(p)) || '')
  : '';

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
// Do not send PDF-open or navigation commands to a still-running old reader.
const STANDALONE_FILE = join(RUN_DIR, `standalone-v${READER_PROTOCOL}.json`);
const requestSuffix = `-${IS_STANDALONE ? 'standalone' : 'sidecar'}-v${READER_PROTOCOL}`;
const OPEN_REQUEST_FILE = join(RUN_DIR, `open_request${requestSuffix}.json`);
const NAV_REQUEST_FILE = join(RUN_DIR, `nav_request${requestSuffix}.json`);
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
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };
const UI_FILES = ['index.html', 'loader.js', 'app.js', 'styles.css', 'knowledge.css'];
const MODULE_FILES = ['bus.js', 'state.js', 'api.js', 'md-math.js', 'agent-beacon.js', 'tray.js', 'ai-annot.js', 'question-delivery.js', 'question.js', 'reader-chat.js', 'notes-split.js', 'page-groups.js', 'graph-ai.js', 'book-index.js', 'knowledge.js', 'knowledge-mastery.js', 'knowledge-links.js', 'knowledge-link-ai.js', 'pdf-export.js', 'main.js'];
const SERVER_FILES = ['main.mjs', 'transfers.mjs', 'knowledge-link-routes.mjs'];
const GATEWAY_OWNER_ID = `gw_${process.pid}_${randomBytes(4).toString('hex')}`;
const revokingReaderViews = new Map();
const READER_VIEW_RE = /^rv_[0-9a-f]{32}$/;
const readerViewKey = (doc, fp, view) => JSON.stringify([doc, fp, view]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DOC_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const CAPTURE_REL_RE = /^\.pdfnotes\/captures\/([a-z]{2,4}_[A-Za-z0-9_-]{4,80}\.png)$/;

// Resolve the deepest existing parent, including symlinks, before creating a new
// notes root. This mirrors pathlib.Path.resolve() in the MCP process.
function canonicalNotesRoot() {
  let current = resolve(NOTES_ROOT);
  const suffix = [];
  for (;;) {
    try {
      const path = join(realpathSync.native(current), ...suffix);
      return IS_WIN ? path.toLowerCase() : path;
    } catch (err) {
      const parent = dirname(current);
      if (err?.code !== 'ENOENT' || parent === current) throw err;
      suffix.unshift(basename(current));
      current = parent;
    }
  }
}

const LIBRARY_SCOPE = createHash('sha256').update(canonicalNotesRoot(), 'utf8').digest('hex');

function claimRuntimeScope() {
  const marker = join(RUN_DIR, 'library-scope');
  const owner = join(marker, 'owner');
  const matches = () => {
    try { return readFileSync(owner, 'utf8') === LIBRARY_SCOPE; } catch { return false; }
  };
  if (matches()) return;
  const message = `Reader runtime directory ${RUN_DIR} cannot be used by this notes library. `
    + 'Choose a different PDF_READER_RUN_DIR, or close all readers and move the old runtime directory aside.';
  try {
    mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
    if (!lstatSync(marker, { throwIfNoEntry: false })) {
      const tmp = mkdtempSync(join(RUN_DIR, '.reader-scope-'));
      try {
        const staged = join(tmp, 'scope');
        mkdirSync(staged, { mode: 0o700 });
        writeFileSync(join(staged, 'owner'), LIBRARY_SCOPE, { mode: 0o600 });
        try { renameSync(staged, marker); } catch (err) {
          if (!lstatSync(marker, { throwIfNoEntry: false })) throw err;
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  } catch (err) {
    throw new Error(message, { cause: err });
  }
  if (!matches()) throw new Error(message);
}
claimRuntimeScope();

// ---------------------------------------------------------------------------
// low-level fs & time helpers
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

function localISO(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function statSig(path) {
  try {
    const st = statSync(path);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return '0:0';
  }
}


function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return fallback;
  }
}

function writeBufferAtomic(path, buf) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, path);
}

function writeJsonAtomic(path, obj) {
  writeBufferAtomic(path, Buffer.from(`${JSON.stringify(obj, null, 2)}\n`, 'utf-8'));
}

function uiVersion() {
  const rootSigs = UI_FILES.map((f) => statSig(join(__dirname, f)));
  const modSigs = MODULE_FILES.map((f) => statSig(join(__dirname, 'modules', f)));
  return [...rootSigs, ...modSigs].join('_');
}

function clip(s, n) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function decodePngDataUrl(raw, maxBytes = MAX_PNG_BYTES) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const b64 = s.replace(/^data:image\/png;base64,/i, '');
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 24 || buf.length > maxBytes) {
    throw new Error(maxBytes <= MAX_STORED_PNG_BYTES ? 'Capture image exceeds 12 MiB' : 'Invalid PNG capture size');
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Invalid PNG capture signature');
  }
  return buf;
}

function safeUnlink(path) {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {}
}

// In Antigravity sidecar mode (restart_policy "always"), exit on backend code update so host restarts it.
if (!IS_STANDALONE) {
  const serverSig = () => SERVER_FILES.map((f) => statSig(join(__dirname, f))).join('|');
  const bootSig = serverSig();
  setInterval(() => {
    if (serverSig() !== bootSig) {
      console.log('[pdf-reader] backend files changed, restarting');
      process.exit(0);
    }
  }, 2000).unref();
}

// ---------------------------------------------------------------------------
// Lazy persistent Python stdio worker (server/pdf_store.py --stdio-worker)
// ---------------------------------------------------------------------------

function locatePdfStore() {
  const candidates = [
    join(__dirname, '..', '..', 'server', 'pdf_store.py'), // repo / plugin layout
    join(__dirname, '..', 'pdf_store.py'), // PyPI wheel layout
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(`pdf_store.py not found (checked: ${candidates.join(', ')})`);
}

function locatePython() {
  const envPy = String(process.env.PDF_READER_PYTHON || '').trim();
  if (envPy) {
    if (!envPy.includes('/') && !envPy.includes('\\')) return envPy;
    if (existsSync(envPy)) return envPy;
  }
  const candidates = [
    '/opt/miniconda3/bin/python3',
    join(HOME, 'miniconda3', 'bin', 'python3'),
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return 'python3';
}

class StoreWorker {
  constructor() {
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closing = false;
  }

  ensureStarted() {
    if (this.child && this.child.exitCode === null && !this.child.killed && this.child.stdin?.writable) {
      return this.child;
    }
    const storeScript = locatePdfStore();
    const pyBin = locatePython();
    const child = spawn(pyBin, ['-u', storeScript, '--stdio-worker'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PDF_READER_NOTES_DIR: NOTES_ROOT,
        PDF_READER_RUN_DIR: RUN_DIR,
      },
    });
    this.child = child;
    let buf = '';

    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          console.error('[pdf-reader][py-store] non-JSON stdout:', clip(line, 300));
          continue;
        }
        const entry = this.pending.get(msg?.id);
        if (entry?.child !== child) continue;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(String(msg.error || 'Storage RPC failed')));
      }
    });

    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) console.error('[pdf-reader][py-store]', clip(text, 800));
    });

    const onDown = (reason) => {
      if (this.child === child) this.child = null;
      for (const [id, entry] of this.pending) {
        if (entry.child !== child) continue;
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };

    // A broken pipe is reported asynchronously on stdin, not by throwing
    // from write(). Fail these calls; a later explicit request can start a
    // new worker, but replaying a mutation could duplicate an unknown outcome.
    child.stdin.on('error', (err) => {
      onDown(`Python store worker input failed: ${err.message}`);
      if (child.exitCode === null && !child.killed) child.kill();
    });
    child.on('error', (err) => onDown(`Python store worker failed: ${err.message}`));
    child.on('exit', (code, signal) => {
      onDown(`Python store worker exited (code=${code}, signal=${signal})`);
    });
    return child;
  }

  call(method, params = {}, timeoutMs = 30000) {
    if (this.closing) return Promise.reject(new Error('Gateway is shutting down'));
    let child;
    try {
      child = this.ensureStarted();
    } catch (err) {
      return Promise.reject(err);
    }
    const id = this.nextId++;
    const payload = `${JSON.stringify({ id, method, params })}\n`;
    return new Promise((resolveCall, rejectCall) => {
      const timer = timeoutMs === null ? null : setTimeout(() => {
        this.pending.delete(id);
        rejectCall(new Error(`Storage RPC timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { child, resolve: resolveCall, reject: rejectCall, timer });
      try {
        child.stdin.write(payload, 'utf-8');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectCall(new Error(`Failed to write to store worker: ${err.message}`));
      }
    });
  }

  shutdown() {
    this.closing = true;
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && !child.killed) {
      try { child.stdin?.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
    }
  }
}

const worker = new StoreWorker();
let visionWorker = null;
let visionBusy = false;
let visionIdleTimer = null;
let exportWorker = null;
process.on('exit', () => {
  clearTimeout(visionIdleTimer);
  exportWorker?.shutdown();
  visionWorker?.shutdown();
  worker.shutdown();
});

// ---------------------------------------------------------------------------
// doc cache & helper functions
// ---------------------------------------------------------------------------

const docCache = new Map();

function cacheDoc(d) {
  if (d && d.id) docCache.set(d.id, d);
  return d || null;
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
    ...(d.last_page_intent && { last_page_intent: d.last_page_intent }),
    pdf_offset: Number(d.pdf_offset) || 0,
    page_labels: d.page_labels || null,
    opened_at: d.opened_at || '',
    counts: d.counts || { highlights: 0, areas: 0, notes: 0, questions: 0 },
    md_name: d.md_name || '',
    missing: !d.path || !existsSync(d.path),
  };
}

async function getDocCached(docId, { refresh = false } = {}) {
  const id = String(docId || '').trim();
  if (!id) return null;
  if (!refresh && docCache.has(id)) return docCache.get(id);
  const res = await worker.call('get_doc', { doc: id });
  const doc = res?.doc || null;
  if (doc) cacheDoc(doc);
  else docCache.delete(id);
  return doc;
}

async function requireDoc(docId) {
  const doc = await getDocCached(docId);
  if (!doc) throw new Error('Document not found in library; please reopen the PDF');
  return doc;
}

function run(file, args, timeout = 15000) {
  return new Promise((resolveRun) => {
    execFile(file, args, { timeout }, (err, stdout, stderr) => {
      resolveRun({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err });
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

// Only open/navigation requests are cached. Polling still reads SQLite signatures.
let openReqSig = '';
let openReqCached = null;

async function readOpenRequestFast() {
  const sig = statSig(OPEN_REQUEST_FILE);
  if (sig === openReqSig) return openReqCached;
  openReqSig = sig;
  if (sig === '0:0') {
    openReqCached = null;
    return null;
  }
  const raw = readJson(OPEN_REQUEST_FILE, null);
  if (!raw || !raw.seq || !raw.doc_id) {
    openReqCached = null;
    return null;
  }
  const doc = await getDocCached(raw.doc_id, { refresh: true });
  if (!doc) {
    openReqCached = null;
    return null;
  }
  openReqCached = {
    seq: Number(raw.seq),
    page: Number(raw.page) || 0,
    doc: publicDoc(doc),
  };
  return openReqCached;
}

let navReqSig = '';
let navReqCached = null;

function readNavRequestFast() {
  const sig = statSig(NAV_REQUEST_FILE);
  if (sig === navReqSig) return navReqCached;
  navReqSig = sig;
  if (sig === '0:0') {
    navReqCached = null;
    return null;
  }
  const raw = readJson(NAV_REQUEST_FILE, null);
  if (!raw || !raw.seq) {
    navReqCached = null;
    return null;
  }
  navReqCached = {
    seq: Number(raw.seq),
    doc_id: String(raw.doc_id || ''),
    page: Number(raw.page) || 0,
    quote: String(raw.quote || ''),
    bbox: Array.isArray(raw.bbox) && raw.bbox.length === 4 ? raw.bbox.map(Number) : null,
    spotlight: raw.spotlight !== false,
    at: String(raw.at || ''),
  };
  return navReqCached;
}

let lastLibSig = '';

function computeBookPage(pdfPage, pdfOffset, pageLabels = null) {
  const p = parseInt(pdfPage, 10) || 0;
  if (p <= 0) return '';
  const off = parseInt(pdfOffset, 10) || 0;
  const lbl = Array.isArray(pageLabels) && pageLabels[p - 1] ? String(pageLabels[p - 1]).trim() : '';
  if (off !== 0) {
    const bp = p - off;
    if (bp > 0) return String(bp);
    return lbl || `front-${p}`;
  }
  return lbl || String(p);
}

function resolveCapturePath(rel) {
  const s = String(rel || '').trim();
  if (!s) return null;
  if (s === '__context__' || s === 'context_capture.png') {
    return CONTEXT_CAPTURE_FILE;
  }
  const m = CAPTURE_REL_RE.exec(s);
  if (!m) return null;
  const abs = resolve(CAPTURES_DIR, m[1]);
  const root = resolve(CAPTURES_DIR);
  if (!abs.startsWith(`${root}${sep}`) && abs !== root) return null;
  return abs;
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
  let html = readFileSync(join(__dirname, 'index.html'), 'utf-8')
    .replace('href="/styles.css"', `href="/styles.css?v=${v}"`)
    .replace('src="/loader.js"', `src="/loader.js?v=${v}"`);
  if (existsSync(join(__dirname, 'vendor', 'katex', 'katex.min.css'))) {
    html = html.replace('</head>', `  <link rel="stylesheet" href="/vendor/katex/katex.min.css?v=${v}" />\n</head>`);
  }
  return new ResponseClass(html, { contentType: MIME['.html'], headers: NO_CACHE });
});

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

for (const f of ['loader.js', 'app.js', 'styles.css', 'knowledge.css']) {
  const abs = join(__dirname, f);
  app.page(`/${f}`, () => {
    if (!existsSync(abs)) return jsonError(404, `Asset not found: ${f}`);
    return new ResponseClass(readFileSync(abs), {
      contentType: MIME[extname(f)],
      headers: NO_CACHE,
    });
  });
}

function registerStaticTree(urlPrefix, dir) {
  if (!existsSync(dir)) return;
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
for (const mf of MODULE_FILES) {
  const abs = join(__dirname, 'modules', mf);
  app.page(`/modules/${mf}`, () => {
    if (!existsSync(abs)) return jsonError(404, `Module not found: ${mf}`);
    return new ResponseClass(readFileSync(abs), { contentType: MIME['.js'], headers: NO_CACHE });
  });
}

function api(urlPath, handler) {
  app.api(urlPath, async (data) => {
    try {
      return await handler(data || {});
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }, 'POST');
}

function jsonError(status, error) {
  return new ResponseClass(JSON.stringify({ ok: false, error }), { status, contentType: MIME['.json'] });
}

const RELEASES_URL = 'https://github.com/Aludel/antigravity-pdf-reader/releases';
const LATEST_RELEASE_API = 'https://api.github.com/repos/Aludel/antigravity-pdf-reader/releases/latest';
const ALLOWED_URL_PREFIX = 'https://github.com/Aludel/antigravity-pdf-reader';

function detectAppVersion() {
  for (const rel of ['plugin.json', 'package.json']) {
    try {
      const p = join(PLUGIN_ROOT, rel);
      if (!existsSync(p)) continue;
      const v = String(JSON.parse(readFileSync(p, 'utf-8'))?.version || '').trim();
      if (v) return v.replace(/^v/i, '');
    } catch {}
  }
  return '3.0.0';
}

function detectInstallChannel() {
  if (existsSync(join(PLUGIN_ROOT, '.git'))) return 'git';
  if (IS_WHEEL_LAYOUT) return 'pypi';
  if (!IS_STANDALONE) return 'antigravity';
  return 'standalone';
}

const APP_VERSION = detectAppVersion();
const INSTALL_CHANNEL = detectInstallChannel();

function parseSemver(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '').split('+')[0];
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

function compareSemver(aRaw, bRaw) {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) return 0;
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] > b[k] ? 1 : -1;
  }
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) > Number(y) ? 1 : -1;
    if (xn !== yn) return xn ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

function updateCommandForChannel(channel) {
  if (channel === 'git') return 'git pull && bash bin/install.sh --target all';
  if (channel === 'pypi') return 'pip install -U antigravity-pdf-reader';
  if (channel === 'antigravity') return 'agy plugin install https://github.com/Aludel/antigravity-pdf-reader';
  return 'bash bin/install.sh --target all';
}

// --- Zero-IPC endpoints ---

api('/api/health', () => ({
  ok: true,
  mode: IS_STANDALONE ? 'standalone' : 'sidecar',
  pid: process.pid,
  gateway_protocol: READER_PROTOCOL,
  reader_chat: 1,
  version: APP_VERSION,
  channel: INSTALL_CHANNEL,
}));

// Separate atomic files keep simultaneous updates from different gateways independent.
const preferenceTypes = new Map([
  ['color', ['yellow', 'red', 'green', 'blue']], ['defaultZoom', ['page-width', 'page-fit']],
  ['lang', ['zh', 'en']], ...['night', 'autoHideBar', 'showNativeAnnots', 'linkPreviews', 'knowledgeEnabled']
    .map(key => [key, [true, false]]),
]);
const preferenceFile = key => join(DATA_DIR, 'preferences', key + '.json');
api('/api/preferences', data => {
  if (Object.keys(data).length) {
    const { key, value } = data;
    if (!preferenceTypes.get(key)?.includes(value)) throw new Error('Invalid reader preference');
    writeJsonAtomic(preferenceFile(key), value);
    return { ok: true };
  }
  const preferences = {};
  for (const [key, values] of preferenceTypes) {
    const value = readJson(preferenceFile(key), null);
    if (values.includes(value)) preferences[key] = value;
  }
  return { ok: true, preferences };
});

api('/api/update/check', async () => {
  try {
    const res = await fetch(LATEST_RELEASE_API, {
      method: 'GET',
      signal: AbortSignal.timeout(6000),
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `antigravity-pdf-reader/${APP_VERSION}`,
      },
    });
    if (!res.ok) {
      const reason = res.status === 403
        ? 'GitHub API rate limit exceeded (HTTP 403)'
        : `GitHub Releases API returned HTTP ${res.status}`;
      return {
        ok: false,
        currentVersion: APP_VERSION,
        channel: INSTALL_CHANNEL,
        releaseUrl: RELEASES_URL,
        error: reason,
      };
    }
    const data = await res.json();
    const rawTag = String(data?.tag_name || data?.name || '').trim();
    const latestVersion = rawTag.replace(/^v/i, '');
    if (!latestVersion || !parseSemver(latestVersion)) {
      return {
        ok: false,
        currentVersion: APP_VERSION,
        channel: INSTALL_CHANNEL,
        releaseUrl: RELEASES_URL,
        error: 'Latest release version could not be parsed',
      };
    }
    const htmlUrl = String(data?.html_url || '').trim();
    const releaseUrl = htmlUrl.startsWith(ALLOWED_URL_PREFIX) ? htmlUrl : RELEASES_URL;
    return {
      ok: true,
      currentVersion: APP_VERSION,
      latestVersion,
      hasUpdate: compareSemver(latestVersion, APP_VERSION) > 0,
      releaseUrl,
      publishedAt: String(data?.published_at || ''),
      summary: clip(String(data?.body || '').trim(), 1200),
      channel: INSTALL_CHANNEL,
      updateCommand: updateCommandForChannel(INSTALL_CHANNEL),
    };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      ok: false,
      currentVersion: APP_VERSION,
      channel: INSTALL_CHANNEL,
      releaseUrl: RELEASES_URL,
      error: isTimeout ? 'Request timed out (6s)' : (err?.message || 'Network request failed'),
    };
  }
});

api('/api/open-url', async (d) => {
  const raw = String(d.url || '').trim();
  if (!raw || !raw.startsWith(ALLOWED_URL_PREFIX)) {
    throw new Error('URL not allowed');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== 'https://github.com'
      || !parsed.pathname.startsWith('/Aludel/antigravity-pdf-reader')) {
    throw new Error('URL not allowed');
  }
  const res = await openPathDefault(parsed.href);
  return { ok: res.ok, error: res.ok ? undefined : res.stderr.trim() };
});

api('/api/client-log', (d) => {
  const level = ['error', 'warn', 'info'].includes(d.level) ? d.level : 'info';
  const line = `[pdf-reader][client ${level}] ${clip(String(d.message || '').replace(/\s+/g, ' '), 600)}`;
  const stack = clip(String(d.stack || ''), 1500);
  if (level === 'error') console.error(line, stack ? `\n${stack}` : '');
  else console.log(line);
  return { ok: true };
});

api('/api/pdf', async (d) => {
  const doc = await getDocCached(d.doc);
  if (!doc || !existsSync(doc.path)) return jsonError(404, 'PDF file not found');
  return new ResponseClass(await readFile(doc.path), { contentType: 'application/pdf', headers: NO_CACHE });
});

api('/api/pdf/info', async (d) => {
  const doc = await requireDoc(d.doc);
  if (!existsSync(doc.path)) throw new Error(`File not found: ${doc.path}`);
  return { ok: true, size: statSync(doc.path).size };
});

const MAX_RANGE = 8 * 1024 * 1024;
api('/api/pdf/range', async (d) => {
  const doc = await getDocCached(d.doc);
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

api('/api/capture', (d) => {
  const abs = resolveCapturePath(d.image);
  if (!abs || !existsSync(abs)) return jsonError(404, 'Capture file not found');
  return new ResponseClass(readFileSync(abs), { contentType: MIME['.png'], headers: NO_CACHE });
});

api('/api/poll', async (d) => {
  const docId = String(d.doc || '').trim();
  const out = {
    ok: true,
    openRequest: await readOpenRequestFast(),
    navRequest: readNavRequestFast(),
    uiVersion: uiVersion(),
  };

  const hasDoc = DOC_ID_RE.test(docId);
  const sigs = await worker.call('poll_sigs', { doc: hasDoc ? docId : '' });
  const libSig = String(sigs?.libSig || '0:0');
  if (libSig !== lastLibSig) {
    lastLibSig = libSig;
    docCache.clear();
  }
  if (hasDoc && d.libSig !== libSig) {
    const freshDoc = await getDocCached(docId, { refresh: true }).catch(() => null);
    if (freshDoc) {
      out.doc = publicDoc(freshDoc);
      out.libSig = libSig;
    }
  } else {
    out.libSig = libSig;
  }

  if (hasDoc) {
    const sig = String(sigs?.sig || '0:0');
    out.markdown_revision = sigs.markdown_revision;
    out.markdown_pending = sigs.markdown_pending;
    out.sig = sig;
    if (sig === '0:0') {
      if (d.sig && d.sig !== '0:0') out.items = [];
    } else if (d.sig !== sig) {
      const res = await worker.call('load_items', { doc: docId });
      out.items = res?.items || [];
      out.sig = res.sig;
      out.doc = res.doc;
    }
    // Only advertise a version for the active edition facing this browser.
    // Contents are fetched separately through the same edition-bound tray API.
    if (d.tray_fp && d.tray_fp === sigs?.trayFp) {
      out.trayFp = sigs.trayFp;
      out.traySig = sigs.traySig;
    }
    out.mdSig = String(sigs?.mdSig || '0:0');
    out.draftSig = String(sigs?.draftSig || '0:0');
    out.activeTasks = Array.isArray(sigs?.activeTasks) ? sigs.activeTasks : [];
  }
  return out;
});

// Only a confirmed toggle changes the browser grant. Ordinary state updates
// may renew that grant, never re-enable it. Separate tabs share this gateway.
const ANNOTATION_LEASE_MS = 30000;
const newRevision = () => randomBytes(16).toString('hex');
let stateWrites = Promise.resolve();
api('/api/annotation-mode', d => {
  const state = readJson(STATE_FILE, {}) || {};
  if (typeof d.enabled === 'boolean') {
    if (d.enabled && state.question_flows === 2) {
      throw new Error('Live automatic annotation is retired. Ask from a selection in the reader.');
    }
    if (d.enabled && d.expected !== (state.annotation_mode || '')) {
      throw new Error('Annotation mode changed. Review the setting again.');
    }
    Object.assign(state, {
      annotation_mode: newRevision(), annotation_enabled: d.enabled,
      annotation_fp: '', annotation_session: '', annotation_revision: '', annotation_until: 0, annotation_sent: 0,
    });
    writeJsonAtomic(STATE_FILE, state);
  }
  return { ok: true, revision: state.annotation_mode || '',
    enabled: state.question_flows !== 2 && state.annotation_enabled === true };
});

function annotationAnchor(state) {
  const pin = state.active_context || state.selection || {};
  return JSON.stringify([pin.kind, pin.doc_id, pin.page || state.page, pin.quote || pin.text, pin.bbox]);
}

api('/api/state', d => {
  // Serialize requests across tabs. A toggle bypasses this queue for immediate revocation.
  const update = stateWrites.then(() => writeReaderState(d));
  stateWrites = update.catch(() => {});
  return update;
});

async function writeReaderState(d) {
  const doc = d.doc ? await getDocCached(d.doc) : null;
  // Check the persisted grant *after* the asynchronous lookup, then write synchronously.
  const prev = readJson(STATE_FILE, {}) || {};
  const explicitQuestions = d.question_flows === 2 || prev.question_flows === 2;
  const upgrading = explicitQuestions && prev.question_flows !== 2;
  const now = Date.now();
  const sent = Number.isSafeInteger(d.annotation_sent) ? Math.min(now, d.annotation_sent) : 0;
  if (!upgrading) {
    if ((d.annotation_mode !== undefined && d.annotation_mode !== (prev.annotation_mode || ''))
        || (d.auto_annotate && (explicitQuestions || !prev.annotation_enabled || !prev.annotation_mode || !d.annotation_mode))) {
      return { ok: true, revoked: true };
    }
    // Delivery order is not creation order. Do not restore an older chat or anchor.
    if ((d.annotation_mode && sent < (prev.annotation_sent || 0))
        || (d.renew_revision !== undefined && d.renew_revision !== prev.annotation_revision)) {
      return { ok: true, superseded: true };
    }
  }
  const pdfOffset = d.pdf_offset !== undefined
    ? (parseInt(d.pdf_offset, 10) || 0)
    : (Number(doc?.pdf_offset) || 0);
  const page = parseInt(d.page, 10) || 0;
  const bookPage = d.book_page !== undefined && d.book_page !== null && String(d.book_page).trim()
    ? String(d.book_page).trim()
    : computeBookPage(page, pdfOffset, doc?.page_labels);

  const sel = d.selection && typeof d.selection === 'object' && String(d.selection.text || '').trim()
    ? {
      page: parseInt(d.selection.page, 10) || page,
      book_page: String(d.selection.book_page || computeBookPage(d.selection.page || page, pdfOffset, doc?.page_labels)),
      text: clip(d.selection.text, 4000),
      at: String(d.selection.at || localISO()),
    }
    : null;

  let activeContext = null;
  if (d.active_context === null) {
    safeUnlink(CONTEXT_CAPTURE_FILE);
    activeContext = null;
  } else if (d.active_context && typeof d.active_context === 'object') {
    const ac = d.active_context;
    const acPage = parseInt(ac.page, 10) || page;
    const kind = ac.kind === 'area' ? 'area' : 'selection';
    const bbox = Array.isArray(ac.bbox) && ac.bbox.length === 4
      ? ac.bbox.map((v) => Math.round(Number(v) * 10000) / 10000)
      : null;

    let capturePath = '';
    if (ac.image_data_url) {
      const pngBuf = decodePngDataUrl(ac.image_data_url);
      if (pngBuf) {
        writeBufferAtomic(CONTEXT_CAPTURE_FILE, pngBuf);
        capturePath = CONTEXT_CAPTURE_FILE;
      }
    } else if (ac.image) {
      const resolved = resolveCapturePath(ac.image);
      if (resolved && existsSync(resolved)) {
        capturePath = resolved;
        if (resolved !== CONTEXT_CAPTURE_FILE) safeUnlink(CONTEXT_CAPTURE_FILE);
      }
    } else if (kind === 'area' && existsSync(CONTEXT_CAPTURE_FILE)) {
      capturePath = CONTEXT_CAPTURE_FILE;
    } else {
      safeUnlink(CONTEXT_CAPTURE_FILE);
    }

    activeContext = {
      kind,
      doc_id: String(ac.doc_id || doc?.id || ''),
      page: acPage,
      book_page: String(ac.book_page || computeBookPage(acPage, pdfOffset, doc?.page_labels)),
      quote: clip(ac.quote || '', 4000),
      ...(bbox ? { bbox } : {}),
      ...(capturePath ? { capture_path: capturePath } : {}),
      updated_at: String(ac.updated_at || localISO()),
    };
  } else if (d.active_context === undefined) {
    if (prev.active_context && prev.doc_id && doc?.id && prev.doc_id === doc.id) {
      activeContext = prev.active_context;
    } else {
      if (prev.active_context) safeUnlink(CONTEXT_CAPTURE_FILE);
      activeContext = null;
    }
  }

  const trayFp = doc?.fp || '';
  const trayPrompt = !trayFp ? '' : d.tray_prompt !== undefined && d.tray_prompt_fp === trayFp
    ? clip(String(d.tray_prompt || ''), 4000)
    : (prev.doc_id === doc.id && prev.tray_prompt_fp === trayFp ? String(prev.tray_prompt || '') : '');

  const state = {
    updated_at: localISO(),
    mode: IS_STANDALONE ? 'standalone' : 'sidecar',
    conversation_id: String(d.cid || ''),
    doc_id: doc?.id || '',
    name: doc?.name || '',
    path: doc?.path || '',
    pages: doc?.pages || 0,
    page,
    book_page: bookPage,
    pdf_offset: pdfOffset,
    visible_pages: Array.isArray(d.visible) ? d.visible.map((n) => parseInt(n, 10)).filter((n) => n > 0).slice(0, 12) : [],
    selection: sel,
    active_context: activeContext,
    annotation_mode: upgrading ? newRevision() : prev.annotation_mode || '',
    annotation_enabled: !explicitQuestions && prev.annotation_enabled === true,
    annotation_sent: explicitQuestions ? 0 : Math.max(prev.annotation_sent || 0, sent),
    annotation_fp: '', annotation_session: '', annotation_revision: '', annotation_until: 0,
    tray_prompt: trayPrompt,
    tray_prompt_fp: trayFp,
    // Legacy heartbeats cannot re-enable an old grant or reveal tray drafts.
    question_flows: explicitQuestions ? 2 : 1,
  };
  // A queued renewal never extends consent beyond 30 seconds from its creation.
  if (!explicitQuestions && d.auto_annotate === true && doc?.fp && doc.fp === d.annotation_fp
      && sent + ANNOTATION_LEASE_MS > now && (IS_STANDALONE || state.conversation_id)) {
    const sameSession = prev.annotation_until > now && prev.doc_id === doc.id
      && prev.annotation_fp === doc.fp && prev.conversation_id === state.conversation_id;
    state.annotation_fp = doc.fp;
    state.annotation_until = sent + ANNOTATION_LEASE_MS;
    state.annotation_session = (sameSession && prev.annotation_session) || newRevision();
    state.annotation_revision = (sameSession && annotationAnchor(prev) === annotationAnchor(state)
      && prev.annotation_revision) || newRevision();
  }
  writeJsonAtomic(STATE_FILE, state);
  return { ok: true, active_context: activeContext, annotation_session: state.annotation_session,
    annotation_revision: state.annotation_revision, annotation_until: state.annotation_until };
}

// --- Python storage worker RPC endpoints ---

api('/api/library', async () => {
  const res = await worker.call('list_docs', {});
  const rawDocs = Array.isArray(res?.docs) ? res.docs : [];
  for (const d of rawDocs) cacheDoc(d);
  return {
    ok: true,
    docs: rawDocs.slice(0, 200).map(publicDoc),
    notesRoot: res?.notesRoot || NOTES_ROOT,
    typora: Boolean(TYPORA_APP),
    standalone: IS_STANDALONE,
    version: APP_VERSION,
    channel: INSTALL_CHANNEL,
  };
});

api('/api/open', async (d) => {
  let doc;
  if (d.path) {
    const res = await worker.call('register_doc', { path: String(d.path) });
    doc = cacheDoc(res?.doc);
  } else {
    const existing = await requireDoc(d.doc);
    if (!existsSync(existing.path)) throw new Error(`File not found: ${existing.path}`);
    const res = await worker.call('register_doc', { path: existing.path });
    doc = cacheDoc(res?.doc);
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
  const picked = res.stdout.trim();
  const reg = await worker.call('register_doc', { path: picked });
  return { ok: true, doc: publicDoc(cacheDoc(reg?.doc)) };
});

const uploads = new PdfUploads(RUN_DIR, async params => {
  const res = await worker.call('save_upload', params, 120000);
  const doc = cacheDoc(res?.doc);
  return { ok: true, doc: publicDoc(doc), savedAs: res?.savedAs || doc?.path || '', name: res?.name || doc?.name || '' };
});
process.on('exit', () => uploads.discard());
api('/api/upload', d => uploads.receive(d));

api('/api/doc', async (d) => {
  const docId = String(d.doc || '').trim();
  const res = await worker.call('load_doc_bundle', { doc: docId });
  const doc = cacheDoc(res?.doc);
  if (!doc) throw new Error('Document not found in library; please reopen the PDF');
  return {
    ok: true,
    doc: publicDoc(doc),
    items: Array.isArray(res?.items) ? res.items : [],
    sig: String(res?.sig || '0:0'),
    mdPath: res?.mdPath && existsSync(res.mdPath) ? res.mdPath : '',
  };
});

api('/api/doc/meta', async (d) => {
  const patch = {};
  if (d.pages != null) patch.pages = parseInt(d.pages, 10) || 0;
  if (d.last_page != null) {
    if (typeof d.fp !== 'string' || !d.fp) return jsonError(400, 'Reading position requires a PDF edition.');
    patch.last_page = parseInt(d.last_page, 10) || 1;
  }
  if (d.meta_title != null) patch.meta_title = String(d.meta_title);
  if (d.pdf_offset != null) patch.pdf_offset = parseInt(d.pdf_offset, 10) || 0;
  if (d.page_labels !== undefined) patch.page_labels = d.page_labels;
  const res = await worker.call('update_doc', {
    doc: String(d.doc || ''),
    ...(d.fp ? { fp: String(d.fp) } : {}),
    ...(patch.last_page !== undefined && d.last_page_intent !== undefined && { last_page_intent: d.last_page_intent }),
    patch,
  });
  const doc = cacheDoc(res?.doc);
  return { ok: Boolean(doc), doc: publicDoc(doc) };
});

api('/api/book-index', async (d) => {
  const doc = await requireDoc(d.doc);
  if (d.op !== 'ocr') return worker.call('book_index', { ...d, doc: doc.id }, 60000);
  // Keep Vision OCR strictly serial off the main storage worker, reusing one warm worker
  // across consecutive page OCR calls and releasing it after 30s idle.
  if (visionBusy) throw new Error('Local OCR is busy. Retry when it finishes.');
  visionBusy = true;
  clearTimeout(visionIdleTimer);
  visionIdleTimer = null;
  if (!visionWorker) visionWorker = new StoreWorker();
  try {
    return await visionWorker.call('book_index', { ...d, doc: doc.id }, null);
  } finally {
    visionBusy = false;
    visionIdleTimer = setTimeout(() => {
      if (!visionBusy && visionWorker) {
        visionWorker.shutdown();
        visionWorker = null;
      }
    }, 30000);
    visionIdleTimer.unref?.();
  }
});

knowledgeLinkRoutes({ api, worker, requireDoc });
api('/api/knowledge', async (d) => {
  const doc = await requireDoc(d.doc);
  const { link_grant, ...fields } = d;
  // A manual edit must never arm or trigger an AI handoff, including from older clients.
  return worker.call('knowledge', { ...fields, doc: doc.id });
});

api('/api/doc/ocr', async (d) => {
  const doc = await requireDoc(d.doc);
  const page = parseInt(d.page, 10) || 1;
  const res = await worker.call('read_ocr_cache', { doc: doc.id, page, fp: d.fp });
  return {
    ok: true,
    cached: Boolean(res?.cached),
    blocks: Array.isArray(res?.blocks) ? res.blocks : [],
    text: String(res?.text || ''),
  };
});

api('/api/doc/native-annots', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('read_native_annots', { doc: doc.id, fp: d.fp }, 60000);
  return {
    ok: true,
    document_changed: Boolean(res?.document_changed),
    items: Array.isArray(res?.items) ? res.items : [],
  };
});

api('/api/forget', async (d) => {
  const docId = String(d.doc || '');
  const res = await worker.call('forget_doc', { doc: docId });
  docCache.delete(docId);
  return { ok: Boolean(res?.ok) };
});

function requireAnnotationRevision(d, needsItemVersion) {
  if (typeof d.fp !== 'string' || !d.fp.trim()
      || (needsItemVersion && (typeof d.expected_version !== 'string' || !d.expected_version.trim()))) {
    throw new Error('Reader updated. Copy any unsaved notes, then reload the reader before editing annotations.');
  }
}

api('/api/annot/anchor', async (d) => {
  requireAnnotationRevision(d, true);
  const res = await worker.call('save_anchor', {
    doc: String(d.doc || ''),
    fp: d.fp,
    id: String(d.id || ''),
    expected_version: d.expected_version,
    rects: Array.isArray(d.rects) ? d.rects : [],
  });
  return { ok: Boolean(res?.ok), edit_version: res?.edit_version, rects: res?.rects };
});

api('/api/annot/upsert', async (d) => {
  requireAnnotationRevision(d, Boolean(d.item?.id));
  const doc = await requireDoc(d.doc);
  const item = { ...(d.item || {}) };
  let imageBase64 = d.image_base64 || item.image_data_url || d.image || '';
  delete item.image_data_url;
  if (imageBase64) {
    const pngBuf = decodePngDataUrl(imageBase64, MAX_STORED_PNG_BYTES);
    imageBase64 = pngBuf ? pngBuf.toString('base64') : '';
  }
  const params = { doc: doc.id, item, fp: d.fp, expected_version: d.expected_version, restore: d.restore === true };
  if (imageBase64) params.image_base64 = imageBase64;
  const res = await worker.call('upsert_item', params);
  return { ok: true, item: res?.item, markdown_revision: res?.markdown_revision, markdown_pending: Boolean(res?.markdown_pending), sig: String(res?.sig || '0:0') };
});

api('/api/annot/delete', async (d) => {
  requireAnnotationRevision(d, true);
  const doc = await requireDoc(d.doc);
  const res = await worker.call('delete_item', { doc: doc.id, id: String(d.id || ''), fp: d.fp, expected_version: d.expected_version });
  return { ok: true, item: res?.item, markdown_revision: res?.markdown_revision, markdown_pending: Boolean(res?.markdown_pending), sig: String(res?.sig || '0:0') };
});

api('/api/export', async (d) => {
  const doc = await requireDoc(d.doc);
  const format = d.format === 'annotated_pdf' ? 'annotated_pdf' : 'markdown';
  const openMode = d.open || (format === 'annotated_pdf' ? 'finder' : 'none');

  if (format === 'annotated_pdf') {
    if (exportWorker) throw new Error('Another PDF export is running.');
    // A stalled save must never block the storage queue or a subsequent export.
    const isolated = exportWorker = new StoreWorker();
    let res;
    try {
      res = await isolated.call('export_annotated_pdf', {
        doc: doc.id, fp: d.fp, options: d.options, deadline_ms: Date.now() + 90000,
        ...(d.output_path ? { output_path: String(d.output_path) } : {}),
      }, 90000);
    } finally {
      isolated.shutdown();
      exportWorker = null;
    }
    const outPath = String(res?.path || '');
    if (!outPath) return { ok: false, error: 'Failed to export annotated PDF' };
    if (openMode === 'finder') await openPathDefault(outPath, { reveal: true });
    else if (openMode === 'typora' || openMode === 'external') await openPathDefault(outPath);
    return { ...res, ok: true, path: outPath, format: 'annotated_pdf' };
  }

  const res = await worker.call('write_markdown', { doc: doc.id, fp: d.fp || doc.fp });
  const md = String(res?.original && res.markdown_pending ? res.original : res?.path || '');
  if (res?.markdown_pending && (!res.original || !existsSync(res.original))) {
    return { ok: true, format, markdown_pending: true, markdown_revision: res.markdown_revision,
      review_required: true, path: res.original };
  }
  if (!md) return { ok: false, error: 'No notes yet for this PDF — highlight a passage or crop an area first' };
  if (openMode === 'typora') {
    const openRes = await openPathDefault(md, { app: TYPORA_APP });
    if (!openRes.ok) throw new Error(openRes.stderr.trim() || 'Failed to open notes');
  } else if (openMode === 'finder') {
    await openPathDefault(md, { reveal: true });
  }
  return { ok: true, path: md, typora: Boolean(TYPORA_APP), format: 'markdown',
    markdown_pending: Boolean(res?.markdown_pending), markdown_revision: res?.markdown_revision };
});

api('/api/reveal', async (d) => {
  if (d.what === 'notes-root') {
    mkdirSync(NOTES_ROOT, { recursive: true });
    await openPathDefault(NOTES_ROOT);
    return { ok: true };
  }
  const doc = await requireDoc(d.doc);
  if (d.what === 'project') {
    const ensured = await worker.call('ensure_book_project', { doc: doc.id });
    if (!ensured?.project_dir) throw new Error('Failed to initialize book project directory');
    const res = await openPathDefault(ensured.project_dir);
    return { ok: res.ok, path: ensured.project_dir, error: res.ok ? undefined : res.stderr.trim() };
  }
  if (!existsSync(doc.path)) throw new Error('PDF file not found on disk');
  const res = d.what === 'external'
    ? await openPathDefault(doc.path)
    : await openPathDefault(doc.path, { reveal: true });
  return { ok: res.ok, error: res.ok ? undefined : res.stderr.trim() };
});

// --- M1 Capture Tray APIs ---

function trayEdition(d) {
  if (typeof d.fp !== 'string' || !/^[0-9a-f]{64}$/.test(d.fp)) {
    throw new Error('PDF edition is required. Reopen the book before using the tray.');
  }
  return d.fp;
}

function trayVersion(d) {
  if (typeof d.expected_sig !== 'string' || !/^db:[0-9]+$/.test(d.expected_sig)) {
    throw new Error('A tray version is required. Review the current selection.');
  }
  return d.expected_sig;
}

api('/api/tray/list', async (d) => {
  const fp = trayEdition(d);
  const doc = await requireDoc(d.doc);
  const res = await worker.call('tray_list', {
    doc: doc.id, fp,
    selected_only: Boolean(d.selected_only),
  });
  const st = readJson(STATE_FILE, {}) || {};
  const trayPrompt = st.doc_id === doc.id && st.tray_prompt_fp === fp ? String(st.tray_prompt || '') : '';
  return {
    ok: true,
    items: Array.isArray(res?.items) ? res.items : [],
    sig: String(res?.sig || '0:0'),
    tray_prompt: trayPrompt,
  };
});

api('/api/tray/add', async (d) => {
  const fp = trayEdition(d);
  const doc = await requireDoc(d.doc);
  let imageBase64 = d.image_base64 || d.image_data_url || '';
  if (imageBase64) {
    const pngBuf = decodePngDataUrl(imageBase64, MAX_STORED_PNG_BYTES);
    if (!pngBuf) throw new Error('Invalid PNG capture');
    imageBase64 = pngBuf.toString('base64');
  }
  const kind = String(d.kind || 'area').trim().toLowerCase();
  if (kind === 'area' && !imageBase64) throw new Error('Area capture requires a PNG');
  const res = await worker.call('tray_add', {
    doc: doc.id, fp,
    page: parseInt(d.page, 10) || 1,
    kind,
    quote: String(d.quote || ''),
    ...(d.bbox !== undefined ? { bbox: d.bbox } : {}),
    ...(imageBase64 ? { image_base64: imageBase64 } : {}),
  });
  return {
    ok: true,
    item: res?.item || null,
    items: Array.isArray(res?.items) ? res.items : [],
    sig: String(res?.sig || '0:0'),
  };
});

api('/api/tray/update', async (d) => {
  const doc = await requireDoc(d.doc);
  const params = { doc: doc.id, fp: trayEdition(d), id: String(d.id || ''), expected_sig: trayVersion(d) };
  if (d.selected !== undefined) params.selected = Boolean(d.selected);
  if (d.sort_order !== undefined && d.sort_order !== null) params.sort_order = parseInt(d.sort_order, 10);
  const res = await worker.call('tray_update', params);
  return { ok: true, item: res?.item || null, items: res.items, sig: res.sig };
});

api('/api/tray/remove', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('tray_remove', {
    doc: doc.id, fp: trayEdition(d), id: String(d.id || ''), expected_sig: trayVersion(d),
  });
  return { ok: Boolean(res?.ok), removed: Boolean(res.removed), items: res.items, sig: res.sig };
});

api('/api/tray/clear', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('tray_clear', {
    doc: doc.id, fp: trayEdition(d),
    only_selected: Boolean(d.only_selected),
    expected_sig: trayVersion(d),
  });
  return { ok: true, removed: Number(res?.removed || 0), items: res.items, sig: res.sig };
});

api('/api/tray/handoff', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('tray_handoff', {
    doc: doc.id, fp: trayEdition(d), expected_sig: trayVersion(d), request_token: d.request_token,
    prompt: String(d.prompt || ''),
    tray_ids: d.tray_ids,
    ...(d.ttl_seconds ? { ttl_seconds: parseInt(d.ttl_seconds, 10) } : {}),
  });
  return {
    ok: true,
    handoff_id: String(res?.handoff_id || ''),
    task: res?.task || null,
    expires_at: String(res?.expires_at || ''),
  };
});

// Local answer return slot only. No question text, page data, or model traffic.
api('/api/reader-chat', d => worker.call('reader_chat', d));

// AI is performed by the connected agent, not this gateway. The host name
// below is a display hint only; it is not proof that a chat can receive a task.
function detectHostAgent() {
  const override = String(process.env.PDF_READER_HOST_AGENT || '').trim().toLowerCase();
  if (override) return override;
  if (!IS_STANDALONE) return 'antigravity';
  const host = String(process.env.PDF_READER_HOST || '').trim().toLowerCase();
  if (['claude', 'claude-desktop', 'claude-code'].includes(host)) return 'claude';
  if (['deepseek', 'deepseek-harness', 'dsh'].includes(host)) return 'deepseek';
  if (['openai', 'chatgpt', 'codex'].includes(host)) return 'openai';
  if (host === 'gemini') return 'gemini';
  if (process.env.CLAUDECODE || process.env.CLAUDE_CODE || process.env.CLAUDE_DESKTOP || process.env.ANTHROPIC_CLAUDE_DESKTOP) return 'claude';
  if (process.env.DSH_SESSION || process.env.DEEPSEEK_HARNESS || process.env.CORDIS_SESSION) return 'deepseek';
  if (process.env.CODEX_CI || process.env.OPENAI_CODEX || process.env.CHATGPT_MCP) return 'openai';
  if (process.env.GEMINI_CLI) return 'gemini';
  return null;
}

api('/api/ai/config', () => ({
  ok: true,
  directAvailable: false, // Older clients must not offer direct inference.
  hostAgent: detectHostAgent(),
  maxImages: 8,
}));

api('/api/graph/run', async d => {
  if (d.op === 'start' && d.mode !== 'host') throw new Error('Start the graph through the host agent.');
  const doc = await requireDoc(d.doc);
  return worker.call('graph_run', { ...d, doc: doc.id });
});

api('/api/ai/annotate', async (d) => {
  // Reject stale direct clients before touching the document, imports or
  // task queue. Never reinterpret a request for a provider as agent consent.
  if ((d.execution_mode !== undefined && d.execution_mode !== 'mcp')
      || (d.mode !== undefined && d.mode !== 'mcp')
      || ['recipient', 'provider', 'model', 'endpoint_id', 'reader_view_id', 'single_destination']
        .some(key => Object.hasOwn(d, key))) {
    throw new Error('Annotations require the host agent. Reload the reader and review the selection.');
  }
  const single = Object.hasOwn(d, 'single_selection');
  const doc = single ? await getDocCached(d.doc, { refresh: true }) : await requireDoc(d.doc);
  if (single && (!doc?.fp || d.fp !== doc.fp)) throw new Error('PDF changed. Reopen before submitting.');
  let selectionFields;
  if (single) {
    if (Object.keys(d).some(k => k === 'tray_ids' || k.startsWith('anchor_')
      || ['auto_annotate', 'annotation_binding', 'annotation_session'].includes(k))) {
      throw new Error('Single selection cannot be combined with tray, anchor or automatic annotation fields.');
    }
    const selection = d.single_selection;
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
      throw new Error('Single selection must be an object.');
    }
    if (!['area', 'selection'].includes(selection.kind)) throw new Error('Invalid single selection kind.');
    const fields = ['kind', 'page', 'bbox', selection.kind === 'area' ? 'image_data_url' : 'quote'];
    if (Object.keys(selection).some(k => !fields.includes(k))) {
      throw new Error('Unexpected single selection field; no image paths are accepted.');
    }
    if (typeof d.prompt !== 'string' || !d.prompt.trim() || d.prompt.length > 8000) {
      throw new Error('Provide a nonempty question of at most 8000 characters.');
    }
    if (selection.kind === 'area') {
      if (typeof selection.image_data_url !== 'string' || !selection.image_data_url.startsWith(PNG_DATA_URL_PREFIX)) {
        throw new Error('An area selection requires a PNG data URL.');
      }
      if (selection.image_data_url.length > MAX_SINGLE_CAPTURE_URL_LENGTH) {
        throw new Error('Capture image exceeds 12 MiB.');
      }
    }
    selectionFields = { single_selection: selection };
  }
  let annotationBinding;
  if (d.auto_annotate) {
    const state = readJson(STATE_FILE, {}) || {};
    if (state.question_flows === 2 || state.doc_id !== doc.id || state.annotation_fp !== doc.fp
        || !state.annotation_session || state.annotation_session !== d.annotation_session
        || state.conversation_id !== d.cid || !(state.annotation_until > Date.now())) {
      throw new Error('Automatic annotation context changed. Confirm the selection again.');
    }
    // A frozen tray is independent of later page/selection changes in this same session.
    annotationBinding = { session: state.annotation_session, conversation: state.conversation_id };
  }
  const res = await worker.call('ai_task_create', {
    doc: doc.id, fp: d.fp || '',
    execution_mode: 'mcp',
    idempotency_key: d.idempotency_key,
    retry_of: d.retry_of,
    target_mode: 'pdf_annotation',
    prompt: single ? d.prompt : String(d.prompt || ''),
    ...(selectionFields || {
      annotation_binding: annotationBinding,
      ...(Array.isArray(d.tray_ids) ? { tray_ids: d.tray_ids } : {}),
      anchor_page: parseInt(d.anchor_page, 10) || 0,
      ...(d.anchor_bbox !== undefined ? { anchor_bbox: d.anchor_bbox } : {}),
      anchor_quote: String(d.anchor_quote || ''),
    }),
  });
  const task = res?.task || null;
  return {
    ok: true,
    task,
    execution_mode: 'mcp',
    mode: 'mcp_queued',
    task_id: task?.id,
    status: task?.status,
  };
});

// Keep revocation, cancellation and owner recovery for tasks persisted by
// previous versions. No route claims, resumes or dispatches direct requests.
api('/api/ai/revoke-view', d => {
  if (typeof d.doc !== 'string' || !DOC_ID_RE.test(d.doc) || typeof d.fp !== 'string'
      || !/^[a-f0-9]{64}$/.test(d.fp) || typeof d.reader_view_id !== 'string' || !READER_VIEW_RE.test(d.reader_view_id)) {
    throw new Error('Invalid reader view.');
  }
  const key = readerViewKey(d.doc, d.fp, d.reader_view_id);
  const pending = revokingReaderViews.get(key);
  if (pending) return pending;
  const revocation = worker.call('ai_revoke_view', { doc: d.doc, fp: d.fp, reader_view_id: d.reader_view_id })
    .finally(() => revokingReaderViews.delete(key));
  revokingReaderViews.set(key, revocation);
  return revocation;
});

function isGatewayOwnerAlive(ownerId) {
  const m = /^gw_(\d+)_/.exec(String(ownerId || ''));
  if (!m) return false;
  const pid = Number(m[1]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function recoverDeadGatewayTask(task) {
  if (!task || task.execution_mode !== 'direct'
      || !['thinking', 'streaming', 'anchoring'].includes(task.status)
      || !task.owner_id || task.owner_id === GATEWAY_OWNER_ID
      || isGatewayOwnerAlive(task.owner_id)) {
    return task;
  }
  try {
    const failed = await worker.call('ai_task_fail', {
      id: task.id,
      owner_id: task.owner_id,
      error_msg: 'Reader gateway restarted. Retry the annotation.',
    });
    return failed?.task || task;
  } catch {
    return task;
  }
}

let nextLeaseCheck = 0;
api('/api/ai/task-status', async (d) => {
  // Only SQLite can decide expiry. A gateway PID may be absent or reused.
  if (Date.now() >= nextLeaseCheck) {
    nextLeaseCheck = Date.now() + 5000;
    await worker.call('ai_task_expire_stale', {});
  }
  const doc = await requireDoc(d.doc);
  const id = d.id || d.task_id;
  if (id) {
    const res = await worker.call('ai_task_get', { id: String(id) });
    let task = res?.task && res.task.doc_id === doc.id ? res.task : null;
    if (!task) return { ok: true, task: null };
    task = await recoverDeadGatewayTask(task);
    return {
      ok: true, task, task_id: task.id, status: task.status, partial_text: '',
      note_id: task.result_note_id, error: task.error_msg,
    };
  }
  const res = await worker.call('ai_task_list', {
    doc: doc.id,
    active_only: d.active_only !== false,
    target_mode: String(d.target_mode || 'pdf_annotation'),
  });
  const rawTasks = Array.isArray(res?.tasks) ? res.tasks : [];
  const tasks = [];
  for (const t of rawTasks) {
    const cur = await recoverDeadGatewayTask(t);
    if (d.active_only === false || !['done', 'error', 'cancelled'].includes(cur.status)) {
      tasks.push(cur);
    }
  }
  return { ok: true, tasks };
});

api('/api/ai/task-cancel', async (d) => {
  const doc = await requireDoc(d.doc);
  const id = String(d.id || '').trim();
  if (!id) throw new Error('Missing task id');
  const existing = (await worker.call('ai_task_get', { id }))?.task || null;
  if (!existing || existing.doc_id !== doc.id) {
    throw new Error('AI task not found for this document');
  }
  let cancelOwnerId = GATEWAY_OWNER_ID;
  if (existing.execution_mode === 'direct' && existing.owner_id && existing.owner_id !== GATEWAY_OWNER_ID) {
    if (isGatewayOwnerAlive(existing.owner_id)) {
      throw new Error('AI task is owned by another active gateway instance');
    }
    cancelOwnerId = existing.owner_id;
  }
  const res = await worker.call('ai_task_cancel', {
    id,
    doc: doc.id,
    ...(existing.execution_mode === 'direct' ? { owner_id: cancelOwnerId } : {}),
  });
  return { ok: true, task: res?.task || null, already_terminal: Boolean(res?.already_terminal) };
});

// --- M1 Markdown My Notes Sync APIs ---

api('/api/notes/my/read', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('notes_my_read', { doc: doc.id });
  return { ok: true, ...(res || {}) };
});

api('/api/notes/my/write', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('notes_my_write', {
    doc: doc.id,
    my_notes: String(d.my_notes ?? ''),
    base_my_notes_version: String(d.base_my_notes_version || ''),
    expected_draft_version: parseInt(d.expected_draft_version, 10) || 0,
  });
  return res || { ok: false, error: 'Empty notes_my_write response' };
});

api('/api/notes/my/confirm', async (d) => {
  const doc = await requireDoc(d.doc);
  const res = await worker.call('notes_my_confirm', {
    doc: doc.id,
    expected_draft_version: parseInt(d.expected_draft_version, 10) || 0,
    expected_merged_md_hash: String(d.expected_merged_md_hash || ''),
    merged_text: d.merged_text,
  });
  return res || { ok: false, error: 'Empty notes_my_confirm response' };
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
        const body = Buffer.from(JSON.stringify({
          ok: true, mode: 'standalone', pid: process.pid, gateway_protocol: READER_PROTOCOL, library_scope: LIBRARY_SCOPE,
        }), 'utf-8');
        res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Length': body.length });
        res.end(body);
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
        const limit = u.pathname === '/api/reader-chat' || u.pathname === '/api/knowledge/links' || u.pathname === '/api/knowledge/mastery'
          ? 32 * 1024 : Math.min(requestBodyLimit(u.pathname),
          u.pathname === '/api/ai/annotate' ? 17 * 1024 * 1024 : Infinity);
        const chunks = [];
        let total = 0;
        for await (const ch of req) {
          total += ch.length;
          if (total > limit) {
            res.writeHead(413, { 'Content-Type': MIME['.json'] });
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            return;
          }
          chunks.push(ch);
        }
        const raw = Buffer.concat(chunks).toString('utf-8');
        let payload;
        try {
          payload = raw ? JSON.parse(raw) : {};
        } catch {
          res.writeHead(400, { 'Content-Type': MIME['.json'] });
          res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
          return;
        }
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
      writeJsonAtomic(STANDALONE_FILE, {
        pid: process.pid,
        port: actualPort,
        gateway_protocol: READER_PROTOCOL,
        library_scope: LIBRARY_SCOPE,
        url,
        started_at: localISO(),
      });
      console.log(`[pdf-reader] standalone reader listening on ${url}`);
      if (process.argv.includes('--self-test')) {
        setTimeout(() => {
          safeUnlink(STANDALONE_FILE);
          worker.shutdown();
          process.exit(0);
        }, 150);
      }
    });
  };

  const cleanup = () => {
    try {
      const cur = readJson(STANDALONE_FILE, null);
      if (cur && cur.pid === process.pid) unlinkSync(STANDALONE_FILE);
    } catch {}
    worker.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  tryListen(basePort, 20);
}

if (!IS_STANDALONE) {
  const cleanup = () => {
    worker.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

app.run();
