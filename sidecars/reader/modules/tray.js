/*
 * Top Multi-Capture Tray (`#capture-tray`).
 * Collects materials for chat-only handoffs. It never creates an annotation.
 */

import { on } from './bus.js';
import { M1State, setTray, setTrayPrompt, tr } from './state.js';
import { trayApi, fetchCaptureObjectUrl } from './api.js';
import { currentChat, chatIsCurrent, questionEnter, confirmQuestionDelivery, sendQuestionToChat } from './question-delivery.js';

const thumbCache = new Map();
let initialized = false;
let busy = false;
let previewEpoch = 0;
let pendingList = null;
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
    if (b?.copyText) copied = await b.copyText(text, true, current);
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
  const preview = ++previewEpoch;
  if (title) {
    title.textContent = tr(
      `Page ${item.page} · ${item.kind === 'area' ? 'Area Capture' : 'Text Excerpt'}`,
      `第 ${item.page} 页 · ${item.kind === 'area' ? '区域截图' : '文本摘录'}`,
    );
  }
  const closeBtn = document.getElementById('tray-preview-close');
  if (closeBtn) {
    const lbl = tr('Close', '关闭');
    closeBtn.title = lbl;
    closeBtn.setAttribute('aria-label', lbl);
  }
  if (img) {
    if (item.image_rel) {
      img.classList.remove('hidden');
      img.removeAttribute('src');
      ensureThumbUrl(item.image_rel).then((u) => {
        if (preview !== previewEpoch) return;
        if (u) img.src = u;
        else img.classList.add('hidden');
      }).catch(() => {
        if (preview === previewEpoch) img.classList.add('hidden');
      });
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
  ++previewEpoch;
  document.getElementById('tray-preview-modal')?.classList.add('hidden');
  document.getElementById('tray-preview-img')?.removeAttribute('src');
}

export function renderChatAction() {
  const button = document.getElementById('tray-send-chat');
  const selected = M1State.trayItems.filter((it) => it.selected !== false);
  const images = selected.filter((it) => Boolean(it.image_rel)).length;
  const tooMany = images > M1State.aiConfig.maxImages;
  const chat = currentChat();
  button.disabled = busy || !selected.length || tooMany;
  const label = chat ? tr('Send to chat', '发送到对话') : tr('Copy question', '复制提问指令');
  if (button.textContent !== label) button.textContent = label;
  button.title = chat ? tr('Review the destination before sending', '核对目标对话后发送')
    : tr('Paste into a chat connected to PDF Reader MCP', '粘贴到已连接 PDF Reader MCP 的对话');
  const count = document.getElementById('tray-count');
  const countLabel = tooMany
    ? tr(`Max ${M1State.aiConfig.maxImages} images`, `最多 ${M1State.aiConfig.maxImages} 张图`)
    : tr(`${selected.length} selected`, `已选 ${selected.length} 项`);
  if (count.textContent !== countLabel) count.textContent = countLabel;
  count.classList.toggle('over-limit', tooMany);
}

export function renderTray() {
  const root = document.getElementById('capture-tray');
  const listEl = document.getElementById('tray-cards');
  const promptInput = document.getElementById('tray-prompt');
  const btnClear = document.getElementById('tray-clear');
  const clearSelected = document.getElementById('tray-clear-selected');
  if (!root || !listEl) return;

  const items = M1State.trayItems;
  const renderedSig = M1State.traySig;
  const renderedDoc = M1State.doc;
  revokeUnusedThumbs(items);

  if (!items.length) {
    root.classList.add('tray-empty');
    listEl.replaceChildren();
    return;
  }

  root.classList.remove('tray-empty');

  const selectedItems = items.filter((it) => it.selected !== false);
  const selectedCount = selectedItems.length;

  const focused = document.activeElement?.closest('.tray-card');
  const focusId = focused?.dataset.id;
  const focusSelector = focused ? selectorForTrayControl(document.activeElement) : null;
  const scroll = listEl.scrollLeft;
  listEl.replaceChildren();
  for (const item of items) {
    const card = document.createElement('div');
    card.className = `tray-card${item.selected === false ? ' unselected' : ''}`;
    card.dataset.id = item.id;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'tray-cb';
    cb.disabled = busy;
    cb.checked = item.selected !== false;
    cb.title = tr(`Include material from page ${item.page}`, `勾选第 ${item.page} 页材料`);
    cb.setAttribute('aria-label', cb.title);
    cb.addEventListener('change', async () => {
      if (!renderedDoc?.fp || M1State.doc !== renderedDoc || busy) return;
      const selected = cb.checked;
      busy = true;
      renderTray();
      try {
        const res = await trayApi.update(renderedDoc, item.id, { selected, expected_sig: renderedSig });
        if (M1State.doc !== renderedDoc) return;
        setTray(res.items, res.sig);
      } catch (err) {
        await recoverTray(renderedDoc, err);
      } finally {
        busy = false;
        renderTray();
      }
    });

    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'tray-thumb';
    thumb.title = tr(`Preview page ${item.page} material`, `预览第 ${item.page} 页材料`);
    thumb.addEventListener('click', () => openPreviewModal(item));

    if (item.image_rel) {
      const img = document.createElement('img');
      img.alt = `p.${item.page}`;
      thumb.appendChild(img);
      ensureThumbUrl(item.image_rel).then((u) => {
        if (u) img.src = u;
      }).catch(() => {
        if (!img.isConnected) return;
        const fallback = document.createElement('span');
        fallback.className = 'tray-thumb-text';
        fallback.textContent = tr('Image', '截图');
        img.replaceWith(fallback);
      });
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
    rm.disabled = busy;
    rm.textContent = '×';
    rm.title = tr(`Remove page ${item.page} material`, `移除第 ${item.page} 页材料`);
    rm.setAttribute('aria-label', rm.title);
    rm.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!renderedDoc?.fp || M1State.doc !== renderedDoc || busy) return;
      busy = true;
      renderTray();
      try {
        const res = await trayApi.remove(renderedDoc, item.id, renderedSig);
        if (M1State.doc !== renderedDoc) return;
        setTray(res.items, res.sig);
      } catch (err) {
        await recoverTray(renderedDoc, err);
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

  document.getElementById('tray-heading').textContent = tr('Ask in chat', '在对话中提问');
  document.getElementById('tray-hint').textContent = tr('Answer in chat only. No annotation is created.', '只在对话中回答，不会生成批注。');
  promptInput.placeholder = tr('Ask about the selected items…', '针对所选材料提问…');
  promptInput.setAttribute('aria-label', tr('Question for chat', '对话问题'));
  if (promptInput.value !== M1State.trayPrompt) promptInput.value = M1State.trayPrompt;
  listEl.scrollLeft = scroll;
  if (focusId && focusSelector) {
    const replacement = [...listEl.children].find(card => card.dataset.id === focusId)?.querySelector(focusSelector);
    (replacement && !replacement.disabled ? replacement : promptInput).focus({ preventScroll: true });
  }
  renderChatAction();
  clearSelected.classList.toggle('hidden', !selectedCount || selectedCount === items.length);
  clearSelected.disabled = busy;
  clearSelected.textContent = tr('Remove selected', '移除已选');
  btnClear.disabled = busy;
  btnClear.title = tr('Clear all materials', '清空材料');
  btnClear.setAttribute('aria-label', btnClear.title);
}

function selectorForTrayControl(node) {
  return ['.tray-cb', '.tray-thumb', '.tray-rm'].find(selector => node.matches(selector));
}

async function recoverTray(doc, error) {
  if (M1State.doc !== doc) return;
  const message = error.message || String(error);
  toast(message);
  const refreshed = await refreshTray(doc, { afterWrite: true });
  if (!refreshed && M1State.doc === doc) {
    toast(message + ' ' + tr(
      'Collector refresh failed. Reload before retrying.',
      '多选收集栏刷新失败，请重新加载后再试。',
    ));
  }
}

export async function refreshTray(doc, { afterWrite = false } = {}) {
  if (!doc?.fp || M1State.doc !== doc) return false;
  if (!afterWrite && pendingList?.doc === doc) return pendingList.result;
  // A write conflict needs a fresh read, not a poll sent before the write.
  const pending = { doc };
  pendingList = pending;
  pending.result = readTray(pending);
  try {
    return await pending.result;
  } finally {
    if (pendingList === pending) pendingList = null;
  }
}

async function readTray(pending) {
  const { doc } = pending;
  try {
    const res = await trayApi.list(doc);
    if (M1State.doc !== doc || pendingList !== pending) return false;
    // The SQLite version tracks materials, not the edition-scoped draft.
    // A faster write may have already supplied newer items; recover the saved
    // prompt independently, but never override local input or initialize twice.
    const restorePrompt = !M1State.trayPromptReady && typeof res.tray_prompt === 'string';
    if (restorePrompt) setTrayPrompt(res.tray_prompt);
    if (!setTray(res.items || [], res.sig || '0:0') && restorePrompt) renderTray();
    return true;
  } catch {
    return false;
  }
}

export function getTrayDraftState() {
  // An opening heartbeat must not replace the edition's saved draft with
  // an empty input while the initial tray fetch is still in flight.
  return M1State.trayPromptReady && M1State.doc?.fp
    ? { tray_prompt: M1State.trayPrompt, tray_prompt_fp: M1State.doc.fp } : {};
}

export async function addToTray(payload) {
  const doc = M1State.doc;
  if (!doc?.fp) return null;
  try {
    // Establish private draft mode before creating even the first item in a
    // newly upgraded reader, including when initial state I/O is delayed.
    if (!await getBridge()?.reportState?.({ immediate: true })) {
      toast(tr('Reader not connected. Try adding the material again.', '阅读器连接未确认，请重试加入材料。'));
      return null;
    }
    if (M1State.doc !== doc) return null;
    const res = await trayApi.add(doc, payload);
    if (M1State.doc !== doc) return null;
    setTray(res.items || [], res.sig || '0:0');
    toast(tr('Added to your chat question. Not sent.', '已加入对话材料，尚未发送。'));
    return res.item || null;
  } catch (err) {
    toast(err.message || String(err));
    return null;
  }
}

function confirmHandoff(chat, count) {
  return confirmQuestionDelivery({
    title: tr(`Ask in chat · ${count} selected`, `在对话中提问 · 已选 ${count} 项`),
    target: chat ? tr(`Current conversation: ${chat.id}`, `当前对话：${chat.id}`)
      : tr('Copy, then paste into a chat connected to PDF Reader MCP.', '复制后，粘贴到已连接 PDF Reader MCP 的对话。'),
    warning: tr(
      'Answer in chat only. With this reference and access to PDF Reader MCP, someone can read the selected material for up to 24 hours.',
      '只在对话中回答，不写批注。持有此引用且能访问 PDF Reader MCP 的人，最多可在 24 小时内读取所选材料。',
    ),
    cancel: tr('Cancel', '取消'),
    confirm: chat ? tr('Send to chat', '发送到对话') : tr('Copy question', '复制提问指令'),
  });
}

let pendingHandoff;
async function handleSendToChat() {
  const chat = currentChat();
  if (busy || !M1State.doc) return;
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
    const doc = M1State.doc;
    const sig = M1State.traySig;
    const current = () => M1State.doc === doc && M1State.traySig === sig && M1State.trayPrompt.trim() === prompt && chatIsCurrent(chat);
    const changed = () => toast(tr('Chat or selection changed. Review again.', '对话或所选材料已变化，请重新核对。'));
    if (!await confirmHandoff(chat, selected.length)) return;
    if (!current()) return changed();
    const ids = selected.map(it => it.id);
    const identity = JSON.stringify([doc.id, doc.fp, sig, prompt, ids, chat?.id]);
    if (pendingHandoff?.identity !== identity) {
      const random = crypto.getRandomValues(new Uint8Array(32));
      pendingHandoff = { identity, token: 'ho_' + Array.from(random, b => b.toString(16).padStart(2, '0')).join('') };
    }
    let res;
    try {
      res = await trayApi.handoff(doc, prompt, ids, sig, pendingHandoff.token);
    } catch (err) {
      await recoverTray(doc, err);
      return;
    }
    pendingHandoff = null;
    const handoffId = res.handoff_id;
    if (!current()) return changed();
    if (['done', 'cancelled', 'error'].includes(res.task?.status)) {
      throw new Error(tr('This request is no longer active. Confirm a new selection.',
        '本次发送已失效，请重新确认选区。'));
    }
    if (!/^ho_[a-f0-9]{64}$/.test(handoffId)) throw new Error(tr('Missing capture reference', '未取得截图快照编号'));
    const instruction = tr(
      `Use pdf_current(handoff_id="${handoffId}") to read only my ${selected.length} selected items. Answer in chat only, without saving a note.`,
      `请仅调用 pdf_current(handoff_id="${handoffId}") 读取我选中的 ${selected.length} 项材料，仅在对话中回答，不写入批注。`,
    );
    const hint = prompt ? `${instruction}\n\n${prompt}` : instruction;
    if (chat) {
      const delivered = await sendQuestionToChat(chat, hint);
      if (current()) toast(delivered
        ? tr('Sent to chat. Read the answer there.', '已发送，请在对话中查看回答。')
        : tr('Delivery unconfirmed. Check your chat before retrying.', '未能确认发送结果，请先检查当前对话，避免重复发送。'));
      return;
    }
    await copyChatPrompt(hint, current, tr(
      `Ready for chat (${selected.length} items) — prompt copied`,
      `已复制提问指令（${selected.length} 项），直接粘贴到对话即可`,
    ));
  } catch (err) {
    toast(err.message || String(err));
  } finally {
    busy = false;
    renderTray();
  }
}

async function handleClearTray(onlySelected) {
  const renderedDoc = M1State.doc;
  if (busy || !renderedDoc?.fp) return;
  busy = true;
  renderTray();
  try {
    const res = await trayApi.clear(renderedDoc, onlySelected, M1State.traySig);
    if (M1State.doc === renderedDoc) {
      if (!setTray(res.items, res.sig)) return;
      if (!res.items.length) setTrayPrompt('');
      getBridge()?.reportState?.();
    }
  } catch (err) {
    await recoverTray(renderedDoc, err);
  } finally {
    busy = false;
    renderTray();
  }
}

export function initTray() {
  if (initialized) return;
  initialized = true;

  const promptInput = document.getElementById('tray-prompt');
  const btnClear = document.getElementById('tray-clear');
  const clearSelected = document.getElementById('tray-clear-selected');
  const btnPreviewClose = document.getElementById('tray-preview-close');
  const previewModal = document.getElementById('tray-preview-modal');

  if (promptInput) {
    let composing = false;
    promptInput.addEventListener('compositionstart', () => { composing = true; });
    promptInput.addEventListener('compositionend', () => { composing = false; });
    promptInput.addEventListener('input', () => {
      setTrayPrompt(promptInput.value);
      getBridge()?.reportState?.();
    });
    promptInput.addEventListener('keydown', (e) => {
      if (!questionEnter(e, composing)) return;
      e.preventDefault();
      handleSendToChat();
    });
  }
  document.getElementById('tray-send-chat')?.addEventListener('click', handleSendToChat);
  if (typeof ResizeObserver !== 'undefined') {
    const tray = document.getElementById('capture-tray');
    const shell = document.getElementById('viewer-shell');
    new ResizeObserver(() => shell.style.setProperty('--capture-tray-height', `${tray.offsetHeight}px`)).observe(tray);
  }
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
  on('state:tray', () => {
    if (manualCopyCurrent && !manualCopyCurrent()) promptDialog?.close();
    renderTray();
  });
  on('state:lang', renderTray);
  on('state:ai-config', renderTray);
  on('state:doc', ({ doc, changed }) => {
    if (changed) {
      pendingList = null;
      closePreviewModal();
      promptDialog?.close();
      document.getElementById('handoff-review')?.close('cancel');
    }
    renderTray();
    if (changed && doc) refreshTray(doc);
  });

  renderTray();
}
