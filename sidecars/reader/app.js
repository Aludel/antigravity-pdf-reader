/**
 * PDF Reader front-end: pdf.js viewer + highlighter + notes drawer + "ask the agent" composer.
 * Talks only to its own sidecar backend (main.mjs) and to the host through window.sidecar.
 *
 * Loaded by loader.js from a blob: URL (no network imports here — see loader.js for why);
 * loader.js has already put pdf.js on globalThis.
 */
const { pdfjsLib, pdfjsViewer } = globalThis;

// The pane may be served from http://127.0.0.1:<port>/ or the host's plugin:// scheme; resolve against the page.
const asset = (path) => new URL(path, location.href).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = globalThis.__pdfReaderWorkerUrl;
try {
  // A blob: module worker needs no authenticated network fetch; pdf.js falls back to its own
  // (main-thread) worker from workerSrc if this throws.
  pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(globalThis.__pdfReaderWorkerUrl, { type: 'module' });
} catch (err) {
  globalThis.__pdfReaderReport?.('warn', `module worker unavailable: ${err.message}`);
}
const DOC_OPTIONS = {
  cMapUrl: asset('/vendor/pdfjs/cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: asset('/vendor/pdfjs/standard_fonts/'),
  wasmUrl: asset('/vendor/pdfjs/wasm/'),
  iccUrl: asset('/vendor/pdfjs/iccs/'),
  isEvalSupported: false,
  enableXfa: false,
  verbosity: pdfjsLib.VerbosityLevel.ERRORS,
};

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const COLORS = ['yellow', 'red', 'green', 'blue'];
const COLOR_LABELS = { yellow: 'Key Point', red: 'Hard', green: 'Concept', blue: 'Question' };
const SWATCH = { yellow: '#facc15', red: '#fb7185', green: '#34d399', blue: '#60a5fa' };
const PEN_SELECT = {
  yellow: 'rgba(255, 221, 40, 0.5)',
  red: 'rgba(255, 106, 140, 0.4)',
  green: 'rgba(84, 214, 128, 0.42)',
  blue: 'rgba(96, 160, 255, 0.4)',
};
const QUICK = {
  explain: 'Please explain this passage clearly: what it says, why it matters, and walk through any key terms or equations.',
  translate: 'Translate this passage into English (or into Simplified Chinese if the original is already in English), keeping technical terms in parentheses.',
};

const S = {
  cid: window.sidecar?.conversationId || params.get('conversationId') || '',
  doc: null,
  pdf: null,
  items: [],
  sig: '',
  page: 1,
  pages: 0,
  defaultZoom: 'page-width',
  zoomMode: 'page-width',
  customScale: 1,
  docZoom: {},
  pen: false,
  color: 'yellow',
  quote: null,
  capture: null,
  cropping: false,
  drawerTab: 'notes',
  filter: 'all',
  activeId: null,
  popId: null,
  openSeq: 0,
  loadToken: 0,
  initialPage: 1,
  outline: null,
  library: [],
  typora: false,
  pendingQa: 0,
  unanchorable: new Set(),
  night: false,
  barPinned: false,
};

// ---------------------------------------------------------------------------
// utils
// ---------------------------------------------------------------------------

function el(tag, cls = '', text = null) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== null && text !== undefined) node.textContent = text;
  return node;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function clone(o) {
  return o ? JSON.parse(JSON.stringify(o)) : o;
}

function hm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
}

function relTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem('pdf-reader-prefs') || '{}');
    if (COLORS.includes(p.color)) S.color = p.color;
    if (p.defaultZoom === 'page-width' || p.defaultZoom === 'page-fit') S.defaultZoom = p.defaultZoom;
    else if (p.zoomMode === 'page-width' || p.zoomMode === 'page-fit') S.defaultZoom = p.zoomMode;
    S.zoomMode = S.defaultZoom;
    if (p.docZoom && typeof p.docZoom === 'object') {
      for (const [k, v] of Object.entries(p.docZoom)) {
        if (!v || typeof v !== 'object') continue;
        if (v.mode === 'custom' && Number.isFinite(v.scale) && v.scale >= 0.1 && v.scale <= 10) {
          S.docZoom[k] = { mode: 'custom', scale: v.scale };
        } else if (v.mode === 'page-width' || v.mode === 'page-fit') {
          S.docZoom[k] = { mode: v.mode };
        }
      }
    }
    S.night = Boolean(p.night);
    S.barPinned = Boolean(p.barPinned);
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem('pdf-reader-prefs', JSON.stringify({
      color: S.color,
      defaultZoom: S.defaultZoom,
      zoomMode: S.defaultZoom,
      docZoom: S.docZoom,
      night: S.night,
      barPinned: S.barPinned,
    }));
  } catch {}
}

/** Book title without the download-site / author clutter: "Title (Author) (z-library.sk, …).pdf" -> "Title". */
function cleanTitle(name) {
  const full = String(name || '').replace(/\.pdf$/i, '').trim();
  let t = full.replace(/\s*[(\uff08][^()\uff08\uff09]*(?:z-?lib|1lib|libgen|anna'?s[ -]archive)[^()\uff08\uff09]*[)\uff09]/gi, '').trim();
  const m = /^(.+?)\s*\(([^()]*[A-Za-z][^()]*)\)\s*$/.exec(t);
  if (m && m[1].trim().length >= 4) t = m[1].trim();
  return t || full;
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = el('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('Copied');
}

// ---------------------------------------------------------------------------
// backend calls (all POST; window.sidecar.fetch adds the pane token)
// ---------------------------------------------------------------------------

function post(path, payload = {}) {
  if (window.sidecar?.fetch) return window.sidecar.fetch(path, { method: 'POST', body: JSON.stringify(payload) });
  return fetch(path, { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
}

async function api(path, payload) {
  const res = await post(path, payload);
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  if (data && data.ok === false && !data.cancelled) throw new Error(data.error || 'Operation failed');
  return data || {};
}

async function apiBytes(path, payload) {
  const res = await post(path, payload);
  const type = res.headers.get('Content-Type') || '';
  if (!res.ok || type.includes('application/json')) {
    let msg = `HTTP ${res.status}`;
    try {
      msg = (await res.json()).error || msg;
    } catch {}
    throw new Error(msg);
  }
  return new Uint8Array(await res.arrayBuffer());
}

// ---------------------------------------------------------------------------
// theme (host pushes CSS variables onto :root)
// ---------------------------------------------------------------------------

function syncTheme() {
  const probe = el('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #ffffff)';
  document.documentElement.appendChild(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  const nums = (c.match(/[\d.]+/g) || []).map(Number);
  if (nums.length >= 3) {
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    document.documentElement.dataset.theme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45 ? 'dark' : 'light';
  }
}
syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

// ---------------------------------------------------------------------------
// pdf.js viewer
// ---------------------------------------------------------------------------

const container = $('viewer-container');
const eventBus = new pdfjsViewer.EventBus();
const linkService = new pdfjsViewer.PDFLinkService({ eventBus, externalLinkTarget: pdfjsViewer.LinkTarget.BLANK });
const findController = new pdfjsViewer.PDFFindController({ eventBus, linkService });
const pdfViewer = new pdfjsViewer.PDFViewer({
  container,
  viewer: $('viewer'),
  eventBus,
  linkService,
  findController,
  removePageBorders: true,
  textLayerMode: 1,
  annotationMode: pdfjsLib.AnnotationMode.ENABLE,
  l10n: new pdfjsViewer.GenericL10n(),
  imageResourcesPath: '/vendor/pdfjs/web/images/',
});
linkService.setViewer(pdfViewer);

// pdf.js' goToDestination() also focuses the target page's text layer the next time it
// renders. When that page is already rendered the listener lingers and later yanks the
// view back to it (e.g. after a TOC jump, the next page jump bounces back). Same
// navigation, without the deferred focus; keeps the user's zoom mode.
linkService.goToDestination = async (dest) => {
  const pdf = S.pdf;
  if (!pdf) return;
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : await dest;
    if (!Array.isArray(explicit)) return;
    const [ref] = explicit;
    let pageNumber = 0;
    if (ref && typeof ref === 'object') pageNumber = pdf.cachedPageNumber?.(ref) || (await pdf.getPageIndex(ref)) + 1;
    else if (Number.isInteger(ref)) pageNumber = ref + 1;
    if (pdf !== S.pdf || pageNumber < 1 || pageNumber > S.pages) return;
    pdfViewer.scrollPageIntoView({ pageNumber, destArray: explicit, ignoreDestinationZoom: true });
  } catch (err) {
    console.error('goToDestination failed:', err);
  }
};

function pageView(n) {
  try {
    return pdfViewer.getPageView(n - 1) || null;
  } catch {
    return null;
  }
}

function visiblePages() {
  try {
    return [...pdfViewer._getVisiblePages().ids].sort((a, b) => a - b).slice(0, 8);
  } catch {
    return [S.page];
  }
}

eventBus.on('pagesinit', () => {
  if (S.zoomMode === 'custom' && Number.isFinite(S.customScale) && S.customScale >= 0.1 && S.customScale <= 10) {
    pdfViewer.currentScale = S.customScale;
  } else {
    pdfViewer.currentScaleValue = S.zoomMode === 'page-fit' ? 'page-fit' : 'page-width';
  }
  updateZoomLabel(pdfViewer.currentScale, pdfViewer.currentScaleValue);
  if (S.initialPage > 1) pdfViewer.currentPageNumber = S.initialPage;
  updatePageUI();
});

eventBus.on('pagechanging', ({ pageNumber }) => {
  S.page = pageNumber;
  updatePageUI();
  reportState();
  saveLastPage();
});

eventBus.on('scalechanging', ({ scale, presetValue }) => {
  updateZoomLabel(scale, presetValue);
  if (!presetValue && S.zoomMode === 'custom' && Number.isFinite(scale) && scale >= 0.1 && scale <= 10) {
    S.customScale = Math.round(scale * 10000) / 10000;
    if (S.doc) {
      S.docZoom[S.doc.id] = { mode: 'custom', scale: S.customScale };
      const keys = Object.keys(S.docZoom);
      if (keys.length > 60) delete S.docZoom[keys[0]];
    }
    savePrefs();
  }
});
eventBus.on('pagerendered', ({ pageNumber }) => renderPageHighlights(pageNumber));
eventBus.on('textlayerrendered', ({ pageNumber }) => {
  renderPageHighlights(pageNumber);
  anchorPageItems(pageNumber);
});

const saveLastPage = debounce(() => {
  if (S.doc) api('/api/doc/meta', { doc: S.doc.id, fp: S.doc.fp, last_page: S.page }).catch(() => {});
}, 1500);

function updatePageUI() {
  const input = $('page-input');
  if (document.activeElement !== input) input.value = S.pdf ? String(S.page) : '–';
  $('page-count').textContent = S.pdf ? String(S.pages) : '–';
  $('btn-prev').disabled = !S.pdf || S.page <= 1;
  $('btn-next').disabled = !S.pdf || S.page >= S.pages;
}

function updateZoomLabel(scale = pdfViewer.currentScale, preset = pdfViewer.currentScaleValue) {
  const label = $('btn-zoom-mode');
  if (preset === 'page-width') label.textContent = 'Width';
  else if (preset === 'page-fit') label.textContent = 'Page';
  else label.textContent = `${Math.round((scale || 1) * 100)}%`;
}

function setZoomMode(mode) {
  S.zoomMode = mode;
  if (mode === 'page-width' || mode === 'page-fit') S.defaultZoom = mode;
  if (S.doc) S.docZoom[S.doc.id] = { mode };
  if (S.pdf) pdfViewer.currentScaleValue = mode;
  savePrefs();
}

function zoomBy(factor, origin) {
  if (!S.pdf) return;
  S.zoomMode = 'custom';
  pdfViewer.updateScale({ scaleFactor: factor, drawingDelay: 250, ...(origin ? { origin } : {}) });
}

let pinchAcc = 1;
let pinchRaf = 0;
container.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  pinchAcc *= Math.exp(-e.deltaY / 120);
  const origin = [e.clientX, e.clientY];
  if (pinchRaf) return;
  pinchRaf = requestAnimationFrame(() => {
    pinchRaf = 0;
    if (Math.abs(pinchAcc - 1) < 0.02) return;
    const f = pinchAcc;
    pinchAcc = 1;
    zoomBy(f, origin);
  });
}, { passive: false });

let resizeRaf = 0;
new ResizeObserver(() => {
  hideSelToolbar();
  if (!S.pdf || (S.zoomMode !== 'page-width' && S.zoomMode !== 'page-fit')) return;
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    pdfViewer.currentScaleValue = S.zoomMode;
  });
}).observe(container);

// ---- immersive reading: chrome tucks away while the user scrolls down ----
const topbar = $('topbar');

function barLocked() {
  return S.barPinned || !S.pdf
    || !$('findbar').classList.contains('hidden')
    || !$('library-menu').classList.contains('hidden')
    || !$('more-menu').classList.contains('hidden')
    || topbar.contains(document.activeElement)
    || topbar.matches(':hover');
}

let pointerTravel = 0;
function showBar() {
  topbar.classList.remove('tucked');
  document.body.classList.remove('reading');
}

function tuckBar() {
  if (barLocked()) return;
  topbar.classList.add('tucked');
  document.body.classList.add('reading');
  pointerTravel = 0;
}

container.addEventListener('scroll', () => {
  hideSelToolbar();
  if (container.scrollTop < 40) showBar();
}, { passive: true });

// Only the user's own scrolling (wheel / trackpad) tucks the chrome; jumps made by the
// reader itself (resume position, TOC, search) leave it alone.
container.addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.metaKey) return; // pinch zoom
  if (e.deltaY > 2) tuckBar();
  else if (e.deltaY < -8) showBar();
}, { passive: true });

