/*
 * Top Multi-Capture Tray (`#capture-tray`).
 * Sits directly below `#topbar` (height 0 when empty, compact 56px bar when populated, zero topbar jitter).
 */

import { on, emit } from './bus.js';
import { M1State, setTray, setTrayPrompt, tr } from './state.js';
import { apiPost, trayApi, fetchCaptureObjectUrl } from './api.js';

const thumbCache = new Map();
let initialized = false;
let busy = false;
let launching = false;
let manualCopyCurrent = null;

function getBridge() {
  return window.__pdfReaderBridge || null;
}

function toast(msg) {
  const b = getBridge();
  if (b && typeof b.toast === 'function') b.toast(msg);
}

export async function copyChatPrompt(text, current, success) {
  if (!current()) return;
  let copied = false;
  try {
    const b = getBridge();
    if (b?.copyText) copied = await b.copyText(text, true);
    else {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {}
  if (!current()) return;
  if (copied) return toast(success);
  const dialog = document.getElementById('prompt-copy');
  const field = document.getElementById('prompt-copy-text');
  document.getElementById('prompt-copy-title').textContent = tr(
    'Copy these instructions into your chat', '请手动复制以下指令到对话中',
  );
  document.getElementById('prompt-copy-close').textContent = tr('Close', '关闭');
  manualCopyCurrent = current;
  field.value = text;
  if (!dialog.open) dialog.showModal();
  field.select();
}

function revokeUnusedThumbs(items) {
  const keep = new Set(items.map((it) => it.image_rel).filter(Boolean));
  for (const [rel, url] of thumbCache.entries()) {
    if (!keep.has(rel)) {
      try { URL.revokeObjectURL(url); } catch {}
      thumbCache.delete(rel);
    }
  }
}

async function ensureThumbUrl(imageRel) {
  if (!imageRel) return '';
  if (thumbCache.has(imageRel)) return thumbCache.get(imageRel);
  const url = await fetchCaptureObjectUrl(imageRel);
  thumbCache.set(imageRel, url);
  return url;
}

function openPreviewModal(item) {
  const modal = document.getElementById('tray-preview-modal');
  const title = document.getElementById('tray-preview-title');
  const img = document.getElementById('tray-preview-img');
  const quote = document.getElementById('tray-preview-quote');
  if (!modal) return;
  if (title) {
    title.textContent = tr(
      `Page ${item.page} · ${item.kind === 'area' ? 'Area Capture' : 'Text Excerpt'}`,
      `第 ${item.page} 页 · ${item.kind === 'area' ? '区域截图' : '文本摘录'}`,
    );
  }
  if (img) {
    if (item.image_rel) {
      img.classList.remove('hidden');
      ensureThumbUrl(item.image_rel).then((u) => { if (u) img.src = u; }).catch(() => {});
    } else {
      img.classList.add('hidden');
      img.removeAttribute('src');
    }
  }
  if (quote) {
    if (item.quote) {
      quote.classList.remove('hidden');
      quote.textContent = item.quote;
    } else {
      quote.classList.add('hidden');
      quote.textContent = '';
    }
  }
  modal.classList.remove('hidden');
}

function closePreviewModal() {
  const modal = document.getElementById('tray-preview-modal');
  if (modal) modal.classList.add('hidden');
}

function currentChat() {
  const host = window.sidecar;
  return typeof host?.agent?.sendMessage === 'function' && typeof host.conversationId === 'string'
    ? host.conversationId.trim() : '';
}

export function renderTray() {
  const root = document.getElementById('capture-tray');
  const listEl = document.getElementById('tray-cards');
  const promptInput = document.getElementById('tray-prompt');
  const btnChat = document.getElementById('tray-send-chat');
  const btnAi = document.getElementById('tray-ai-note');
  const btnDirect = document.getElementById('tray-direct');
  const btnClear = document.getElementById('tray-clear');
  const clearSelected = document.getElementById('tray-clear-selected');
  if (!root || !listEl) return;

  const items = M1State.trayItems;
  const renderedSig = M1State.traySig;
  const renderedDoc = M1State.doc?.id;
  revokeUnusedThumbs(items);

  if (!items.length) {
    root.classList.add('tray-empty');
    document.body.classList.remove('tray-open');
    listEl.replaceChildren();
    return;
  }

  root.classList.remove('tray-empty');
  document.body.classList.add('tray-open');

  const selectedItems = items.filter((it) => it.selected !== false);
  const selectedCount = selectedItems.length;
  const imgCount = selectedItems.filter((it) => Boolean(it.image_rel)).length;

  listEl.replaceChildren();
  for (const item of items) {
    const card = document.createElement('div');
    card.className = `tray-card${item.selected === false ? ' unselected' : ''}`;
    card.dataset.id = item.id;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'tray-cb';
    cb.disabled = launching || busy;
    cb.checked = item.selected !== false;
    cb.title = tr('Include in submission', '勾选参与发送');
    cb.addEventListener('change', async () => {
      const docId = M1State.doc ? M1State.doc.id : '';
      if (!docId || docId !== renderedDoc || busy || launching) return;
      const selected = cb.checked;
      busy = true;
      renderTray();
      try {
        const res = await trayApi.update(docId, item.id, { selected, expected_sig: renderedSig });
        if (!M1State.doc || M1State.doc.id !== docId) return;
        setTray(res.items, res.sig);
      } catch (err) {
        await recoverTray(docId, err);
      } finally {
        busy = false;
        renderTray();
      }
    });

    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'tray-thumb';
    thumb.title = tr('Click to preview', '点击预览大图');
    thumb.addEventListener('click', () => openPreviewModal(item));

    if (item.image_rel) {
      const img = document.createElement('img');
      img.alt = `p.${item.page}`;
      thumb.appendChild(img);
      ensureThumbUrl(item.image_rel).then((u) => { if (u) img.src = u; }).catch(() => {});
    } else {
      const txt = document.createElement('span');
      txt.className = 'tray-thumb-text';
      txt.textContent = (item.quote || 'Text').slice(0, 26);
      thumb.appendChild(txt);
    }

    const pg = document.createElement('span');
    pg.className = 'tray-pg';
    pg.textContent = `p.${item.page}`;
    thumb.appendChild(pg);

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'tray-rm';
    rm.disabled = launching || busy;
    rm.textContent = '×';
    rm.title = tr('Remove', '移除');
    rm.addEventListener('click', async (e) => {
      e.stopPropagation();
      const docId = M1State.doc ? M1State.doc.id : '';
      if (!docId || docId !== renderedDoc || busy || launching) return;
      busy = true;
      renderTray();
      try {
        const res = await trayApi.remove(docId, item.id, renderedSig);
        if (!M1State.doc || M1State.doc.id !== docId) return;
        setTray(res.items, res.sig);
      } catch (err) {
        await recoverTray(docId, err);
      } finally {
        busy = false;
        renderTray();
      }
    });

    card.appendChild(cb);
    card.appendChild(thumb);
    card.appendChild(rm);
    listEl.appendChild(card);
  }

  if (promptInput) {
    promptInput.placeholder = tr('Ask about selected captures…', '对已选截图提问或写批注要求…');
    if (promptInput.value !== M1State.trayPrompt) promptInput.value = M1State.trayPrompt;
  }

  const native = document.getElementById('tray-native');
  if (native) {
    native.classList.toggle('hidden', !M1State.aiConfig.nativeDraft || !currentChat() || !imgCount);
    native.disabled = launching || busy || imgCount > 8;
    native.textContent = tr(`Attach PNG (${imgCount})`, `挂到输入框 (${imgCount})`);
    native.title = tr('Paste only checked images into the unsent draft', '仅粘贴勾选的图片，不发送');
  }
  const copy = document.getElementById('tray-copy-chat');
  if (copy) {
    copy.disabled = launching || busy || !selectedCount;
    copy.textContent = tr(`Copy question (${selectedCount})`, `复制提问指令 (${selectedCount})`);
    copy.title = tr('Paste into a host with PDF Reader MCP. Expires in 24 hours.', '粘贴到支持 PDF Reader MCP 的对话中，24 小时有效。');
  }
  if (btnChat) {
    btnChat.classList.toggle('hidden', !currentChat());
    btnChat.title = tr('Confirm the destination before sharing via MCP.', '核对目标对话后通过 MCP 分享。');
    btnChat.disabled = launching || busy || selectedCount === 0;
    btnChat.textContent = tr(`Send to current chat (${selectedCount})`, `发到当前对话 (${selectedCount})`);
  }

  if (btnAi) {
    btnAi.disabled = launching || busy || selectedCount === 0;
    btnAi.textContent = tr('MCP Note', '宿主批注');
    btnAi.title = tr('Queue for the current AI host', '提交给当前宿主处理');
  }
  if (btnDirect) {
    const { directAvailable, recipient, model } = M1State.aiConfig;
    btnDirect.classList.toggle('hidden', !directAvailable);
    btnDirect.disabled = !directAvailable || launching || busy || !selectedCount;
    btnDirect.textContent = tr(`Send to ${recipient} · ${imgCount} images`, `直连 ${recipient} · ${imgCount} 张图`);
    btnDirect.title = tr(
      `Send document name, question and selected items to ${recipient} (${model})`,
      `向 ${recipient}（${model}）发送文档名、问题和勾选的内容`,
    );
  }

  if (clearSelected) {
    clearSelected.classList.toggle('hidden', !selectedCount || selectedCount === items.length);
    clearSelected.disabled = launching || busy;
    clearSelected.textContent = tr('Clear selected', '清除已选');
  }
  if (btnClear) {
    btnClear.disabled = launching || busy;
    btnClear.title = tr('Clear tray', '清空托盘');
  }
}

async function recoverTray(docId, error) {
  if (M1State.doc?.id !== docId) return;
  const message = error.message || String(error);
  toast(message);
  const refreshed = await refreshTray(docId);
  if (!refreshed && M1State.doc?.id === docId) {
    toast(message + ' ' + tr(
      'Tray refresh failed. Reload before retrying.',
      '托盘刷新失败，请重新加载后再试。',
    ));
  }
}

export async function refreshTray(docId) {
  if (!docId) {
    setTray([], '0:0');
    return true;
  }
  try {
    const res = await trayApi.list(docId);
    if (M1State.doc && M1State.doc.id === docId) {
      if (typeof res.tray_prompt === 'string' && !M1State.trayPrompt && res.tray_prompt) {
        setTrayPrompt(res.tray_prompt);
      }
      setTray(res.items || [], res.sig || '0:0');
    }
    return true;
  } catch {
    return false;
  }
}

export async function addToTray(payload) {
  const docId = M1State.doc ? M1State.doc.id : '';
  if (!docId) return null;
  try {
    const res = await trayApi.add(docId, payload);
    if (M1State.doc && M1State.doc.id === docId) {
      setTray(res.items || [], res.sig || '0:0');
    }
    toast(tr('Added to capture tray', '已加入截图托盘'));
    return res.item || null;
  } catch (err) {
    toast(err.message || String(err));
    return null;
  }
}

function confirmHandoff(conversation, count, native = false) {
  const dialog = document.getElementById('handoff-review');
  const label = conversation ? tr('Send', '发送') : tr('Copy', '复制');
  document.getElementById('handoff-title').textContent = tr(
    `${label} question with ${count} selected items?`, `确认${label}问题和 ${count} 项所选材料？`,
  );
  document.getElementById('handoff-target').textContent = conversation
    ? tr(`Current conversation: ${conversation}`, `当前对话：${conversation}`)
    : tr('Destination: clipboard', '目标：剪贴板');
  document.getElementById('handoff-warning').textContent = tr(
    'Anyone with this token and access to your PDF Reader MCP can read the selected material for 24 hours.',
    '持有此令牌且能访问本机 PDF Reader MCP 的人，可在 24 小时内读取所选材料。',
  );
  document.getElementById('handoff-cancel').textContent = tr('Cancel', '取消');
  const confirm = document.getElementById('handoff-confirm');
  const opt = document.getElementById('native-opt-in');
  const check = opt.querySelector('input');
  opt.hidden = !native;
  check.checked = false;
  confirm.disabled = native;
  check.onchange = () => { confirm.disabled = !check.checked; };
  confirm.textContent = native ? tr('Paste images', '粘贴图片') : label;
  if (native) {
    document.getElementById('handoff-title').textContent = tr(
      `Attach ${count} PNGs to the Antigravity draft?`, `将 ${count} 张图片挂到 Antigravity 草稿？`);
    document.getElementById('handoff-warning').textContent = tr(
      'Only checked images. No text or automatic send. Uses macOS Accessibility and replaces the clipboard, leaving the last image. Keep this conversation in front. Check thumbnails before sending.',
      '只粘贴勾选的图片，不含问题文字，不自动发送。需要 macOS 辅助功能权限，剪贴板将被替换并保留最后一张图。请保持当前会话在前台，发送前核对缩略图。');
    opt.querySelector('span').textContent = tr('Enable for this operation only', '仅本次启用自动挂载');
  }
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm' && (!native || check.checked)), { once: true });
  });
}

