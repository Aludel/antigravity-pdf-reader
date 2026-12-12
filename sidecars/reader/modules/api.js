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
  if (!res.ok) {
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
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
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
  remove: (doc, id) => apiPost('/api/tray/remove', { doc, id }),
  clear: (doc, onlySelected = false) => apiPost('/api/tray/clear', { doc, only_selected: onlySelected }),
  handoff: (doc, prompt = '', trayIds = undefined) => apiPost('/api/tray/handoff', {
    doc,
    prompt,
    ...(Array.isArray(trayIds) ? { tray_ids: trayIds } : {}),
  }),
};

export const aiApi = {
  config: () => apiPost('/api/ai/config', {}),
  annotate: (doc, payload) => apiPost('/api/ai/annotate', { doc, ...payload }),
  taskStatus: (params) => apiPost('/api/ai/task-status', params),
  taskCancel: (id) => apiPost('/api/ai/task-cancel', { id }),
};

export const notesMyApi = {
  read: (doc) => apiPost('/api/notes/my/read', { doc }),
  write: (doc, myNotes, baseVersion, expectedDraftVersion) => apiPost('/api/notes/my/write', {
    doc,
    my_notes: myNotes,
    base_my_notes_version: baseVersion,
    expected_draft_version: expectedDraftVersion,
  }),
  confirm: (doc, expectedDraftVersion, expectedMergedMdHash) => apiPost('/api/notes/my/confirm', {
    doc,
    expected_draft_version: expectedDraftVersion,
    expected_merged_md_hash: expectedMergedMdHash,
  }),
};