let lastPointer = null;
$('stage').addEventListener('pointermove', (e) => {
  const top = $('stage').getBoundingClientRect().top;
  if (e.clientY - top < 52) {
    showBar();
  } else if (document.body.classList.contains('reading') && lastPointer) {
    pointerTravel += Math.hypot(e.clientX - lastPointer[0], e.clientY - lastPointer[1]);
    if (pointerTravel > 80) document.body.classList.remove('reading'); // bring the ask button back
  }
  lastPointer = [e.clientX, e.clientY];
});

// ---------------------------------------------------------------------------
// documents
// ---------------------------------------------------------------------------

function showLoading(text) {
  $('loading-text').textContent = text;
  $('loading').classList.remove('hidden');
}
function hideLoading() {
  $('loading').classList.add('hidden');
}

function showEmpty() {
  const list = $('empty-recent');
  list.replaceChildren();
  const recent = S.library.filter((d) => !d.missing).slice(0, 6);
  if (recent.length) {
    list.append(el('div', 'menu-head', 'Recent PDFs'));
    for (const d of recent) list.append(libraryButton(d));
  }
  $('empty').classList.remove('hidden');
}
function hideEmpty() {
  $('empty').classList.add('hidden');
}

function updateDocUI() {
  $('doc-title').textContent = S.doc ? cleanTitle(S.doc.name) : 'Open PDF';
  $('btn-library').title = S.doc ? `${S.doc.name}\n${S.doc.path}\nClick to switch PDF` : 'Library: Recent PDFs / Open PDF';
  updatePageUI();
  updateCounts();
  updateComposer();
}

function askPassword(retry) {
  return new Promise((resolve) => {
    const modal = $('modal');
    const input = $('modal-input');
    $('modal-title').textContent = retry ? 'Incorrect password, please try again' : 'This PDF is password-protected';
    input.value = '';
    modal.classList.remove('hidden');
    input.focus();
    const done = (val) => {
      modal.classList.add('hidden');
      $('modal-ok').onclick = null;
      $('modal-cancel').onclick = null;
      input.onkeydown = null;
      resolve(val);
    };
    $('modal-ok').onclick = () => done(input.value);
    $('modal-cancel').onclick = () => done(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') done(input.value);
      if (e.key === 'Escape') done(null);
    };
  });
}

const LAZY_LOAD_BYTES = 16 * 1024 * 1024;
const RANGE_CHUNK = 1024 * 1024;
const SCAN_BLOCK = 8 * RANGE_CHUNK; // also the backend's per-request limit

/**
 * Small PDFs are fetched whole; large ones (textbooks of hundreds of MB) are read in ranges
 * on demand. Some books make pdf.js touch most of the file before page 1 (a flat page tree
 * spread over the whole book, which pdf.js walks to check the last page): when requests come
 * in quick succession, switch to big aligned blocks so it costs a handful of round trips
 * through the host's proxy instead of hundreds.
 */
async function pdfSource(doc, token) {
  const { size } = await api('/api/pdf/info', { doc: doc.id });
  if (size <= LAZY_LOAD_BYTES) return { data: await apiBytes('/api/pdf', { doc: doc.id }) };
  const first = await apiBytes('/api/pdf/range', { doc: doc.id, begin: 0, end: Math.min(size, RANGE_CHUNK) });
  const transport = new pdfjsLib.PDFDataRangeTransport(size, first);

  const fetchBytes = async (b, e) => {
    const parts = [];
    for (let x = b; x < e; x += SCAN_BLOCK) {
      const load = () => apiBytes('/api/pdf/range', { doc: doc.id, begin: x, end: Math.min(e, x + SCAN_BLOCK) });
      parts.push(load().catch(() => load()));
    }
    const chunks = await Promise.all(parts);
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(e - b);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  };

  // pdf.js matches each answer to its request by `begin`. When it walks the file chunk after
  // chunk (forwards or backwards), fetch one 8 MB window in that direction and answer the
  // following requests from it; scattered requests are fetched as asked.
  const windows = [];
  let last = null;
  let dir = 0;
  let streak = 0;
  transport.requestDataRange = (begin, end) => {
    let win = windows.find((w) => w.b <= begin && end <= w.e);
    let owner = false;
    if (!win) {
      const d = !last ? 0 : begin === last.end ? 1 : end === last.begin ? -1 : 0;
      streak = d !== 0 && d === dir ? streak + 1 : d !== 0 ? 1 : 0;
      dir = d;
      let b = begin;
      let e = end;
      if (streak >= 2 && dir > 0) e = Math.min(size, Math.max(end, begin + SCAN_BLOCK));
      if (streak >= 2 && dir < 0) b = Math.max(0, Math.min(begin, end - SCAN_BLOCK));
      win = { b, e, promise: fetchBytes(b, e) };
      owner = true;
      windows.push(win);
      if (windows.length > 8) windows.shift();
      win.promise.finally(() => setTimeout(() => {
        const i = windows.indexOf(win);
        if (i >= 0) windows.splice(i, 1);
      }, 3000));
    }
    last = { begin, end };
    // a forward read-ahead is handed over whole (pdf.js keeps the extra chunks); otherwise exactly what was asked
    const upto = owner && dir > 0 ? win.e : end;
    win.promise
      .then((data) => {
        if (token === S.loadToken) transport.onDataRange(begin, data.subarray(begin - win.b, upto - win.b));
      })
      .catch((err) => globalThis.__pdfReaderReport?.('error', `range ${begin}-${end}: ${err.message}`));
  };
  transport.transportReady();
  return { range: transport, rangeChunkSize: RANGE_CHUNK, disableAutoFetch: true, disableStream: true };
}

async function openDoc(doc, { page = 0 } = {}) {
  if (!doc) return;
  if (S.doc && S.pdf && doc.id === S.doc.id && doc.fp === S.doc.fp) {
    if (page) goToPage(page);
    return;
  }
  const token = ++S.loadToken;
  closeFloating();
  showLoading(`Opening ${cleanTitle(doc.name)}…`);
  let source;
  try {
    source = await pdfSource(doc, token);
  } catch (err) {
    globalThis.__pdfReaderReport?.('error', `open ${doc.name}: ${err.message}`, err.stack);
    if (token === S.loadToken) {
      hideLoading();
      toast(`Cannot open: ${err.message}`);
      if (!S.pdf) showEmpty();
    }
    return;
  }
  if (token !== S.loadToken) return;
  const task = pdfjsLib.getDocument({ ...DOC_OPTIONS, ...source });
  task.onPassword = (update, reason) => {
    askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD).then((pw) => {
      if (pw === null) task.destroy();
      else update(pw);
    });
  };
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    globalThis.__pdfReaderReport?.('error', `parse ${doc.name}: ${err?.message || err}`, err?.stack);
    if (token === S.loadToken) {
      hideLoading();
      if (!/destroyed|cancel/i.test(String(err?.message))) toast(`Failed to parse PDF: ${err?.message || err}`);
      if (!S.pdf) showEmpty();
    }
    return;
  }
  if (token !== S.loadToken) {
    pdf.destroy();
    return;
  }
  const old = S.pdf;
  const dz = S.docZoom[doc.id];
  if (dz?.mode === 'custom' && Number.isFinite(dz.scale) && dz.scale >= 0.1 && dz.scale <= 10) {
    S.zoomMode = 'custom';
    S.customScale = dz.scale;
  } else if (dz?.mode === 'page-width' || dz?.mode === 'page-fit') {
    S.zoomMode = dz.mode;
  } else {
    S.zoomMode = S.defaultZoom;
  }
  Object.assign(S, {
    pdf,
    doc,
    pages: pdf.numPages,
    page: 1,
    items: [],
    sig: '',
    quote: null,
    activeId: null,
    popId: null,
    outline: null,
    initialPage: clamp(page || doc.last_page || 1, 1, pdf.numPages),
  });
  lastSelection = null;
  anchoring = new Set();
  S.unanchorable.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  setQuote(null);
  setCapture(null);
  pdfViewer.setDocument(pdf);
  linkService.setDocument(pdf, null);
  if (old) old.destroy();
  hideEmpty();
  hideLoading();
  updateDocUI();
  container.focus({ preventScroll: true });
  try {
    await refreshItems();
  } catch (err) {
    toast(`Failed to load notes: ${err.message}`);
  }
  if (pdf !== S.pdf) return;
  api('/api/doc/meta', { doc: doc.id, fp: doc.fp, pages: pdf.numPages }).catch(() => {});
  pdf.getMetadata().then(({ info }) => {
    if (pdf === S.pdf && info?.Title) api('/api/doc/meta', { doc: doc.id, fp: doc.fp, meta_title: String(info.Title) }).catch(() => {});
  }).catch(() => {});
  pdf.getOutline().then((o) => {
    if (pdf !== S.pdf) return;
    S.outline = o || [];
    if (drawerOpen() && S.drawerTab === 'toc') renderDrawer();
  }).catch(() => {
    if (pdf === S.pdf) S.outline = [];
  });
  reportState();
  loadLibrary().catch(() => {});
}