async function attachImages() {
  const conversation = currentChat();
  const { id: doc, fp } = M1State.doc || {};
  const sig = M1State.traySig;
  const ids = M1State.trayItems.filter(it => it.selected !== false && it.image_rel).map(it => it.id);
  if (!conversation || !doc || !fp || !ids.length || ids.length > 8 || busy || launching || !M1State.aiConfig.nativeDraft) return;
  busy = true;
  renderTray();
  try {
    if (!await confirmHandoff(conversation, ids.length, true)) return;
    if (currentChat() !== conversation || doc !== M1State.doc?.id || fp !== M1State.doc.fp || sig !== M1State.traySig) {
      return toast(tr('Selection or conversation changed', '会话或截图选择已变化，请重试'));
    }
    toast(tr('Preparing images…', '正在准备图片，首次使用需编译本地助手…'));
    await apiPost('/api/tray/native-draft', { doc, fp, sig, conversation, ids, confirm: true });
    toast(tr(`Check for ${ids.length} images before sending. Nothing was sent.`,
      `请核对输入框中是否有 ${ids.length} 张图片。尚未发送。`));
  } catch (err) {
    toast(err.message || String(err));
  } finally {
    busy = false;
    renderTray();
  }
}

async function handleSendToChat(sendNow) {
  const conversation = currentChat();
  if (sendNow && !conversation) return renderTray();
  if (launching || busy || !M1State.doc) return;
  const selected = M1State.trayItems.filter((it) => it.selected !== false);
  if (!selected.length) return;
  const imgCount = selected.filter((it) => Boolean(it.image_rel)).length;
  if (imgCount > M1State.aiConfig.maxImages) {
    toast(tr(
      `At most ${M1State.aiConfig.maxImages} images can be sent at once (currently ${imgCount})`,
      `单次最多发送 ${M1State.aiConfig.maxImages} 张截图（当前已选 ${imgCount} 张）`,
    ));
    return;
  }
  busy = true;
  renderTray();
  try {
    const prompt = M1State.trayPrompt.trim();
    const docId = M1State.doc.id;
    const fp = M1State.doc.fp;
    const sig = M1State.traySig;
    const current = () => M1State.doc?.id === docId && M1State.doc.fp === fp &&
      M1State.traySig === sig && M1State.trayPrompt.trim() === prompt &&
      (!sendNow || currentChat() === conversation);
    const changed = () => toast(tr('Chat or selection changed. Review again.', '对话或所选材料已变化，请重新核对。'));
    if (!await confirmHandoff(sendNow ? conversation : '', selected.length)) return;
    if (!current()) return changed();
    const res = await trayApi.handoff(docId, prompt, selected.map((it) => it.id));
    const handoffId = res.handoff_id;
    if (!current()) return changed();
    if (!/^ho_[a-f0-9]{64}$/.test(handoffId)) throw new Error(tr('Missing capture reference', '未取得截图快照编号'));
    const instruction = tr(
      `Use pdf_current(handoff_id="${handoffId}") to read my ${selected.length} selected items. Answer in chat only, without saving a note.`,
      `请调用 pdf_current(handoff_id="${handoffId}") 读取我选中的 ${selected.length} 项材料，仅在对话中回答，不写入批注。`,
    );
    const hint = prompt ? `${instruction}\n\n${prompt}` : instruction;
    if (sendNow) {
      try {
        await window.sidecar.agent.sendMessage(hint, conversation);
      } catch {
        if (M1State.doc?.id === docId) toast(tr(
          'Delivery unconfirmed. Check your chat before retrying.',
          '未能确认发送结果，请先检查当前对话，避免重复发送。',
        ));
        return;
      }
      if (M1State.doc?.id === docId) toast(tr('Sent to chat. The agent can now retrieve your selection.', '已发送提问，Agent 可通过 MCP 读取所选材料。'));
      return;
    }
    await copyChatPrompt(hint, () => M1State.doc?.id === docId, tr(
      `Ready for chat (${selected.length} items) — handoff prompt copied`,
      `已生成对话快照（${selected.length} 项），提示词已复制，直接粘贴到对话即可`,
    ));
  } catch (err) {
    toast(err.message || String(err));
  } finally {
    busy = false;
    renderTray();
  }
}

