/*
 * Gateway API client for Capture Tray, Agent Annotation, and My Notes Sync.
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
    ...(path === '/api/reader-orca' && { mode: 'same-origin', redirect: 'error', cache: 'no-store' }),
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
    const error = new Error((data && data.error) || `${path} → HTTP ${res.status}`);
    if (res.ok && data?.transaction_rejected === true) error.transactionRejected = true;
    throw error;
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
  list: ({ id, fp }) => apiPost('/api/tray/list', { doc: id, fp }),
  add: ({ id, fp }, payload) => apiPost('/api/tray/add', { ...payload, doc: id, fp }),
  update: ({ id, fp }, itemId, patch) => apiPost('/api/tray/update', { ...patch, doc: id, fp, id: itemId }),
  remove: ({ id, fp }, itemId, expectedSig) => apiPost('/api/tray/remove', {
    doc: id, fp, id: itemId, expected_sig: expectedSig,
  }),
  clear: ({ id, fp }, onlySelected, expectedSig) => apiPost('/api/tray/clear', {
    doc: id, fp, only_selected: onlySelected, expected_sig: expectedSig,
  }),
  handoff: ({ id, fp }, prompt, trayIds, expectedSig, requestToken) => apiPost('/api/tray/handoff', {
    doc: id, fp, expected_sig: expectedSig, request_token: requestToken, prompt, tray_ids: trayIds,
  }),
};

export const aiApi = {
  config: () => apiPost('/api/ai/config', {}),
  annotate: (doc, payload) => apiPost('/api/ai/annotate', { doc, ...payload }),
  taskStatus: (doc, params = {}) => apiPost('/api/ai/task-status', { doc, ...params }),
  taskCancel: (doc, id) => apiPost('/api/ai/task-cancel', { doc, id }),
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