async function openDocById(id, page = 0) {
  const r = await api('/api/open', { doc: id });
  await openDoc(r.doc, { page });
}

async function openPath(path, page = 0) {
  const r = await api('/api/open', { path });
  await openDoc(r.doc, { page });
}

async function pickAndOpen() {
  closeFloating();
  try {
    const r = await api('/api/pick');
    if (r.cancelled) return;
    await openDoc(r.doc);
  } catch (err) {
    toast(`Failed to open: ${err.message}`);
  }
}

async function loadLibrary() {
  const r = await api('/api/library');
  S.library = r.docs || [];
  S.typora = Boolean(r.typora);
  $('btn-export').textContent = S.typora ? 'Open Notes in Typora' : 'Open Markdown Notes';
}

function goToPage(n) {
  if (!S.pdf) return;
  pdfViewer.currentPageNumber = clamp(Math.round(n) || 1, 1, S.pages);
}

// ---------------------------------------------------------------------------
// annotations: local state
// ---------------------------------------------------------------------------

async function refreshItems() {
  if (!S.doc) return;
  const { pdf, sig } = S;
  const r = await api('/api/doc', { doc: S.doc.id });
  if (S.pdf !== pdf || S.sig !== sig) return;
  S.items = r.items || [];
  S.sig = r.sig || '';
  S.pendingQa = r.pendingQa || 0;
  if (r.doc && r.doc.fp === S.doc.fp) S.doc = { ...S.doc, ...r.doc };
  afterItemsChanged();
}

function upsertLocal(item) {
  const i = S.items.findIndex((x) => x.id === item.id);
  if (i >= 0) S.items[i] = item;
  else S.items.push(item);
}

function removeLocal(id) {
  S.items = S.items.filter((x) => x.id !== id);
}

function itemById(id) {
  return S.items.find((x) => x.id === id) || null;
}

function afterItemsChanged() {
  for (const item of S.items) {
    if (item.anchor_fp && item.anchor_fp !== S.doc?.fp) item.rects = [];
  }
  renderAllHighlights();
  anchorAllRendered();
  updateCounts();
  updateQaStatus();
  if (drawerOpen()) renderDrawer();
}

function updateCounts() {
  const notes = S.items.filter((x) => x.kind !== 'qa').length;
  const qa = S.items.filter((x) => x.kind === 'qa').length;
  $('tab-notes-count').textContent = notes ? String(notes) : '';
  $('tab-qa-count').textContent = qa ? String(qa) : '';
  const badge = $('badge-count');
  badge.textContent = String(notes + qa);
  badge.classList.toggle('hidden', notes + qa === 0);
}

function updateQaStatus() {
  const n = S.items.filter((x) => x.kind === 'qa' && x.answer_status === 'pending').length;
  const badge = $('fab-badge');
  badge.textContent = n ? String(n) : '';
  badge.classList.toggle('hidden', n === 0);
  $('ask-fab').classList.toggle('busy', n > 0);
  $('ask-fab').title = n ? `${n} pending question(s) (answers auto-save to Q&A) · Ask (/)` : 'Ask about this PDF (/)';
}

function updateComposer() {
  const input = $('chat-input');
  input.placeholder = !S.doc
    ? 'Open a PDF first to ask questions…'
    : S.cid
      ? 'Ask about this PDF… (Enter to send, Shift+Enter newline, Esc close)'
      : window.__PDF_READER_STANDALONE__
        ? 'Ask about this PDF… (Enter copies & queues prompt for your agent, Esc close)'
        : 'Ask about this PDF… (starts a new chat, Esc close)';
  $('chat-send').disabled = !S.doc || (!input.value.trim() && !S.capture);
}

// ---------------------------------------------------------------------------
// highlight layer
// ---------------------------------------------------------------------------