function handleWriteAiNote(mode = 'mcp') {
  if (mode === 'direct' && !M1State.aiConfig.directAvailable) return;
  if (launching || busy || !M1State.doc) return;
  const selected = M1State.trayItems.filter((it) => it.selected !== false);
  if (!selected.length) return;
  const imgCount = selected.filter((it) => Boolean(it.image_rel)).length;
  if (imgCount > M1State.aiConfig.maxImages) {
    toast(tr(
      `At most ${M1State.aiConfig.maxImages} images can be sent at once (currently ${imgCount})`,
      `单次最多发送 ${M1State.aiConfig.maxImages} 张截图（当前已选 ${imgCount} 张）`,
    ));
    return;
  }
  emit('ai:start-task', {
    executionMode: mode,
    recipient: mode === 'direct' ? M1State.aiConfig.recipient : undefined,
    docId: M1State.doc.id,
    prompt: M1State.trayPrompt.trim(),
    trayIds: selected.map((it) => it.id),
    anchorPage: selected[0].page || M1State.page,
    anchorBbox: selected[0].bbox || undefined,
    anchorQuote: selected[0].quote || '',
  });
}

async function handleClearTray(onlySelected) {
  const docId = M1State.doc ? M1State.doc.id : '';
  if (launching || busy || !docId) return;
  busy = true;
  renderTray();
  try {
    const res = await trayApi.clear(docId, onlySelected, M1State.traySig);
    if (M1State.doc && M1State.doc.id === docId) {
      if (!setTray(res.items, res.sig)) return;
      if (!res.items.length) setTrayPrompt('');
      getBridge()?.reportState?.();
    }
  } catch (err) {
    await recoverTray(docId, err);
  } finally {
    busy = false;
    renderTray();
  }
}

