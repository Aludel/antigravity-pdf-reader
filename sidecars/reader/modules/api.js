/*
 * Gateway API client for Capture Tray, AI Annotation Dual-Channel, and My Notes Sync.
 * Uses window.sidecar.fetch when available so Antigravity pane tokens / standalone tokens work seamlessly.
 */

function rawFetch(url, opts = {}) {
  const f = window.sidecar && window.sidecar.fetch
    ? window.sidecar.fetch.bind(window.sidecar)
    : window.fetch.bind(window);
  return f(url, opts);
}

export async function apiPost(path, body = {}) {
  const res = await rawFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`${path} → HTTP ${res.status}`);
  }
  if (!res.ok || (data && data.ok === false && !data.cancelled && !data.conflict)) {
    throw new Error((data && data.error) || `${path} → HTTP ${res.status}`);
  }
  return data;
}

export async function apiBytes(path, body = {}) {
  const res = await rawFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const ct = res.headers.get('Content-Type') || '';
  if (!res.ok || ct.includes('application/json')) {
    let msg = `${path} → HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch {}
    throw new Error(msg);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function fetchCaptureObjectUrl(imageRel) {
  const bytes = await apiBytes('/api/capture', { image: imageRel });
  return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
}

export const trayApi = {
  list: (doc, selectedOnly = false) => apiPost('/api/tray/list', { doc, selected_only: selectedOnly }),
  add: (doc, payload) => apiPost('/api/tray/add', { doc, ...payload }),
  update: (doc, id, patch) => apiPost('/api/tray/update', { doc, id, ...patch }),
  remove: (doc, id, expectedSig) => apiPost('/api/tray/remove', { doc, id, expected_sig: expectedSig }),
  clear: (doc, onlySelected, expectedSig) => apiPost('/api/tray/clear', {
    doc, only_selected: onlySelected, expected_sig: expectedSig,
  }),
  handoff: (doc, prompt, trayIds, fp, requestToken) => apiPost('/api/tray/handoff', {
    doc, fp, request_token: requestToken,
    prompt,
    ...(Array.isArray(trayIds) ? { tray_ids: trayIds } : {}),
  }),
};

export const aiApi = {
  config: () => apiPost('/api/ai/config', {}),
  annotate: (doc, payload) => apiPost('/api/ai/annotate', { doc, ...payload }),
  taskStatus: (doc, params = {}) => apiPost('/api/ai/task-status', { doc, ...params }),
  taskCancel: (doc, id) => apiPost('/api/ai/task-cancel', { doc, id }),
  revokeView: (doc, fp, readerViewId) => apiPost('/api/ai/revoke-view', {
    doc, fp, reader_view_id: readerViewId,
  }),
};

export const notesMyApi = {
  prepare: (doc) => apiPost('/api/export', { doc, format: 'markdown', open: 'none' }),
  read: (doc) => apiPost('/api/notes/my/read', { doc }),
  write: (doc, myNotes, baseVersion, expectedDraftVersion) => apiPost('/api/notes/my/write', {
    doc,
    my_notes: myNotes,
    base_my_notes_version: baseVersion,
    expected_draft_version: expectedDraftVersion,
  }),
  confirm: (doc, expectedDraftVersion, mergedText) => apiPost('/api/notes/my/confirm', {
    doc,
    expected_draft_version: expectedDraftVersion,
    merged_text: mergedText,
  }),
};
