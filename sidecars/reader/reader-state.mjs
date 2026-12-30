import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { MAX_PNG_BYTES, MAX_STORED_PNG_BYTES } from './transfers.mjs';
import {
  READER_PROTOCOL, clip, localISO, readJson, safeUnlink, writeBufferAtomic, writeJsonAtomic,
} from './reader-runtime.mjs';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CAPTURE_REL_RE = /^\.pdfnotes\/captures\/([a-z]{2,4}_[A-Za-z0-9_-]{4,80}\.png)$/;

export function decodePngDataUrl(raw, maxBytes = MAX_PNG_BYTES) {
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

export function createReaderState({ runDir, capturesDir, mode, getDocCached }) {
  const stateFile = join(runDir, `state-v${READER_PROTOCOL}.json`);
  const contextFile = join(runDir, `context_capture-v${READER_PROTOCOL}.png`);
  const readState = () => readJson(stateFile, {}) || {};

  function resolveCapturePath(rel) {
    const s = String(rel || '').trim();
    if (!s) return null;
    if (s === '__context__' || s === 'context_capture.png') {
      return contextFile;
    }
    const m = CAPTURE_REL_RE.exec(s);
    if (!m) return null;
    const abs = resolve(capturesDir, m[1]);
    const root = resolve(capturesDir);
    if (!abs.startsWith(`${root}${sep}`) && abs !== root) return null;
    return abs;
  }

  function trayPrompt(docId, fp) {
    const st = readState();
    return st.doc_id === docId && st.tray_prompt_fp === fp ? String(st.tray_prompt || '') : '';
  }

  function annotationBinding(doc, d) {
    const state = readState();
    if (state.question_flows === 2 || state.doc_id !== doc.id || state.annotation_fp !== doc.fp
        || !state.annotation_session || state.annotation_session !== d.annotation_session
        || state.conversation_id !== d.cid || !(state.annotation_until > Date.now())) {
      throw new Error('Automatic annotation context changed. Confirm the selection again.');
    }
    // A frozen tray is independent of later page/selection changes in this same session.
    return { session: state.annotation_session, conversation: state.conversation_id };
  }

  // Only a confirmed toggle changes the browser grant. Ordinary state updates
  // may renew that grant, never re-enable it. Separate tabs share this gateway.
  const ANNOTATION_LEASE_MS = 30000;
  const newRevision = () => randomBytes(16).toString('hex');
  let stateWrites = Promise.resolve();
  function annotationMode(d) {
    const state = readState();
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
      writeJsonAtomic(stateFile, state);
    }
    return { ok: true, revision: state.annotation_mode || '',
      enabled: state.question_flows !== 2 && state.annotation_enabled === true };
  }

  function annotationAnchor(state) {
    const pin = state.active_context || state.selection || {};
    return JSON.stringify([pin.kind, pin.doc_id, pin.page || state.page, pin.quote || pin.text, pin.bbox]);
  }

  function save(d) {
    // Serialize requests across tabs. A toggle bypasses this queue for immediate revocation.
    const update = stateWrites.then(() => writeReaderState(d));
    stateWrites = update.catch(() => {});
    return update;
  }

  function updateContext(input, doc, page, pdfOffset, prev) {
    if (input === null) {
      safeUnlink(contextFile);
      return null;
    }
    if (input === undefined) {
      if (prev.active_context && prev.doc_id && prev.doc_id === doc?.id) return prev.active_context;
      if (prev.active_context) safeUnlink(contextFile);
      return null;
    }
    if (!input || typeof input !== 'object') return null;
    const acPage = parseInt(input.page, 10) || page;
    const kind = input.kind === 'area' ? 'area' : 'selection';
    const bbox = Array.isArray(input.bbox) && input.bbox.length === 4
      ? input.bbox.map((v) => Math.round(Number(v) * 10000) / 10000)
      : null;

    let capturePath = '';
    if (input.image_data_url) {
      const pngBuf = decodePngDataUrl(input.image_data_url);
      if (pngBuf) {
        writeBufferAtomic(contextFile, pngBuf);
        capturePath = contextFile;
      }
    } else if (input.image) {
      const resolved = resolveCapturePath(input.image);
      if (resolved && existsSync(resolved)) {
        capturePath = resolved;
        if (resolved !== contextFile) safeUnlink(contextFile);
      }
    } else if (kind === 'area' && existsSync(contextFile)) {
      capturePath = contextFile;
    } else {
      safeUnlink(contextFile);
    }

    return {
      kind,
      doc_id: String(input.doc_id || doc?.id || ''),
      page: acPage,
      book_page: String(input.book_page || computeBookPage(acPage, pdfOffset, doc?.page_labels)),
      quote: clip(input.quote || '', 4000),
      ...(bbox ? { bbox } : {}),
      ...(capturePath ? { capture_path: capturePath } : {}),
      updated_at: String(input.updated_at || localISO()),
    };
  }

  async function writeReaderState(d) {
    const doc = d.doc ? await getDocCached(d.doc) : null;
    // Check the persisted grant *after* the asynchronous lookup, then write synchronously.
    const prev = readState();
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

    const activeContext = updateContext(d.active_context, doc, page, pdfOffset, prev);

    const trayFp = doc?.fp || '';
    const trayPrompt = !trayFp ? '' : d.tray_prompt !== undefined && d.tray_prompt_fp === trayFp
      ? clip(String(d.tray_prompt || ''), 4000)
      : (prev.doc_id === doc.id && prev.tray_prompt_fp === trayFp ? String(prev.tray_prompt || '') : '');

    const state = {
      updated_at: localISO(),
      mode,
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
        && sent + ANNOTATION_LEASE_MS > now && (mode === 'standalone' || state.conversation_id)) {
      const sameSession = prev.annotation_until > now && prev.doc_id === doc.id
        && prev.annotation_fp === doc.fp && prev.conversation_id === state.conversation_id;
      state.annotation_fp = doc.fp;
      state.annotation_until = sent + ANNOTATION_LEASE_MS;
      state.annotation_session = (sameSession && prev.annotation_session) || newRevision();
      state.annotation_revision = (sameSession && annotationAnchor(prev) === annotationAnchor(state)
        && prev.annotation_revision) || newRevision();
    }
    writeJsonAtomic(stateFile, state);
    return { ok: true, active_context: activeContext, annotation_session: state.annotation_session,
      annotation_revision: state.annotation_revision, annotation_until: state.annotation_until };
  }

  return { save, annotationMode, annotationBinding, trayPrompt, resolveCapturePath };
}
