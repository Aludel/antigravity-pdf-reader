// Older panes still write the whole legacy object. Never write to it here.
const LEGACY_READER_PREFS = 'pdf-reader-prefs';
const READER_PREF_PREFIX = LEGACY_READER_PREFS + ':v2:';
const READER_PREF_IMPORT = READER_PREF_PREFIX + 'import:';
const ZOOM_PREFS = READER_PREF_PREFIX + 'zoom:';
const ZOOM_PRESETS = ['page-width', 'page-fit'];
export const COLORS = ['yellow', 'red', 'green', 'blue'];

function browserStorage() {
  // Some embedded panes throw even when reading the localStorage property.
  try { return globalThis.localStorage; } catch { return null; }
}

export function createReaderPreferences({
  api, language, onChange, onWriteError, storage = browserStorage(), restoreTimeout = 2000,
}) {
  const defaults = {
    color: 'yellow',
    defaultZoom: 'page-width',
    lang: (language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en',
    night: false,
    autoHideBar: false,
    showNativeAnnots: false,
    linkPreviews: true,
    knowledgeEnabled: true,
  };

  function readLocal(key) {
    try { return storage?.getItem(key); }
    catch { return undefined; }
  }

  function parseLocal(text) {
    try { return JSON.parse(text); }
    catch { return undefined; }
  }

  function readLocalJson(key) {
    return parseLocal(readLocal(key));
  }

  function writeLocalJson(key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch { return false; }
  }

  function legacyReaderPrefs() {
    const prefs = readLocalJson(LEGACY_READER_PREFS);
    return prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
  }

  function validReaderPref(key, value) {
    if (key === 'color') return COLORS.includes(value);
    if (key === 'defaultZoom') return ZOOM_PRESETS.includes(value);
    if (key === 'lang') return value === 'en' || value === 'zh';
    return typeof defaults[key] === 'boolean' && typeof value === 'boolean';
  }

  function readReaderPref(key, legacy, explicit) {
    if (validReaderPref(key, explicit)) return explicit;
    const imported = readLocalJson(READER_PREF_IMPORT + key);
    if (validReaderPref(key, imported)) return imported;
    const prior = key === 'defaultZoom' && !validReaderPref(key, legacy.defaultZoom) ? legacy.zoomMode : legacy[key];
    if (!validReaderPref(key, prior)) return defaults[key];
    // Import into a separate fallback key. An in-flight migration from a stale
    // tab can never overwrite an independent field explicitly saved by the user.
    writeLocalJson(READER_PREF_IMPORT + key, prior);
    return prior;
  }

  // Each pane starts from its own cache. Send only actual choices to the
  // library, never the default implied by this device's locale.
  const initial = {};
  const snapshot = {};
  const seed = {};
  const keys = Object.keys(defaults);
  const legacy = legacyReaderPrefs();
  for (const key of keys) {
    // Compare the stored text, including malformed data. Parsing the same
    // invalid object twice would make it look like a concurrent edit.
    snapshot[key] = readLocal(READER_PREF_PREFIX + key);
    const explicit = parseLocal(snapshot[key]);
    initial[key] = readReaderPref(key, legacy, explicit);
    if (validReaderPref(key, explicit) || validReaderPref(key, readLocalJson(READER_PREF_IMPORT + key))) {
      seed[key] = initial[key];
    }
  }

  // Explicit choices win, even if the value was changed back or the browser
  // denied storage. Check the cache too, in case a peer's event is still queued.
  const changed = new Set();
  const writes = new Map();
  let lastRevision = 0;

  async function restore() {
    let timer;
    const read = api('/api/preferences', { seed }).then(({ preferences }) => {
      for (const key of keys) {
        const value = preferences?.[key];
        if (!validReaderPref(key, value) || changed.has(key)) continue;
        if (readLocal(READER_PREF_PREFIX + key) !== snapshot[key]) continue;
        writeLocalJson(READER_PREF_PREFIX + key, value);
        onChange(key, value);
      }
    }, () => {}); // Older gateways have no library preferences endpoint.
    // Let document loading proceed after the deadline. Keep listening for
    // library choices that have not been superseded in this pane.
    try {
      await Promise.race([read, new Promise(resolve => { timer = setTimeout(resolve, restoreTimeout); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  function handleStorage(event) {
    if (!storage || event.storageArea !== storage || !event.key?.startsWith(READER_PREF_PREFIX)) return;
    const imported = event.key.startsWith(READER_PREF_IMPORT);
    const key = event.key.slice((imported ? READER_PREF_IMPORT : READER_PREF_PREFIX).length);
    if (!keys.includes(key)) return;
    if (!imported) changed.add(key);
    // A queued event may carry an older value than the current cache.
    onChange(key, readReaderPref(key, legacyReaderPrefs(), readLocalJson(READER_PREF_PREFIX + key)));
  }

  function save(key, value) {
    if (!validReaderPref(key, value)) return false;
    changed.add(key);
    writeLocalJson(READER_PREF_PREFIX + key, value);
    // Stamp the action before transport. Do not queue a user choice behind
    // a stalled request on a host that cannot abort it.
    const revision = Math.max(lastRevision + 1, Math.round((performance.timeOrigin + performance.now()) * 1000));
    lastRevision = revision;
    let timer;
    const write = Promise.race([
      api('/api/preferences', { key, value, revision }, { keepalive: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timeout')), 5000); }),
    ]).catch(() => {
      if (writes.get(key) === write) onWriteError(key);
    }).finally(() => {
      clearTimeout(timer);
      if (writes.get(key) === write) writes.delete(key);
    });
    writes.set(key, write);
    return true;
  }

  function validDocZoom(value) {
    if (value?.mode === 'custom' && Number.isFinite(value.scale) && value.scale >= 0.1 && value.scale <= 10) {
      return { mode: value.mode, scale: value.scale };
    }
    if (ZOOM_PRESETS.includes(value?.mode)) return { mode: value.mode };
    return null;
  }

  // Zoom records are immutable: cleanup can remove an old version without
  // erasing a concurrent write to that document. Retain the last 60 PDFs,
  // and use a bounded in-memory fallback in views where storage is blocked.
  const MAX_DOC_ZOOM = 60;
  const temporaryDocZoom = new Map();
  let zoomCleanup = null;

  function zoomEntries() {
    const entries = new Map();
    try {
      for (let i = 0, size = storage.length; i < size; i += 1) {
        const key = storage.key(i);
        if (!key?.startsWith(ZOOM_PREFS)) continue;
        const [id, generation] = key.slice(ZOOM_PREFS.length).split(':');
        const version = Number(generation);
        if (!id || !generation || !Number.isSafeInteger(version) || version < 0) continue;
        entries.set(key, { key, id, version });
      }
    } catch {}
    return [...entries.values()].sort((a, b) => b.version - a.version || b.key.localeCompare(a.key));
  }

  function scheduleZoomCleanup() {
    if (zoomCleanup !== null) return;
    zoomCleanup = setTimeout(() => {
      zoomCleanup = null;
      const retained = new Set();
      for (const entry of zoomEntries()) {
        if (retained.has(entry.id) || retained.size >= MAX_DOC_ZOOM) {
          try { storage.removeItem(entry.key); } catch {}
        } else {
          retained.add(entry.id);
        }
      }
    }, 0);
  }

  function loadDocZoom(docId) {
    if (temporaryDocZoom.has(docId)) return temporaryDocZoom.get(docId);
    const id = encodeURIComponent(docId);
    for (const entry of zoomEntries()) {
      if (entry.id !== id) continue;
      const zoom = validDocZoom(readLocalJson(entry.key));
      if (zoom) return zoom;
    }
    const prior = validDocZoom(legacyReaderPrefs().docZoom?.[docId]);
    // Version 0 is only an import; it cannot beat an explicit zoom change.
    if (prior && writeLocalJson(ZOOM_PREFS + id + ':0', prior)) scheduleZoomCleanup();
    return prior;
  }

  function saveDocZoom(docId, value) {
    const zoom = validDocZoom(value);
    if (!zoom) return;
    // Same-document writes may tie only if truly concurrent; the suffix
    // keeps their records distinct and gives readers a deterministic winner.
    const version = (zoomEntries()[0]?.version || 0) + 1;
    const key = ZOOM_PREFS + encodeURIComponent(docId) + ':' + version + ':' + Math.random().toString(36).slice(2);
    temporaryDocZoom.delete(docId);
    if (writeLocalJson(key, zoom)) {
      scheduleZoomCleanup();
    } else {
      temporaryDocZoom.set(docId, zoom);
      if (temporaryDocZoom.size > MAX_DOC_ZOOM) temporaryDocZoom.delete(temporaryDocZoom.keys().next().value);
    }
  }

  return {
    initial, restore, save, handleStorage, loadDocZoom, saveDocZoom,
    flush: () => Promise.all(writes.values()),
  };
}