function renderPageHighlights(n) {
  const div = pageView(n)?.div;
  if (!div) return;
  let layer = div.querySelector(':scope > .pr-hl-layer');
  const items = S.items.filter((it) => it.page === n && Array.isArray(it.rects) && it.rects.length);
  if (!items.length) {
    layer?.remove();
    return;
  }
  if (!layer) {
    layer = el('div', 'pr-hl-layer');
    const cw = div.querySelector(':scope > .canvasWrapper');
    if (cw) cw.after(layer);
    else div.prepend(layer);
  }
  const frag = document.createDocumentFragment();
  for (const it of items) {
    const active = it.id === S.activeId ? ' active' : '';
    const color = COLORS.includes(it.color) ? it.color : 'yellow';
    const cls = it.kind === 'qa' ? `pr-qa${active}` : `pr-hl c-${color}${active}`;
    for (const r of it.rects) {
      const box = el('div', cls);
      box.dataset.id = it.id;
      box.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%`;
      frag.append(box);
    }
    if (it.kind === 'highlight' && String(it.comment || '').trim()) {
      const last = it.rects[it.rects.length - 1];
      const badge = el('div', `pr-badge c-${color}`);
      badge.dataset.id = it.id;
      badge.style.cssText = `left:${(last[0] + last[2]) * 100}%;top:${last[1] * 100}%`;
      frag.append(badge);
    }
  }
  layer.replaceChildren(frag);
}

function renderAllHighlights() {
  if (!S.pdf) return;
  for (let n = 1; n <= S.pages; n += 1) {
    if (pageView(n)?.div) renderPageHighlights(n);
  }
}

function flashItem(id) {
  for (const node of container.querySelectorAll(`.pr-hl[data-id="${CSS.escape(id)}"]`)) {
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  }
}

// ---- geometry ----

function textNodesUnder(root) {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    if (n.parentElement?.closest('.endOfContent')) continue;
    out.push(n);
  }
  return out;
}

function mergeRects(rects) {
  rects.sort((a, b) => (a[1] + a[3] / 2) - (b[1] + b[3] / 2) || a[0] - b[0]);
  const out = [];
  for (const r of rects) {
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

/** Normalised [x, y, w, h] boxes (0..1 of the page) of the text inside `range`. */
function rangeRects(range, pageDiv) {
  const pr = pageDiv.getBoundingClientRect();
  if (!pr.width || !pr.height) return [];
  const nodes = [];
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root);
  else {
    for (const n of textNodesUnder(root)) if (range.intersectsNode(n)) nodes.push(n);
  }
  const rects = [];
  for (const n of nodes) {
    const r = document.createRange();
    r.setStart(n, n === range.startContainer ? range.startOffset : 0);
    r.setEnd(n, n === range.endContainer ? range.endOffset : n.length);
    if (r.collapsed) continue;
    for (const c of r.getClientRects()) {
      if (c.width < 0.5 || c.height < 0.5) continue;
      const x0 = clamp((c.left - pr.left) / pr.width, 0, 1);
      const y0 = clamp((c.top - pr.top) / pr.height, 0, 1);
      const x1 = clamp((c.right - pr.left) / pr.width, 0, 1);
      const y1 = clamp((c.bottom - pr.top) / pr.height, 0, 1);
      if (x1 - x0 <= 0 || y1 - y0 <= 0 || y1 - y0 > 0.2) continue;
      rects.push([x0, y0, x1 - x0, y1 - y0]);
    }
  }
  return mergeRects(rects);
}

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
function cleanQuote(s) {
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
  return out.slice(0, 4000);
}

/** Split the current selection into per-page parts: { page, quote, prefix, suffix, rects }. */
function captureSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !S.pdf) return [];
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return [];
  const parts = [];
  const subs = [];
  for (let n = 1; n <= S.pages; n += 1) {
    const div = pageView(n)?.div;
    const tl = div?.querySelector(':scope > .textLayer');
    if (!tl || !range.intersectsNode(tl)) continue;
    const tlr = document.createRange();
    tlr.selectNodeContents(tl);
    const sub = document.createRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, tlr) > 0) sub.setStart(range.startContainer, range.startOffset);
    else sub.setStart(tlr.startContainer, tlr.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, tlr) < 0) sub.setEnd(range.endContainer, range.endOffset);
    else sub.setEnd(tlr.endContainer, tlr.endOffset);
    if (sub.collapsed) continue;
    subs.push({ n, div, tl, tlr, sub });
  }
  for (const { n, div, tl, tlr, sub } of subs) {
    const rects = rangeRects(sub, div);
    if (!rects.length) continue;
    // Selection#toString keeps the line breaks pdf.js marks with <br>; Range#toString does not.
    sel.removeAllRanges();
    sel.addRange(sub);
    const quote = cleanQuote(sel.toString());
    if (!quote) continue;
    const before = document.createRange();
    before.setStart(tlr.startContainer, tlr.startOffset);
    before.setEnd(sub.startContainer, sub.startOffset);
    const full = tl.textContent || '';
    const off = before.toString().length;
    const len = sub.toString().length;
    parts.push({
      page: n,
      quote,
      rects,
      prefix: full.slice(Math.max(0, off - 32), off),
      suffix: full.slice(off + len, off + len + 32),
    });
  }
  sel.removeAllRanges();
  sel.addRange(range);
  return parts;
}

// ---- lazy anchoring of agent-made highlights (quote but no rects) ----

const SKIP_CHAR = /[\s\u00ad\u2010\u2011-]/;
function compactStr(s) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (SKIP_CHAR.test(s[i])) continue;
    for (const c of s[i].normalize('NFKC').toLowerCase()) if (!SKIP_CHAR.test(c)) out += c;
  }
  return out;
}

function locateQuote(tl, pageDiv, quote) {
  const nodes = textNodesUnder(tl);
  if (!nodes.length) return null;
  let text = '';
  const atNode = [];
  const atOff = [];
  for (const node of nodes) {
    const s = node.nodeValue || '';
    for (let i = 0; i < s.length; i += 1) {
      if (SKIP_CHAR.test(s[i])) continue;
      for (const c of s[i].normalize('NFKC').toLowerCase()) {
        if (SKIP_CHAR.test(c)) continue;
        text += c;
        atNode.push(node);
        atOff.push(i);
      }
    }
  }
  const q = compactStr(String(quote || ''));
  if (!q) return null;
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
  const range = document.createRange();
  range.setStart(atNode[start], atOff[start]);
  range.setEnd(atNode[end], Math.min(atOff[end] + 1, atNode[end].length));
  const rects = rangeRects(range, pageDiv);
  return rects.length ? rects : null;
}

let anchoring = new Set();
function anchorPageItems(n) {
  if (!S.doc) return;
  const div = pageView(n)?.div;
  const tl = div?.querySelector(':scope > .textLayer');
  if (!tl || !tl.textContent) return;
  const todo = S.items.filter((it) => it.page === n && (it.kind === 'highlight' || it.kind === 'qa')
    && !(it.rects && it.rects.length) && String(it.quote || '').trim()
    && !anchoring.has(it.id) && !S.unanchorable.has(it.id));
  if (!todo.length) return;
  const { doc, pdf } = S;
  const pending = anchoring;
  for (const it of todo) {
    const rects = locateQuote(tl, div, it.quote);
    if (!rects) {
      S.unanchorable.add(it.id);
      continue;
    }
    it.rects = rects;
    it.anchor_fp = doc.fp;
    pending.add(it.id);
    api('/api/annot/anchor', { doc: doc.id, fp: doc.fp, id: it.id, rects })
      .catch(() => {
        if (S.pdf === pdf) {
          S.unanchorable.add(it.id);
          S.sig = '';
        }
      })
      .finally(() => pending.delete(it.id));
  }
  renderPageHighlights(n);
  if (drawerOpen()) renderDrawer();
}

function anchorAllRendered() {
  if (!S.pdf) return;
  for (let n = 1; n <= S.pages; n += 1) {
    if (S.items.some((it) => it.page === n && !(it.rects && it.rects.length) && it.quote)) anchorPageItems(n);
  }
}

// ---------------------------------------------------------------------------
// creating / editing annotations (+ undo / redo)
// ---------------------------------------------------------------------------

const undoStack = [];
const redoStack = [];

function pushHistory(entry) {
  undoStack.push(entry);
  if (undoStack.length > 80) undoStack.shift();
  redoStack.length = 0;
}

async function saveItem(item) {
  const pdf = S.pdf;
  const r = await api('/api/annot/upsert', { doc: S.doc.id, item });
  if (S.pdf !== pdf) return null;
  upsertLocal(r.item);
  if (r.sig) S.sig = r.sig;
  return r.item;
}

async function removeItem(id) {
  const pdf = S.pdf;
  const r = await api('/api/annot/delete', { doc: S.doc.id, id });
  if (S.pdf !== pdf) return null;
  removeLocal(id);
  if (r.sig) S.sig = r.sig;
  return r.item;
}

async function applyHistory(entry, direction) {
  if (!S.doc) return;
  const pdf = S.pdf;
  const forward = direction === 'redo';
  try {
    if (entry.type === 'create' || entry.type === 'delete') {
      const recreate = (entry.type === 'create') === forward;
      for (const it of entry.items) {
        if (recreate) await saveItem(clone(it));
        else await removeItem(it.id);
        if (S.pdf !== pdf) return;
      }
    } else if (entry.type === 'update') {
      await saveItem(clone(forward ? entry.after : entry.before));
    }
  } catch (err) {
    toast(`Undo failed: ${err.message}`);
  }
  if (S.pdf !== pdf) return;
  closePopover(false);
  afterItemsChanged();
}

async function undo() {
  const e = undoStack.pop();
  if (!e) return toast('Nothing to undo');
  const pdf = S.pdf;
  await applyHistory(e, 'undo');
  if (S.pdf !== pdf) return;
  redoStack.push(e);
  toast('Undone');
}

async function redo() {
  const e = redoStack.pop();
  if (!e) return toast('Nothing to redo');
  const pdf = S.pdf;
  await applyHistory(e, 'redo');
  if (S.pdf !== pdf) return;
  undoStack.push(e);
  toast('Redone');
}

async function createFromSelection(color, { withComment = false } = {}) {
  if (!S.doc) return;
  const parts = captureSelection();
  window.getSelection()?.removeAllRanges();
  hideSelToolbar();
  if (!parts.length) return;
  const pdf = S.pdf;
  const created = [];
  for (const p of parts) {
    try {
      created.push(await saveItem({ kind: 'highlight', color, ...p }));
    } catch (err) {
      toast(`Save failed: ${err.message}`);
    }
    if (S.pdf !== pdf) return;
  }
  if (!created.length) return;
  pushHistory({ type: 'create', items: created.map(clone) });
  afterItemsChanged();
  reportState();
  if (withComment) openPopover(created[0], { focus: true });
}

async function updateItem(id, patch) {
  const before = itemById(id);
  if (!before) return null;
  try {
    const after = await saveItem({ id, ...patch });
    if (!after) return null;
    pushHistory({ type: 'update', before: clone(before), after: clone(after) });
    afterItemsChanged();
    return after;
  } catch (err) {
    toast(`Save failed: ${err.message}`);
    return null;
  }
}

async function deleteItems(ids) {
  const pdf = S.pdf;
  const gone = [];
  for (const id of ids) {
    const it = itemById(id);
    if (!it) continue;
    try {
      await removeItem(id);
      gone.push(clone(it));
    } catch (err) {
      toast(`Delete failed: ${err.message}`);
    }
    if (S.pdf !== pdf) return;
  }
  if (gone.length) {
    pushHistory({ type: 'delete', items: gone });
    afterItemsChanged();
    toast('Deleted (⌘Z to undo)');
  }
}

// ---------------------------------------------------------------------------
// pen / colours
// ---------------------------------------------------------------------------

function setPen(on) {
  S.pen = Boolean(on) && Boolean(S.doc);
  document.body.classList.toggle('pen-on', S.pen);
  $('btn-pen').classList.toggle('active', S.pen);
  $('pen-palette').classList.toggle('hidden', !S.pen);
  if (S.pen) hideSelToolbar();
}

function setColor(c) {
  if (!COLORS.includes(c)) return;
  S.color = c;
  for (const b of document.querySelectorAll('.palette .swatch')) b.classList.toggle('active', b.dataset.color === c);
  document.documentElement.style.setProperty('--pen-select', PEN_SELECT[c]);
  document.documentElement.style.setProperty('--pen-dot', SWATCH[c]);
  savePrefs();
}

function togglePen() {
  if (!S.doc) return toast('Open a PDF first');
  setPen(!S.pen);
  toast(S.pen ? 'Highlighter pen ON' : 'Highlighter pen OFF');
}

$('btn-pen').addEventListener('click', togglePen);

for (const b of document.querySelectorAll('.palette .swatch')) {
  b.addEventListener('click', () => {
    setColor(b.dataset.color);
    if (S.doc && !S.pen) setPen(true);
  });
}

// ---------------------------------------------------------------------------
// floating UI: selection toolbar, highlight popover, page note, menus
// ---------------------------------------------------------------------------

function placeFloating(node, anchor) {
  const st = $('stage').getBoundingClientRect();
  node.classList.remove('hidden');
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  let x = anchor.x - st.left - w / 2;
  let y = anchor.top - st.top - h - 8;
  const minTop = $('topbar').classList.contains('tucked') ? 6 : 46; // stay clear of the floating top bar
  if (y < minTop) y = anchor.bottom - st.top + 8;
  y = clamp(y, 6, Math.max(6, st.height - h - 6));
  x = clamp(x, 6, Math.max(6, st.width - w - 6));
  node.style.left = `${x}px`;
  node.style.top = `${y}px`;
}

function selectionAnchor() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const rects = [...sel.getRangeAt(0).getClientRects()].filter((r) => r.width > 1 && r.height > 1 && r.height < 120);
  if (!rects.length) return null;
  const left = Math.min(...rects.map((r) => r.left));
  const right = Math.max(...rects.map((r) => r.right));
  return { x: (left + right) / 2, top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
}

function selectionInViewer() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const elNode = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  return Boolean(elNode && container.contains(elNode) && (elNode.closest('.textLayer') || elNode.querySelector?.('.textLayer') || elNode.closest('.pdfViewer')));
}

function showSelToolbar() {
  const anchor = selectionAnchor();
  if (!anchor) return hideSelToolbar();
  placeFloating($('sel-toolbar'), anchor);
}

function hideSelToolbar() {
  $('sel-toolbar').classList.add('hidden');
}

function itemAnchor(it) {
  const div = pageView(it.page)?.div;
  if (!div || !it.rects?.length) return null;
  const pr = div.getBoundingClientRect();
  const r = it.rects[0];
  return { x: pr.left + (r[0] + r[2] / 2) * pr.width, top: pr.top + r[1] * pr.height, bottom: pr.top + (r[1] + r[3]) * pr.height };
}

function openPopover(it, { focus = false, anchor = null } = {}) {
  closePopover(true);
  S.popId = it.id;
  S.activeId = it.id;
  renderPageHighlights(it.page);
  const pop = $('hl-popover');
  for (const b of pop.querySelectorAll('.swatch')) b.classList.toggle('active', b.dataset.color === it.color);
  const ta = $('pop-comment');
  ta.value = it.comment || '';
  ta.dataset.original = ta.value;
  const a = anchor || itemAnchor(it);
  if (!a) return;
  placeFloating(pop, a);
  if (focus) setTimeout(() => ta.focus(), 0);
}

async function commitPopoverComment() {
  const id = S.popId;
  if (!id) return;
  const ta = $('pop-comment');
  const value = ta.value.trim();
  if (value !== (ta.dataset.original || '').trim()) {
    ta.dataset.original = value;
    await updateItem(id, { comment: value });
  }
}

function closePopover(commit = true) {
  const pop = $('hl-popover');
  if (pop.classList.contains('hidden') && !S.popId) return;
  const id = S.popId;
  const p = commit ? commitPopoverComment() : Promise.resolve();
  pop.classList.add('hidden');
  S.popId = null;
  if (S.activeId === id) {
    S.activeId = null;
    const it = itemById(id);
    p.finally(() => {
      if (it) renderPageHighlights(it.page);
    });
  }
}

for (const b of $('hl-popover').querySelectorAll('.swatch')) {
  b.addEventListener('click', async () => {
    const id = S.popId;
    const it = itemById(id);
    if (!it || it.color === b.dataset.color) return;
    await updateItem(id, { color: b.dataset.color });
    for (const x of $('hl-popover').querySelectorAll('.swatch')) x.classList.toggle('active', x.dataset.color === b.dataset.color);
  });
}
$('pop-comment').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    closePopover(true);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePopover(true);
  }
});
$('pop-ask').addEventListener('click', () => {
  const it = itemById(S.popId);
  closePopover(true);
  if (it) quoteItem(it);
});
$('pop-copy').addEventListener('click', () => {
  const it = itemById(S.popId);
  if (it) copyText(it.quote || it.comment || '');
});
$('pop-delete').addEventListener('click', () => {
  const id = S.popId;
  closePopover(false);
  if (id) deleteItems([id]);
});

// selection toolbar
$('sel-toolbar').addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
for (const b of $('sel-toolbar').querySelectorAll('.swatch')) {
  b.addEventListener('click', () => createFromSelection(b.dataset.color));
}
$('sel-toolbar').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'comment') return createFromSelection(S.color, { withComment: true });
  const parts = captureSelection();
  if (!parts.length) return hideSelToolbar();
  const q = mergeParts(parts);
  if (act === 'copy') {
    copyText(q.quote);
    window.getSelection()?.removeAllRanges();
    hideSelToolbar();
    return;
  }
  window.getSelection()?.removeAllRanges();
  hideSelToolbar();
  if (act === 'ask') {
    setQuote(q);
    openComposer();
  } else if (QUICK[act]) {
    await ask(QUICK[act], q);
  }
});

function mergeParts(parts) {
  if (parts.length === 1) return parts[0];
  return {
    page: parts[0].page,
    quote: parts.map((p) => p.quote).join(' ').slice(0, 4000),
    prefix: parts[0].prefix,
    suffix: parts[parts.length - 1].suffix,
    rects: parts[0].rects,
  };
}

// page note
function openPageNote() {
  if (!S.doc) return toast('Open a PDF first');
  closeFloating();
  $('pn-page').textContent = String(S.page);
  $('pn-text').value = '';
  const box = $('page-note');
  box.dataset.page = String(S.page);
  box.classList.remove('hidden');
  const st = $('stage').getBoundingClientRect();
  box.style.left = `${Math.max(6, (st.width - box.offsetWidth) / 2)}px`;
  box.style.top = `${Math.max(6, st.height - box.offsetHeight - 12)}px`;
  $('pn-text').focus();
}

async function savePageNote() {
  const text = $('pn-text').value.trim();
  const page = parseInt($('page-note').dataset.page, 10) || S.page;
  if (!text) return closePageNote();
  try {
    const it = await saveItem({ kind: 'note', page, comment: text });
    if (!it) return;
    pushHistory({ type: 'create', items: [clone(it)] });
    afterItemsChanged();
    toast(`Saved note to page ${page}`);
    closePageNote();
  } catch (err) {
    toast(`Save failed: ${err.message}`);
  }
}

function closePageNote() {
  $('page-note').classList.add('hidden');
}

$('drawer-add-note').addEventListener('click', openPageNote);
$('pn-save').addEventListener('click', savePageNote);
$('pn-cancel').addEventListener('click', closePageNote);
$('pn-text').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    savePageNote();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePageNote();
  }
});

// menus
function libraryButton(d) {
  const b = el('button', `menu-item${S.doc?.id === d.id ? ' current' : ''}${d.missing ? ' missing' : ''}`);
  b.type = 'button';
  b.title = d.path;
  const c = d.counts || {};
  const n = (c.highlights || 0) + (c.notes || 0) + (c.questions || 0);
  const meta = [
    d.pages ? `${d.pages} pp` : '',
    d.last_page > 1 ? `p. ${d.last_page}` : '',
    n ? `${n} notes` : '',
    d.missing ? 'File moved' : relTime(d.opened_at),
  ].filter(Boolean).join(' · ');
  b.append(el('span', 'mi-title', cleanTitle(d.name)), el('span', 'mi-meta', meta));
  b.addEventListener('click', () => {
    closeFloating();
    if (d.missing) return toast('Original PDF file was moved or deleted; please reopen it');
    openDocById(d.id).catch((err) => toast(`Failed to open: ${err.message}`));
  });
  return b;
}

async function toggleLibraryMenu() {
  const menu = $('library-menu');
  if (!menu.classList.contains('hidden')) return closeFloating();
  closeFloating();
  try {
    await loadLibrary();
  } catch {}
  const list = $('library-list');
  list.replaceChildren();
  if (!S.library.length) list.append(el('div', 'menu-empty', 'No recent PDFs yet'));
  for (const d of S.library.slice(0, 50)) list.append(libraryButton(d));
  menu.classList.remove('hidden');
  const btn = $('btn-library').getBoundingClientRect();
  const st = $('stage').getBoundingClientRect();
  menu.style.left = `${clamp(btn.left - st.left, 6, Math.max(6, st.width - menu.offsetWidth - 6))}px`;
  menu.style.top = '44px';
}

function toggleMoreMenu() {
  const menu = $('more-menu');
  if (!menu.classList.contains('hidden')) return closeFloating();
  closeFloating();
  menu.querySelector('[data-act="night"]').classList.toggle('checked', S.night);
  menu.querySelector('[data-act="pin-bar"]').classList.toggle('checked', S.barPinned);
  menu.classList.remove('hidden');
  const st = $('stage').getBoundingClientRect();
  menu.style.left = `${Math.max(6, st.width - menu.offsetWidth - 6)}px`;
  menu.style.top = '44px';
}

function closeFloating() {
  hideSelToolbar();
  closePopover(true);
  closePageNote();
  $('library-menu').classList.add('hidden');
  $('more-menu').classList.add('hidden');
}

$('btn-library').addEventListener('click', toggleLibraryMenu);
$('btn-more').addEventListener('click', toggleMoreMenu);
$('btn-pick').addEventListener('click', pickAndOpen);
$('btn-empty-open').addEventListener('click', pickAndOpen);
$('btn-open-notes-root').addEventListener('click', () => {
  closeFloating();
  api('/api/reveal', { what: 'notes-root' }).catch((err) => toast(err.message));
});

$('more-menu').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  closeFloating();
  if (act === 'night') {
    S.night = !S.night;
    document.body.classList.toggle('night-pages', S.night);
    savePrefs();
    return;
  }
  if (act === 'pin-bar') {
    S.barPinned = !S.barPinned;
    savePrefs();
    showBar();
    toast(S.barPinned ? 'Top bar pinned' : 'Top bar auto-hides while reading; hover top edge to show');
    return;
  }
  if (act === 'page-note') return openPageNote();
  if (!S.doc) return toast('Open a PDF first');
  try {
    if (act === 'export') await exportNotes('typora');
    else if (act === 'reveal') await api('/api/reveal', { doc: S.doc.id, what: 'pdf' });
    else if (act === 'external') await api('/api/reveal', { doc: S.doc.id, what: 'external' });
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('pointerdown', (e) => {
  const t = e.target;
  if (!t.closest?.('#library-menu, #btn-library')) $('library-menu').classList.add('hidden');
  if (!t.closest?.('#more-menu, #btn-more')) $('more-menu').classList.add('hidden');
  if (!t.closest?.('#hl-popover') && !$('hl-popover').classList.contains('hidden') && !t.closest?.('.pdfViewer')) closePopover(true);
  if (!t.closest?.('#sel-toolbar') && t.closest?.('.pdfViewer')) hideSelToolbar();
}, true);

// pointer interaction with the pages
container.addEventListener('pointerup', (e) => {
  if (e.button !== 0) return;
  setTimeout(() => {
    if (!selectionInViewer()) return;
    if (S.pen) createFromSelection(S.color);
    else showSelToolbar();
  }, 10);
});

container.addEventListener('click', (e) => {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  if (e.target.closest('a, .annotationLayer section')) return;
  const pageDiv = e.target.closest('.page');
  if (!pageDiv) return;
  const n = Number(pageDiv.dataset.pageNumber);
  const pr = pageDiv.getBoundingClientRect();
  const x = (e.clientX - pr.left) / pr.width;
  const y = (e.clientY - pr.top) / pr.height;
  const pad = 0.004;
  const hits = S.items.filter((it) => it.page === n && it.rects?.some((r) => (
    x >= r[0] - pad && x <= r[0] + r[2] + pad && y >= r[1] - pad && y <= r[1] + r[3] + pad
  )));
  if (!hits.length) {
    if (S.popId) closePopover(true);
    return;
  }
  const hl = hits.filter((it) => it.kind !== 'qa');
  if (hl.length) {
    openPopover(hl[hl.length - 1], { anchor: { x: e.clientX, top: e.clientY - 6, bottom: e.clientY + 6 } });
  } else {
    openDrawer('qa', hits[hits.length - 1].id);
  }
});

let selReportTimer = 0;
document.addEventListener('selectionchange', () => {
  clearTimeout(selReportTimer);
  selReportTimer = setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) hideSelToolbar();
    reportState();
  }, 300);
});

// ---------------------------------------------------------------------------
// drawer: toc / notes / Q&A
// ---------------------------------------------------------------------------

function drawerOpen() {
  return !$('drawer').classList.contains('hidden');
}

function openDrawer(tab = S.drawerTab, focusId = null) {
  S.drawerTab = tab;
  $('drawer').classList.remove('hidden');
  $('btn-drawer').classList.add('active');
  renderDrawer(focusId);
}

function closeDrawer() {
  $('drawer').classList.add('hidden');
  $('btn-drawer').classList.remove('active');
}

$('btn-drawer').addEventListener('click', () => (drawerOpen() ? closeDrawer() : openDrawer()));
$('drawer-close').addEventListener('click', closeDrawer);
for (const t of document.querySelectorAll('#drawer .tab')) {
  t.addEventListener('click', () => openDrawer(t.dataset.tab));
}
for (const c of document.querySelectorAll('#notes-filter .fchip[data-filter]')) {
  c.addEventListener('click', () => {
    S.filter = c.dataset.filter;
    renderDrawer();
  });
}

function goToItem(it) {
  if (!S.pdf || !it) return;
  goToPage(it.page);
  requestAnimationFrame(() => {
    const div = pageView(it.page)?.div;
    if (div && it.rects?.length) {
      const top = div.offsetTop + Math.min(...it.rects.map((r) => r[1])) * div.clientHeight;
      container.scrollTop = Math.max(0, top - container.clientHeight * 0.3);
    }
    S.activeId = it.id;
    renderPageHighlights(it.page);
    flashItem(it.id);
    setTimeout(() => {
      if (S.activeId === it.id && S.popId !== it.id) {
        S.activeId = null;
        renderPageHighlights(it.page);
      }
    }, 2600);
  });
}

function quoteItem(it) {
  setQuote({ page: it.page, quote: it.quote || it.comment || '', prefix: it.prefix || '', suffix: it.suffix || '', rects: it.rects || [] });
  openComposer();
}

function inlineEditor(card, it, field, placeholder) {
  const ta = el('textarea', 'pop-comment');
  ta.rows = 3;
  ta.value = it[field] || '';
  ta.placeholder = placeholder;
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = ta.value.trim();
    ta.blur(); // renderDrawer() skips re-rendering while a drawer textarea has focus
    if (save && v !== String(it[field] || '').trim()) {
      if (field === 'comment' && it.kind === 'note' && !v) await deleteItems([it.id]);
      else await updateItem(it.id, { [field]: v });
    }
    renderDrawer();
  };
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  });
  ta.addEventListener('blur', () => finish(true));
  return ta;
}

function actionBtn(label, fn, title = '') {
  const b = el('button', 'tbtn', label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    fn();
  });
  return b;
}

function noteCard(it) {
  const card = el('div', `card${it.id === S.activeId ? ' active' : ''}`);
  card.dataset.id = it.id;
  const head = el('div', 'card-head');
  if (it.kind === 'note') {
    head.append(el('span', 'label', '📝 Page Note'));
  } else {
    const color = COLORS.includes(it.color) ? it.color : 'yellow';
    head.append(el('i', `dot dot-${color}`), el('span', 'label', COLOR_LABELS[color]));
  }
  if (it.author === 'agent') head.append(el('span', '', '· by Agent'));
  head.append(el('span', 'grow'), el('span', '', hm(it.created_at)));
  card.append(head);

  if (it.kind === 'highlight') {
    const q = el('div', `card-quote c-${COLORS.includes(it.color) ? it.color : 'yellow'}`, it.quote || '(Region highlight)');
    q.title = 'Jump to passage';
    q.addEventListener('click', () => goToItem(it));
    card.append(q);
    if (!it.rects?.length && S.unanchorable.has(it.id)) card.append(el('div', 'warn', '⚠️ Quote could not be anchored on page; saved in notes only'));
  }
  const commentText = it.comment || '';
  const cm = el('div', `card-comment${commentText ? '' : ' placeholder'}`, commentText || (it.kind === 'note' ? '' : 'Add comment…'));
  cm.title = 'Click to edit';
  cm.addEventListener('click', () => {
    const ta = inlineEditor(card, it, 'comment', it.kind === 'note' ? 'Page note…' : 'Add comment… (⌘Enter to save)');
    cm.replaceWith(ta);
    ta.focus();
  });
  card.append(cm);

  const actions = el('div', 'card-actions');
  actions.append(actionBtn('Jump', () => goToItem(it)));
  if (it.kind === 'highlight') actions.append(actionBtn('Ask', () => quoteItem(it), 'Quote in composer'));
  actions.append(actionBtn('Copy', () => copyText(it.kind === 'note' ? it.comment : it.quote)));
  actions.append(actionBtn('Delete', () => deleteItems([it.id])));
  card.append(actions);
  return card;
}

// --- tiny, escaping Markdown renderer for answers ---
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inlineMd(s) {
  let t = esc(s);
  const slots = [];
  t = t.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${slots.push(`<code>${c}</code>`) - 1}\u0000`);
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  t = t.replace(/\[([^\]]+)\]\([a-z]+:\/\/[^)\s]*\)/g, '<strong>$1</strong>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  t = t.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
  return t;
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (l) => /^\s*/.exec(l)[0].replace(/\t/g, '    ').length;

function parseList(lines, start) {
  const base = indentOf(lines[start]);
  const ordered = /^\s*\d/.test(lines[start]);
  let html = ordered ? '<ol>' : '<ul>';
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      if (i + 1 < lines.length && LIST_RE.test(lines[i + 1]) && indentOf(lines[i + 1]) >= base) {
        i += 1;
        continue;
      }
      break;
    }
    const m = LIST_RE.exec(line);
    const ind = indentOf(line);
    if (m && ind === base) {
      let body = inlineMd(m[3]);
      i += 1;
      while (i < lines.length && lines[i].trim() && !LIST_RE.test(lines[i]) && indentOf(lines[i]) > base) {
        body += `<br>${inlineMd(lines[i].trim())}`;
        i += 1;
      }
      if (i < lines.length && LIST_RE.test(lines[i]) && indentOf(lines[i]) > base) {
        const sub = parseList(lines, i);
        body += sub.html;
        i = sub.next;
      }
      html += `<li>${body}</li>`;
    } else if (m && ind > base) {
      const sub = parseList(lines, i);
      html += sub.html;
      i = sub.next;
    } else {
      break;
    }
  }
  return { html: `${html}${ordered ? '</ol>' : '</ul>'}`, next: i };
}

