import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { READER_PROTOCOL, readJson } from './reader-runtime.mjs';

export const DOC_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function publicDoc(d) {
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

// Commands are atomically replaced and can have the same size and millisecond timestamp.
function commandSignature(path) {
  try {
    const s = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (!s) return '';
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    return '';
  }
}

export function createReaderPoll({ runDir, mode, worker, uiVersion }) {
  const suffix = `-${mode}-v${READER_PROTOCOL}.json`;
  const openFile = join(runDir, 'open_request' + suffix);
  const navFile = join(runDir, 'nav_request' + suffix);
  let lastLibSig = '';
  let currentOpen = null;
  let currentNav = null;
  const docCache = new Map();

  function cacheDoc(d) {
    if (d && d.id) docCache.set(d.id, d);
    return d || null;
  }

  async function lookupDoc(id) {
    const res = await worker.call('get_doc', { doc: id });
    return res?.doc || null;
  }

  async function getDocCached(docId, { refresh = false } = {}) {
    const id = String(docId || '').trim();
    if (!id) return null;
    if (!refresh && docCache.has(id)) return docCache.get(id);
    const doc = await lookupDoc(id);
    if (doc) cacheDoc(doc);
    else docCache.delete(id);
    return doc;
  }

  function readOpenRequest() {
    const sig = commandSignature(openFile);
    if (currentOpen?.sig === sig) return currentOpen.pending;
    const raw = sig && readJson(openFile, null);
    const id = String(raw?.doc_id || '').trim();
    if (!raw?.seq || !id) {
      currentOpen = null;
      return null;
    }
    // Share the lookup, never the previous command's value. Only the current
    // request can publish into either cache or free the slot for a retry.
    const entry = { sig };
    currentOpen = entry;
    entry.pending = lookupDoc(id).then(doc => {
      if (entry !== currentOpen) return null;
      if (!doc || commandSignature(openFile) !== sig) {
        if (!doc) docCache.delete(id);
        currentOpen = null;
        return null;
      }
      cacheDoc(doc);
      return { seq: Number(raw.seq), page: Number(raw.page) || 0, doc: publicDoc(doc) };
    }).catch(err => {
      if (entry === currentOpen) currentOpen = null;
      throw err;
    });
    return entry.pending;
  }

  function readNavRequest() {
    const sig = commandSignature(navFile);
    if (currentNav?.sig === sig) return currentNav.value;
    const raw = sig && readJson(navFile, null);
    if (!raw?.seq) {
      currentNav = null;
      return null;
    }
    const value = {
      seq: Number(raw.seq),
      doc_id: String(raw.doc_id || ''),
      page: Number(raw.page) || 0,
      quote: String(raw.quote || ''),
      bbox: Array.isArray(raw.bbox) && raw.bbox.length === 4 ? raw.bbox.map(Number) : null,
      spotlight: raw.spotlight !== false,
      at: String(raw.at || ''),
    };
    currentNav = { sig, value };
    return value;
  }

  async function poll(d) {
    const docId = String(d.doc || '').trim();
    const open = readOpenRequest();
    const out = {
      ok: true,
      openRequest: await open,
      navRequest: readNavRequest(),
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
    // The host can replace or clear a command even if no other tab polls.
    // Recheck only outgoing commands after the last await. Leave newer entries
    // untouched so the next poll can deliver them.
    if (out.openRequest && (open !== currentOpen?.pending || currentOpen.sig !== commandSignature(openFile))) {
      out.openRequest = null;
    }
    if (out.navRequest && (out.navRequest !== currentNav?.value || currentNav.sig !== commandSignature(navFile))) {
      out.navRequest = null;
    }
    return out;
  }

  return { poll, cacheDoc, getDocCached, forgetDoc: id => docCache.delete(id) };
}