export function initTray() {
  if (initialized) return;
  initialized = true;

  const promptInput = document.getElementById('tray-prompt');
  const btnChat = document.getElementById('tray-send-chat');
  const btnAi = document.getElementById('tray-ai-note');
  const btnDirect = document.getElementById('tray-direct');
  const btnClear = document.getElementById('tray-clear');
  const clearSelected = document.getElementById('tray-clear-selected');
  const btnPreviewClose = document.getElementById('tray-preview-close');
  const previewModal = document.getElementById('tray-preview-modal');

  if (promptInput) {
    promptInput.addEventListener('input', () => {
      setTrayPrompt(promptInput.value);
      getBridge()?.reportState?.();
    });
    promptInput.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleWriteAiNote();
      }
    });
  }
  document.getElementById('tray-native')?.addEventListener('click', attachImages);
  btnChat?.addEventListener('click', () => handleSendToChat(true));
  document.getElementById('tray-copy-chat')?.addEventListener('click', () => handleSendToChat(false));
  if (btnAi) btnAi.addEventListener('click', () => handleWriteAiNote());
  btnDirect?.addEventListener('click', () => handleWriteAiNote('direct'));
  btnClear?.addEventListener('click', () => handleClearTray(false));
  clearSelected?.addEventListener('click', () => handleClearTray(true));
  if (btnPreviewClose) btnPreviewClose.addEventListener('click', closePreviewModal);
  if (previewModal) {
    previewModal.addEventListener('click', (e) => {
      if (e.target === previewModal) closePreviewModal();
    });
  }

  const promptDialog = document.getElementById('prompt-copy');
  promptDialog?.addEventListener('close', () => {
    if (promptDialog.open) return;
    manualCopyCurrent = null;
    document.getElementById('prompt-copy-text').value = '';
  });
  on('state:active-task', () => {
    if (manualCopyCurrent && !manualCopyCurrent()) promptDialog?.close();
  });
  on('ai:launching', (value) => { launching = value; renderTray(); });
  on('state:tray', renderTray);
  on('state:lang', renderTray);
  on('state:ai-config', renderTray);
  on('state:doc', ({ doc, changed }) => {
    renderTray();
    if (changed) {
      promptDialog?.close();
      document.getElementById('handoff-review')?.close('cancel');
    }
    if (changed && doc && doc.id) refreshTray(doc.id);
  });
  on('tray:add-request', (payload) => addToTray(payload));

  renderTray();
}