function renderMd(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let i = 0;
  const isBlockStart = (l) => /^```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || LIST_RE.test(l) || /^\s*\|.*\|\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i += 1;
      html += `<pre><code>${esc(buf.join('\n'))}</code></pre>`;
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const lv = Math.min(4, h[1].length);
      html += `<h${lv}>${inlineMd(h[2])}</h${lv}>`;
      i += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      html += `<blockquote>${renderMd(buf.join('\n'))}</blockquote>`;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      let t = `<table><thead><tr>${cells(line).map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        t += `<tr>${cells(lines[i]).map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`;
        i += 1;
      }
      html += `${t}</tbody></table>`;
      continue;
    }
    if (LIST_RE.test(line)) {
      const r = parseList(lines, i);
      html += r.html;
      i = r.next;
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !(buf.length && isBlockStart(lines[i]))) buf.push(lines[i++]);
    html += `<p>${buf.map(inlineMd).join('<br>')}</p>`;
  }
  return html;
}

const captureUrlCache = new Map();
function loadCaptureThumb(imgEl, relPath) {
  const cached = captureUrlCache.get(relPath);
  if (cached) {
    imgEl.src = cached;
    return;
  }
  apiBytes('/api/capture', { image: relPath })
    .then((bytes) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      captureUrlCache.set(relPath, url);
      imgEl.src = url;
    })
    .catch(() => imgEl.remove());
}

function qaCard(it) {
  const card = el('div', `card${it.id === S.activeId ? ' active' : ''}`);
  card.dataset.id = it.id;
  const head = el('div', 'card-head');
  head.append(el('span', 'label', '❓ Q&A'), el('span', '', `· Page ${it.page}`), el('span', 'grow'), el('span', '', hm(it.created_at)));
  card.append(head);
  card.append(el('div', 'qa-question', it.question || ''));
  if (it.image) {
    const shot = el('img', 'qa-shot');
    shot.alt = 'Captured region';
    shot.title = 'Jump to page';
    shot.addEventListener('click', () => goToItem(it));
    loadCaptureThumb(shot, it.image);
    card.append(shot);
  }
  if (it.quote) {
    const q = el('div', 'card-quote c-blue muted', it.quote);
    q.title = 'Jump to passage';
    q.addEventListener('click', () => goToItem(it));
    card.append(q);
  }
  const status = it.answer_status || 'pending';
  if (status === 'done' && it.answer) {
    const ans = el('div', 'qa-answer md');
    ans.innerHTML = renderMd(it.answer);
    card.append(ans);
    if (it.answer.length > 700) {
      ans.classList.add('collapsed');
      const more = actionBtn('Show more', () => {
        ans.classList.toggle('collapsed');
        more.textContent = ans.classList.contains('collapsed') ? 'Show more' : 'Show less';
      });
      card.append(more);
    }
  } else if (status === 'error') {
    card.append(el('div', 'qa-wait', '⚠️ Could not sync answer; check conversation'));
  } else if (status === 'untracked') {
    card.append(el('div', 'qa-wait', 'See conversation for answer'));
  } else {
    card.append(el('div', 'qa-wait', '⏳ Waiting for agent answer… (auto-saves here)'));
  }
  const actions = el('div', 'card-actions');
  actions.append(actionBtn('Jump', () => goToItem(it)));
  if (it.answer) actions.append(actionBtn('Copy Answer', () => copyText(it.answer)));
  actions.append(actionBtn('Follow up', () => {
    setQuote({ page: it.page, quote: it.quote || it.question, prefix: '', suffix: '', rects: it.rects || [] });
    openComposer();
  }));
  actions.append(actionBtn('Delete', () => deleteItems([it.id])));
  card.append(actions);
  return card;
}

function renderToc(body) {
  if (S.outline === null) {
    body.append(el('div', 'drawer-empty', 'Loading table of contents…'));
    return;
  }
  if (!S.outline.length) {
    body.append(el('div', 'drawer-empty', 'No built-in table of contents in this PDF'));
    return;
  }
  const walk = (items, level) => {
    for (const item of items) {
      const b = el('button', `toc-item lv${Math.min(level, 2)}`, item.title || '(Untitled)');
      b.type = 'button';
      b.style.paddingLeft = `${6 + level * 14}px`;
      b.title = item.title || '';
      b.addEventListener('click', () => {
        if (item.dest) linkService.goToDestination(item.dest);
        else if (item.url) window.open(item.url, '_blank', 'noreferrer');
      });
      body.append(b);
      if (item.items?.length && level < 4) walk(item.items, level + 1);
    }
  };
  walk(S.outline, 0);
}

function renderDrawer(focusId = null) {
  if (!drawerOpen()) return;
  for (const t of document.querySelectorAll('#drawer .tab')) t.classList.toggle('active', t.dataset.tab === S.drawerTab);
  $('notes-filter').classList.toggle('hidden', S.drawerTab !== 'notes');
  for (const c of document.querySelectorAll('#notes-filter .fchip[data-filter]')) c.classList.toggle('active', c.dataset.filter === S.filter);
  const body = $('drawer-body');
  const keepScroll = body.scrollTop;
  if (body.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return; // don't clobber an edit
  body.replaceChildren();
  if (!S.doc) {
    body.append(el('div', 'drawer-empty', 'No PDF open yet'));
    return;
  }
  if (S.drawerTab === 'toc') {
    renderToc(body);
  } else if (S.drawerTab === 'qa') {
    const qa = S.items.filter((x) => x.kind === 'qa').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    if (!qa.length) body.append(el('div', 'drawer-empty', 'No Q&A yet. Select text and click "Ask", or press / to open the prompt composer — answers save here automatically.'));
    for (const it of qa) body.append(qaCard(it));
  } else {
    const list = S.items.filter((x) => x.kind !== 'qa' && (
      S.filter === 'all'
      || (S.filter === 'note' ? x.kind === 'note' : x.kind === 'highlight' && x.color === S.filter)
    ));
    const top = (it) => (it.rects?.length ? Math.min(...it.rects.map((r) => r[1])) : 2);
    list.sort((a, b) => a.page - b.page || top(a) - top(b) || String(a.created_at).localeCompare(String(b.created_at)));
    if (!list.length) {
      body.append(el('div', 'drawer-empty', S.filter === 'all'
        ? 'No notes yet. Select text and pick a color, or press H for Highlighter Pen mode.'
        : 'No notes in this category'));
    }
    let page = null;
    for (const it of list) {
      if (it.page !== page) {
        page = it.page;
        const t = el('div', 'page-group-title', `Page ${page}`);
        const p = page;
        t.addEventListener('click', () => goToPage(p));
        body.append(t);
      }
      body.append(noteCard(it));
    }
  }
  if (focusId) {
    const card = body.querySelector(`.card[data-id="${CSS.escape(focusId)}"]`);
    if (card) {
      card.classList.add('active');
      card.scrollIntoView({ block: 'center' });
    }
  } else {
    body.scrollTop = keepScroll;
  }
}

async function exportNotes(open) {
  if (!S.doc) return;
  try {
    const r = await api('/api/export', { doc: S.doc.id, open });
    if (open === 'typora') toast(r.typora ? 'Opened notes in Typora' : 'Typora not found; opened in default app');
  } catch (err) {
    toast(err.message);
  }
}

$('btn-export').addEventListener('click', () => exportNotes('typora'));
$('btn-export-finder').addEventListener('click', () => exportNotes('finder'));

// ---------------------------------------------------------------------------
// composer: ask the agent
// ---------------------------------------------------------------------------

const chatInput = $('chat-input');

function autoresize() {
  chatInput.style.height = 'auto';
  chatInput.style.height = `${Math.min(140, chatInput.scrollHeight)}px`;
  $('chat-send').disabled = !S.doc || (!chatInput.value.trim() && !S.capture);
}

function setQuote(q) {
  S.quote = q && String(q.quote || '').trim() ? q : null;
  const bar = $('quote-bar');
  if (S.quote) {
    $('quote-preview').textContent = `Page ${S.quote.page}: "${S.quote.quote}"`;
    bar.classList.remove('hidden');
  } else {
    $('quote-preview').textContent = '';
    bar.classList.add('hidden');
  }
  reportState();
}

function setCapture(cap) {
  S.capture = cap && cap.dataUrl ? cap : null;
  const bar = $('shot-bar');
  const btn = $('btn-capture');
  if (S.capture) {
    $('shot-thumb').src = S.capture.dataUrl;
    $('shot-meta').textContent = S.capture.label || `Visible region · Page ${S.capture.page}`;
    bar.classList.remove('hidden');
    btn.classList.add('active');
    btn.title = 'Recapture visible region';
  } else {
    $('shot-thumb').removeAttribute('src');
    $('shot-meta').textContent = '';
    bar.classList.add('hidden');
    btn.classList.remove('active');
    btn.title = 'Capture visible region into prompt';
  }
  autoresize();
}

/** Render the visible (or cropped) slice of PDF page canvases into a clean PNG data URL. */
async function capturePdfRegion(cropRect = null) {
  if (!S.pdf) return null;
  const cr = container.getBoundingClientRect();
  const target = cropRect ? {
    left: Math.max(cr.left, cropRect.left),
    top: Math.max(cr.top, cropRect.top),
    right: Math.min(cr.right, cropRect.right),
    bottom: Math.min(cr.bottom, cropRect.bottom),
  } : { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom };
  if (target.right - target.left < 8 || target.bottom - target.top < 8) return null;

  const collectHits = () => {
    const list = [];
    for (const pageDiv of container.querySelectorAll('.page')) {
      const pr = pageDiv.getBoundingClientRect();
      const ix0 = Math.max(target.left, pr.left);
      const iy0 = Math.max(target.top, pr.top);
      const ix1 = Math.min(target.right, pr.right);
      const iy1 = Math.min(target.bottom, pr.bottom);
      if (ix1 - ix0 < 2 || iy1 - iy0 < 2) continue;
      const canvas = pageDiv.querySelector('.canvasWrapper canvas') || pageDiv.querySelector('canvas');
      list.push({
        page: Number(pageDiv.dataset.pageNumber) || S.page,
        pr,
        canvas,
        ix0,
        iy0,
        ix1,
        iy1,
        area: (ix1 - ix0) * (iy1 - iy0),
      });
    }
    return list;
  };

  let hits = collectHits();
  if (hits.length && hits.some((h) => !h.canvas || !h.canvas.width)) {
    pdfViewer.forceRendering();
    for (let i = 0; i < 10; i += 1) {
      await new Promise((r) => setTimeout(r, 60));
      hits = collectHits();
      if (hits.every((h) => h.canvas && h.canvas.width)) break;
    }
  }
  hits = hits.filter((h) => h.canvas && h.canvas.width && h.canvas.height);
  if (!hits.length) return null;

  const bx0 = Math.min(...hits.map((h) => h.ix0));
  const by0 = Math.min(...hits.map((h) => h.iy0));
  const bx1 = Math.max(...hits.map((h) => h.ix1));
  const by1 = Math.max(...hits.map((h) => h.iy1));
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  if (bw < 4 || bh < 4) return null;

  const maxDpr = Math.max(...hits.map((h) => h.canvas.width / Math.max(1, h.pr.width)), window.devicePixelRatio || 2);
  const scale = Math.min(Math.min(2.5, Math.max(1.5, maxDpr)), 1600 / Math.max(bw, bh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(bw * scale));
  out.height = Math.max(1, Math.round(bh * scale));
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#f3f4f6';
  ctx.fillRect(0, 0, out.width, out.height);

  for (const h of hits) {
    const sx = ((h.ix0 - h.pr.left) / h.pr.width) * h.canvas.width;
    const sy = ((h.iy0 - h.pr.top) / h.pr.height) * h.canvas.height;
    const sw = ((h.ix1 - h.ix0) / h.pr.width) * h.canvas.width;
    const sh = ((h.iy1 - h.iy0) / h.pr.height) * h.canvas.height;
    const dx = (h.ix0 - bx0) * scale;
    const dy = (h.iy0 - by0) * scale;
    const dw = (h.ix1 - h.ix0) * scale;
    const dh = (h.iy1 - h.iy0) * scale;
    ctx.drawImage(h.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  const main = [...hits].sort((a, b) => b.area - a.area)[0];
  const pages = [...new Set(hits.map((h) => h.page))].sort((a, b) => a - b);
  const pageText = pages.length > 1 ? `Pages ${pages[0]}–${pages[pages.length - 1]}` : `Page ${main.page}`;
  const rects = cropRect ? [[
    Math.round(clamp((main.ix0 - main.pr.left) / main.pr.width, 0, 1) * 10000) / 10000,
    Math.round(clamp((main.iy0 - main.pr.top) / main.pr.height, 0, 1) * 10000) / 10000,
    Math.round(clamp((main.ix1 - main.ix0) / main.pr.width, 0, 1) * 10000) / 10000,
    Math.round(clamp((main.iy1 - main.iy0) / main.pr.height, 0, 1) * 10000) / 10000,
  ]] : [];
  return {
    page: main.page,
    rects,
    label: `${cropRect ? 'Cropped region' : 'Visible region'} · ${pageText}`,
    dataUrl: out.toDataURL('image/png'),
  };
}

let cropOrigin = null;
function startCropCapture() {
  if (!S.pdf) return;
  S.cropping = true;
  $('composer').classList.add('hidden');
  $('crop-box').classList.add('hidden');
  $('crop-overlay').classList.remove('hidden');
}

function stopCropCapture(restoreComposer = true) {
  if (!S.cropping) return;
  S.cropping = false;
  cropOrigin = null;
  $('crop-overlay').classList.add('hidden');
  $('crop-box').classList.add('hidden');
  if (restoreComposer && S.doc) openComposer();
}

const cropOverlay = $('crop-overlay');
const cropBox = $('crop-box');
cropOverlay.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  cropOverlay.setPointerCapture(e.pointerId);
  const st = $('stage').getBoundingClientRect();
  cropOrigin = { x: e.clientX, y: e.clientY, st };
  cropBox.style.cssText = `left:${e.clientX - st.left}px;top:${e.clientY - st.top}px;width:0;height:0`;
  cropBox.classList.remove('hidden');
});
cropOverlay.addEventListener('pointermove', (e) => {
  if (!cropOrigin) return;
  const { x, y, st } = cropOrigin;
  const x0 = Math.min(x, e.clientX) - st.left;
  const y0 = Math.min(y, e.clientY) - st.top;
  const w = Math.abs(e.clientX - x);
  const h = Math.abs(e.clientY - y);
  cropBox.style.cssText = `left:${x0}px;top:${y0}px;width:${w}px;height:${h}px`;
});
cropOverlay.addEventListener('pointerup', async (e) => {
  if (!cropOrigin) return;
  const { x, y } = cropOrigin;
  const rect = { left: Math.min(x, e.clientX), top: Math.min(y, e.clientY), right: Math.max(x, e.clientX), bottom: Math.max(y, e.clientY) };
  stopCropCapture(false);
  if (rect.right - rect.left >= 12 && rect.bottom - rect.top >= 12) {
    const cap = await capturePdfRegion(rect);
    if (cap) setCapture(cap);
    else toast('Selected area is outside the page');
  }
  openComposer();
});

async function ask(question, quote, capture = null) {
  if (!S.doc) {
    toast('Open a PDF first');
    return false;
  }
  const { pdf, doc } = S;
  const q = quote || null;
  const hostCanSend = Boolean(
    (S.cid && window.sidecar?.agent?.sendMessage) || window.sidecar?.agent?.startConversation,
  );
  let r;
  try {
    r = await api('/api/qa/create', {
      doc: S.doc.id,
      page: q?.page || capture?.page || S.page || 1,
      quote: q?.quote || '',
      prefix: q?.prefix || '',
      suffix: q?.suffix || '',
      rects: q?.rects?.length ? q.rects : (capture?.rects || []),
      image: capture?.dataUrl || '',
      question,
      cid: S.cid,
      standalone: !hostCanSend,
    });
  } catch (err) {
    toast(`Failed to record question: ${err.message}`);
    return false;
  }
  if (S.pdf === pdf) {
    upsertLocal(r.item);
    if (r.sig) S.sig = r.sig;
    afterItemsChanged();
  }
  if (!hostCanSend) {
    try {
      await navigator.clipboard.writeText(r.message);
      toast('Question saved & copied! Paste (⌘V) into Claude Desktop or DeepSeek Harness', 4500);
    } catch {
      toast('Question queued! Ask your agent in Claude Desktop or DeepSeek Harness to answer it', 4500);
    }
    return true;
  }
  try {
    if (S.cid && window.sidecar?.agent?.sendMessage) {
      await window.sidecar.agent.sendMessage(r.message, S.cid);
    } else if (window.sidecar?.agent?.startConversation) {
      await window.sidecar.agent.startConversation(r.message, `PDF: ${doc.name}`);
    }
  } catch (err) {
    try {
      if (S.pdf === pdf) await removeItem(r.item.id);
      else await api('/api/annot/delete', { doc: doc.id, id: r.item.id });
    } catch {}
    if (S.pdf === pdf) afterItemsChanged();
    toast(`Send failed: ${err.message}`);
    return false;
  }
  toast(S.cid ? 'Sent to chat — answer will auto-save to Q&A' : 'Started new conversation');
  return true;
}

function composerOpen() {
  return !$('composer').classList.contains('hidden');
}

function openComposer() {
  if (!S.doc) {
    toast('Open a PDF first');
    return;
  }
  hideSelToolbar();
  $('composer').classList.remove('hidden');
  document.body.classList.add('composer-open');
  autoresize();
  chatInput.focus();
  setTimeout(() => chatInput.focus(), 0);
}

/** Hides the composer; the draft, quote and capture stay for next time. */
function closeComposer() {
  $('composer').classList.add('hidden');
  document.body.classList.remove('composer-open');
  if (document.activeElement === chatInput) chatInput.blur();
  container.focus({ preventScroll: true });
}

async function submitComposer() {
  const rawText = chatInput.value.trim();
  if ((!rawText && !S.capture) || !S.doc) return;
  const text = rawText || 'Please explain what is shown in this captured region.';
  const quote = S.quote;
  const capture = S.capture;
  chatInput.value = '';
  setQuote(null);
  setCapture(null);
  autoresize();
  const pdf = S.pdf;
  const ok = await ask(text, quote, capture);
  if (S.pdf !== pdf) return;
  if (ok) {
    closeComposer();
  } else {
    chatInput.value = rawText;
    setQuote(quote);
    setCapture(capture);
    autoresize();
  }
}

chatInput.addEventListener('input', autoresize);
chatInput.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitComposer();
  }
});
$('chat-send').addEventListener('click', submitComposer);
$('btn-capture').addEventListener('click', async () => {
  if (!S.doc) return toast('Open a PDF first');
  const cap = await capturePdfRegion(null);
  if (!cap) return toast('No rendered PDF page in view');
  setCapture(cap);
  chatInput.focus();
});
$('shot-crop').addEventListener('click', startCropCapture);
$('shot-clear').addEventListener('click', () => {
  setCapture(null);
  chatInput.focus();
});
$('quote-clear').addEventListener('click', () => {
  setQuote(null);
  chatInput.focus();
});
$('ask-fab').addEventListener('click', () => (composerOpen() ? closeComposer() : openComposer()));
document.addEventListener('pointerdown', (e) => {
  if (!composerOpen() || S.cropping || e.target.closest?.('#composer, #ask-fab, #sel-toolbar, #hl-popover, #drawer, #crop-overlay')) return;
  if (!chatInput.value.trim() && !S.quote && !S.capture) closeComposer();
}, true);

// ---------------------------------------------------------------------------
// toolbar controls, find, keyboard
// ---------------------------------------------------------------------------

$('btn-prev').addEventListener('click', () => S.pdf && pdfViewer.previousPage());
$('btn-next').addEventListener('click', () => S.pdf && pdfViewer.nextPage());
$('btn-zoom-in').addEventListener('click', () => zoomBy(1.15));
$('btn-zoom-out').addEventListener('click', () => zoomBy(1 / 1.15));
$('btn-zoom-mode').addEventListener('click', () => setZoomMode(S.zoomMode === 'page-width' ? 'page-fit' : 'page-width'));

const pageInput = $('page-input');
pageInput.addEventListener('focus', () => pageInput.select());
pageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    goToPage(parseInt(pageInput.value, 10));
    pageInput.blur();
  } else if (e.key === 'Escape') {
    pageInput.blur();
  }
});
pageInput.addEventListener('blur', () => updatePageUI());

function openFind() {
  if (!S.pdf) return;
  showBar();
  $('findbar').classList.remove('hidden');
  const i = $('find-input');
  i.focus();
  i.select();
}

function closeFind() {
  $('findbar').classList.add('hidden');
  $('find-count').textContent = '';
  eventBus.dispatch('findbarclose', { source: window });
  container.focus({ preventScroll: true });
}

function dispatchFind(type, findPrevious = false) {
  const query = $('find-input').value;
  if (!query.trim()) {
    $('find-count').textContent = '';
    eventBus.dispatch('findbarclose', { source: window });
    return;
  }
  eventBus.dispatch('find', {
    source: window,
    type,
    query,
    caseSensitive: false,
    entireWord: false,
    highlightAll: true,
    findPrevious,
    matchDiacritics: false,
  });
}

function showFindCount(mc) {
  if (!mc) return;
  $('find-count').textContent = mc.total ? `${mc.current || 0}/${mc.total}` : '';
}

$('btn-find').addEventListener('click', () => ($('findbar').classList.contains('hidden') ? openFind() : closeFind()));
$('find-input').addEventListener('input', debounce(() => dispatchFind(''), 220));
$('find-input').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    dispatchFind('again', e.shiftKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
$('find-prev').addEventListener('click', () => dispatchFind('again', true));
$('find-next').addEventListener('click', () => dispatchFind('again', false));
$('find-close').addEventListener('click', closeFind);
eventBus.on('updatefindmatchescount', ({ matchesCount }) => showFindCount(matchesCount));
eventBus.on('updatefindcontrolstate', ({ state, matchesCount }) => {
  if (state === pdfjsViewer.FindState.NOT_FOUND) $('find-count').textContent = '0 results';
  else showFindCount(matchesCount);
});

function closeTopmost() {
  if (!$('modal').classList.contains('hidden')) return false;
  if (S.cropping) {
    stopCropCapture(true);
    return true;
  }
  if (!$('hl-popover').classList.contains('hidden')) {
    closePopover(true);
    return true;
  }
  if (!$('page-note').classList.contains('hidden')) {
    closePageNote();
    return true;
  }
  if (!$('sel-toolbar').classList.contains('hidden')) {
    hideSelToolbar();
    window.getSelection()?.removeAllRanges();
    return true;
  }
  if (!$('library-menu').classList.contains('hidden') || !$('more-menu').classList.contains('hidden')) {
    closeFloating();
    return true;
  }
  if (composerOpen()) {
    closeComposer();
    return true;
  }
  if (!$('findbar').classList.contains('hidden')) {
    closeFind();
    return true;
  }
  if (drawerOpen()) {
    closeDrawer();
    return true;
  }
  if (S.pen) {
    setPen(false);
    toast('Highlighter pen OFF');
    return true;
  }
  return false;
}

window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const key = (e.key || '').toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  const inField = Boolean(e.target?.closest?.('input, textarea, [contenteditable]'));
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  if (mod && !e.altKey && !e.shiftKey && key === 'e') {
    stop();
    if (S.pen) {
      setPen(false);
      toast('Highlighter pen OFF');
    }
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && key === 'f') {
    stop();
    openFind();
    return;
  }
  if (mod && !e.altKey && (key === '=' || key === '+')) {
    stop();
    zoomBy(1.15);
    return;
  }
  if (mod && !e.altKey && key === '-') {
    stop();
    zoomBy(1 / 1.15);
    return;
  }
  if (mod && !e.altKey && key === '0') {
    stop();
    setZoomMode('page-width');
    return;
  }
  if (mod && !e.altKey && key === 'z' && !inField) {
    stop();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (e.key === 'Escape') {
    if (closeTopmost()) stop();
    return;
  }
  if (inField || mod || e.altKey || !S.pdf) return;
  if (e.key === 'ArrowLeft') {
    stop();
    pdfViewer.previousPage();
  } else if (e.key === 'ArrowRight') {
    stop();
    pdfViewer.nextPage();
  } else if (key === 'h') {
    stop();
    togglePen();
  } else if (e.key === '/') {
    stop();
    openComposer();
  } else if (key === 'n') {
    stop();
    openPageNote();
  }
}, true);

// ---------------------------------------------------------------------------
// drag & drop
// ---------------------------------------------------------------------------

const stage = $('stage');
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].some((t) => t === 'Files' || t === 'text/uri-list');

stage.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  $('drop-overlay').classList.remove('hidden');
});
stage.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
stage.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop-overlay').classList.add('hidden');
});
stage.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop-overlay').classList.add('hidden');
  const uris = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/).map((s) => s.trim());
  const fileUri = uris.find((u) => /^file:\/\//i.test(u) && /\.pdf$/i.test(u));
  try {
    if (fileUri) {
      await openPath(decodeURIComponent(new URL(fileUri).pathname));
      return;
    }
    const f = [...(e.dataTransfer.files || [])].find((x) => /\.pdf$/i.test(x.name) || x.type === 'application/pdf');
    if (!f) return toast('Only PDF files are supported');
    if (f.size > 300 * 1024 * 1024) return toast('File too large (over 300 MB)');
    showLoading(`Importing ${f.name}…`);
    const data = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).replace(/^data:[^,]*,/, ''));
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(f);
    });
    const r = await api('/api/upload', { name: f.name, data });
    hideLoading();
    toast('Saved a copy to Imported PDFs');
    await openDoc(r.doc);
  } catch (err) {
    hideLoading();
    toast(`Failed to open: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// state for the MCP tools + polling
// ---------------------------------------------------------------------------

let stateTimer = 0;
let lastSelection = null;
function reportState() {
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && selectionInViewer()) {
      const node = sel.getRangeAt(0).startContainer;
      const pageDiv = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.('.page');
      lastSelection = {
        page: Number(pageDiv?.dataset.pageNumber) || S.page,
        text: cleanQuote(sel.toString()),
        at: new Date().toISOString(),
      };
    } else if (sel && sel.isCollapsed && document.hasFocus()) {
      lastSelection = null;
    }
    api('/api/state', {
      cid: S.cid,
      doc: S.doc?.id || '',
      page: S.page,
      visible: S.pdf ? visiblePages() : [],
      selection: lastSelection,
      quote: S.quote ? { page: S.quote.page, text: S.quote.quote } : null,
    }).catch(() => {});
  }, 350);
}

async function handleOpenRequest(req) {
  if (!req?.doc) return;
  if (req.doc.missing) return toast(`File not found: ${req.doc.path}`);
  await openDoc(req.doc, { page: req.page || 0 });
}

let bootUi = '';
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const { pdf, sig } = S;
    const r = await api('/api/poll', { doc: S.doc?.id || '', sig });
    if (r.uiVersion) {
      if (!bootUi) bootUi = r.uiVersion;
      else if (r.uiVersion !== bootUi && !chatInput.value.trim() && !S.popId) {
        location.reload();
        return;
      }
    }
    if (r.openRequest && r.openRequest.seq > S.openSeq) {
      S.openSeq = r.openRequest.seq;
      await handleOpenRequest(r.openRequest);
    }
    if (S.pdf !== pdf || S.sig !== sig) return;
    if (S.doc && r.items && r.sig !== S.sig) {
      const wasPending = new Set(S.items.filter((x) => x.kind === 'qa' && x.answer_status === 'pending').map((x) => x.id));
      S.items = r.items;
      S.sig = r.sig;
      afterItemsChanged();
      const answered = S.items.filter((x) => wasPending.has(x.id) && x.answer_status === 'done');
      if (answered.length) toast(`Saved answer to Q&A: ${answered[0].question.slice(0, 28)}`);
    }
  } catch {
    // backend restarting — try again next tick
  } finally {
    polling = false;
  }
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

async function boot() {
  loadPrefs();
  setColor(S.color);
  document.body.classList.toggle('night-pages', S.night);
  updateDocUI();
  try {
    await loadLibrary();
  } catch {}
  const file = params.get('file');
  const docParam = params.get('doc');
  const pageParam = parseInt(params.get('page') || '0', 10) || 0;
  try {
    const r = await api('/api/poll', {});
    const req = r.openRequest;
    S.openSeq = req?.seq || 0;
    bootUi = r.uiVersion || '';
    if (req && !file && !docParam && Date.now() - req.seq < 10000) await handleOpenRequest(req);
  } catch {}
  try {
    if (!S.doc && file) await openPath(file, pageParam);
    else if (!S.doc && docParam) await openDocById(docParam, pageParam);
  } catch (err) {
    toast(`Failed to open: ${err.message}`);
  }
  if (!S.doc) {
    const last = S.library.find((d) => !d.missing);
    if (last) {
      try {
        await openDocById(last.id);
      } catch {
        showEmpty();
      }
    } else {
      showEmpty();
    }
  }
  setInterval(poll, 1500);
}

boot().catch((err) => {
  globalThis.__pdfReaderReport?.('error', `boot: ${err?.message || err}`, err?.stack);
  hideLoading();
  toast(`Startup error: ${err?.message || err}`, 6000);
  if (!S.doc) showEmpty();
});
