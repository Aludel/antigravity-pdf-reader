/*
 * Claude-style breathing dot & AI annotation task lifecycle controller.
 * Polls `/api/ai/task-status` every 300ms while an active task is running,
 * supports cancel, timeout/error retry, `document_changed` answer recovery,
 * and completion spotlight jump + drawer refresh.
 */

import { on, emit } from './bus.js';
import { M1State, setActiveTask, setAiConfig, tr } from './state.js';
import { aiApi } from './api.js';
import { copyChatPrompt } from './tray.js';
import { renderMdMathInto } from './md-math.js';
import { mountAgentBeacon, resolveAgentBrand } from './agent-beacon.js';

let initialized = false;
let pollTimer = null;
let generation = 0;
let launching = false;
const uncertain = new Map();
let lastProgress = 0;
const POLL_MS = 300;
let lastLaunchPayload = null;

const TERMINAL_STATUSES = new Set(['done', 'error', 'cancelled', 'expired', 'document_changed']);

function getBridge() {
  return window.__pdfReaderBridge || null;
}

function toast(msg) {
  const b = getBridge();
  if (b && typeof b.toast === 'function') b.toast(msg);
}

function isDocumentChangedTask(task) {
  return Boolean(task && (
    task.status === 'document_changed'
    || (task.status === 'error' && task.error_msg === 'document_changed')
  ));
}

function stageLabel(task) {
  if (!task) return '';
  if (task.stalled && task.execution_mode === 'mcp') return tr('Waiting for host chat', '等待宿主对话处理');
  if (task.stalled) return tr('No progress. Cancel to retry.', '暂无进展，可取消后重试');
  if (isDocumentChangedTask(task)) return tr('Source PDF changed — answer preserved', '源 PDF 已变更，回答已保留');
  const st = task.status;
  if (st === 'queued') {
    return task.execution_mode === 'mcp'
      ? tr('Queued for chat AI (call pdf_current)…', '已入队等待对话 AI 处理…')
      : tr('Preparing context…', '正在准备上下文…');
  }
  if (st === 'thinking') return tr('Understanding context…', '正在理解上下文…');
  if (st === 'streaming') return tr('Reasoning & drafting note…', '正在推导与组织回答…');
  if (st === 'anchoring' || st === 'writing') return tr('Writing PDF annotation…', '正在写入 PDF 批注…');
  if (task.error_msg === 'task_expired') return tr('Task expired. Submit a new selection.', '任务已过期，请重新选择并提交。');
  if (st === 'error') return tr(`AI note failed: ${task.error_msg || 'error'}`, `AI 批注失败：${task.error_msg || '未知错误'}`);
  if (st === 'expired') return tr('AI task timed out', 'AI 任务已超时');
  if (st === 'cancelled') return tr('Cancelled', '已取消');
  if (st === 'done') return tr('AI note written', 'AI 批注已写入');
  return st || '';
}

function stopPolling() {
  ++generation;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function openRecoveryModal(task) {
  const modal = document.getElementById('ai-recovery-modal');
  const title = document.getElementById('ai-recovery-title');
  const body = document.getElementById('ai-recovery-body');
  const copyBtn = document.getElementById('ai-recovery-copy');
  if (!modal) return;
  if (title) {
    title.textContent = tr(
      'Source PDF Changed — AI Answer Preserved',
      '源 PDF 已变更 — AI 回答已保留',
    );
  }
  const text = String(task.result_text || '').trim();
  if (body) {
    if (text) {
      renderMdMathInto(body, text);
    } else {
      const p = document.createElement('p');
      p.textContent = tr('(Empty response)', '（无文本内容）');
      body.replaceChildren(p);
    }
  }
  if (copyBtn) {
    copyBtn.onclick = async () => {
      const bridge = getBridge();
      if (bridge?.copyText) return bridge.copyText(text);
      try {
        await navigator.clipboard.writeText(text);
        toast(tr('Answer copied', '已复制回答'));
      } catch {
        toast(tr('Select the answer to copy it manually.', '请选中回答手动复制。'));
      }
    };
  }
  modal.classList.remove('hidden');
}

function closeRecoveryModal() {
  const modal = document.getElementById('ai-recovery-modal');
  if (modal) modal.classList.add('hidden');
}

function isQueuedMcp(task) {
  return task?.execution_mode === 'mcp' && task.status === 'queued'
    && task.doc_id === M1State.doc?.id && task.id === M1State.activeTask?.id;
}

function copyTaskInstructions(task) {
  if (!isQueuedMcp(task)) return;
  const hint = tr(
    `Please read the pending PDF annotation with pdf_current(task_id="${task.id}") and write the answer with pdf_add_note(comment=..., source_task_id="${task.id}").`,
    `请调用 pdf_current(task_id="${task.id}") 读取待处理的 PDF 批注任务，并用 pdf_add_note(comment=..., source_task_id="${task.id}") 写回批注。`,
  );
  return copyChatPrompt(hint, () => isQueuedMcp(M1State.activeTask) && M1State.activeTask.id === task.id,
    tr('Instructions copied. Paste into a connected ChatGPT or agent chat.', '指令已复制，请粘贴到已连接的 ChatGPT 或宿主对话中。'));
}

export function renderAiPill() {
  const pill = document.getElementById('ai-status-pill');
  const dot = document.getElementById('ai-status-dot');
  const text = document.getElementById('ai-status-text');
  const btnRetry = document.getElementById('ai-status-retry');
  const btnCancel = document.getElementById('ai-status-cancel');
  if (!pill) return;

  const task = M1State.activeTask;
  const copy = document.getElementById('ai-status-copy');
  if (copy) {
    copy.classList.toggle('hidden', !isQueuedMcp(task));
    copy.textContent = tr('Copy instructions', '复制指令');
  }
  const preview = document.getElementById('ai-preview');
  if (preview) {
    const partial = task?.partial_text || '';
    preview.classList.add('md');
    preview.classList.toggle('hidden', !partial);
    if (preview.dataset.rawPartial !== partial) {
      const follow = preview.scrollTop + preview.clientHeight >= preview.scrollHeight - 6;
      preview.dataset.rawPartial = partial;
      if (partial) renderMdMathInto(preview, partial);
      else preview.replaceChildren();
      if (follow) preview.scrollTop = preview.scrollHeight;
    }
  }
  const brand = resolveAgentBrand(task, M1State.aiConfig);
  getBridge()?.showTaskAnchor?.(task && !TERMINAL_STATUSES.has(task.status) ? task : null, stageLabel(task), brand);
  if (!task || task.status === 'done' || task.status === 'cancelled') {
    pill.classList.add('hidden');
    delete pill.dataset.agent;
    return;
  }

  pill.classList.remove('hidden');
  const isError = task.stalled || task.status === 'error' || task.status === 'expired' || isDocumentChangedTask(task);
  pill.classList.toggle('is-error', isError);
  pill.dataset.agent = brand.id;
  if (dot) {
    if (typeof document !== 'undefined' && typeof document.createElementNS === 'function') {
      mountAgentBeacon(dot, brand, { breathing: !isError, error: isError, size: 15 });
    } else {
      dot.classList.toggle('breathing', !isError);
    }
  }
  if (text) text.textContent = stageLabel(task);

  if (btnRetry) {
    btnRetry.classList.toggle('hidden', !isError || task.stalled || isDocumentChangedTask(task)
      || task.error_msg === 'task_expired' || lastLaunchPayload?.taskId !== task.id);
    btnRetry.textContent = lastLaunchPayload?.recipient
      ? tr(`Retry via ${lastLaunchPayload.recipient}`, `重试直连 ${lastLaunchPayload.recipient}`)
      : tr('Retry', '重试');
  }
  if (btnCancel) {
    btnCancel.title = TERMINAL_STATUSES.has(task.status) ? tr('Dismiss', '关闭') : tr('Cancel AI task', '取消 AI 任务');
  }
}

async function handleTaskTerminal(task) {
  stopPolling();
  const b = getBridge();
  if (task.status === 'done') {
    setActiveTask(null);
    toast(tr('AI note added to PDF', 'AI 批注已写入 PDF'));
    if (b && typeof b.refreshItems === 'function') {
      await b.refreshItems().catch(() => {});
    }
    if (M1State.doc?.id !== task.doc_id || M1State.activeTask) return;
    const noteId = task.result_note_id || task.result_annotation_id;
    if (noteId && b && typeof b.focusAnnotation === 'function') {
      b.focusAnnotation(noteId, task.anchor_page);
    } else if (task.anchor_page && b && typeof b.goToPage === 'function') {
      b.goToPage(task.anchor_page);
    }
    return;
  }
  if (isDocumentChangedTask(task)) {
    setActiveTask(task);
    openRecoveryModal(task);
    return;
  }
  if (task.status === 'cancelled') {
    setActiveTask(null);
    toast(tr('AI task cancelled', 'AI 任务已取消'));
    return;
  }
  setActiveTask(task);
}

function schedulePoll(docId, taskId, delayMs = POLL_MS, errCount = 0) {
  stopPolling();
  const ticket = generation;
  const current = () => generation === ticket && M1State.doc?.id === docId && M1State.activeTask?.id === taskId;
  if (!current()) return;
  pollTimer = setTimeout(async () => {
    if (!current()) return;
    try {
      const { task, partial_text = '' } = await aiApi.taskStatus(docId, { id: taskId });
      if (!current()) return;
      if (!task) return setActiveTask(null);
      if (TERMINAL_STATUSES.has(task.status)) return handleTaskTerminal(task);
      const previous = M1State.activeTask;
      const progressed = previous.lease_expires_at !== task.lease_expires_at
        || previous.status !== task.status || (previous.partial_text || '') !== partial_text;
      if (progressed) lastProgress = Date.now();
      const stalled = Date.now() - lastProgress >= 90000;
      if (progressed || Boolean(previous.stalled) !== stalled) {
        setActiveTask({
          provider: previous.provider,
          model: previous.model,
          recipient: previous.recipient,
          ...task,
          stalled,
          partial_text,
        });
      }
      schedulePoll(docId, taskId, stalled ? 3000 : POLL_MS);
    } catch {
      if (!current()) return;
      if (errCount === 4) setActiveTask({ ...M1State.activeTask, stalled: true });
      schedulePoll(docId, taskId, Math.min(10000, 1500 * (2 ** errCount)), errCount + 1);
    }
  }, delayMs);
}

export async function startAiAnnotationTask(payload) {
  if (!payload?.docId || payload.docId !== M1State.doc?.id) return;
  const docId = payload.docId;
  if (launching || (M1State.activeTask && !TERMINAL_STATUSES.has(M1State.activeTask.status))) {
    toast(tr('An annotation is already in progress', '已有批注任务正在处理'));
    return;
  }
  launching = true;
  emit('ai:launching', true);
  try {
    const request = {
      fp: M1State.doc?.fp,
      retry_of: payload.taskId,
      execution_mode: payload.executionMode || 'mcp',
      recipient: payload.recipient,
      prompt: payload.prompt || '',
      ...(Array.isArray(payload.trayIds) ? { tray_ids: payload.trayIds } : {}),
      anchor_page: payload.anchorPage || 0,
      ...(payload.anchorBbox ? { anchor_bbox: payload.anchorBbox } : {}),
      anchor_quote: payload.anchorQuote || '',
    };
    // Keep the same key if the server accepted the request but its reply was lost.
    const identity = JSON.stringify([docId, request]);
    const key = uncertain.get(identity) || crypto.getRandomValues(new Uint32Array(4)).join('_');
    uncertain.set(identity, key);
    if (uncertain.size > 64) uncertain.delete(uncertain.keys().next().value);
    const res = await aiApi.annotate(docId, { ...request, idempotency_key: key });
    if (res.task?.id) uncertain.delete(identity);
    if (!M1State.doc || M1State.doc.id !== docId) return;
    const task = res.task ? {
      ...res.task,
      ...(res.provider ? { provider: res.provider } : {}),
      ...(res.model ? { model: res.model } : {}),
      ...(payload.recipient ? { recipient: payload.recipient } : {}),
    } : null;
    if (!task) throw new Error('Failed to create AI task');
    lastLaunchPayload = { ...payload, taskId: task.id };
    lastProgress = Date.now();
    // A replay may already have completed while the first response was lost.
    if (TERMINAL_STATUSES.has(task.status)) return handleTaskTerminal(task);
    setActiveTask(task);
    schedulePoll(docId, task.id);
    // Clipboard permission prompts must not block the tray or cancellation.
    if (isQueuedMcp(task)) void copyTaskInstructions(task).catch(err => toast(err.message));
  } catch (err) {
    toast(err.message || String(err));
  } finally {
    launching = false;
    emit('ai:launching', false);
  }
}

async function handleCancelOrDismiss() {
  const task = M1State.activeTask;
  const docId = M1State.doc ? M1State.doc.id : '';
  if (!task) return;
  if (TERMINAL_STATUSES.has(task.status)) {
    setActiveTask(null);
    return;
  }
  stopPolling();
  const current = () => M1State.doc?.id === docId && M1State.activeTask?.id === task.id;
  try {
    const result = await aiApi.taskCancel(docId, task.id);
    if (!current()) return;
    if (!TERMINAL_STATUSES.has(result.task?.status)) throw new Error(tr('Cancellation not confirmed', '未能确认取消'));
    await handleTaskTerminal(result.task);
  } catch (err) {
    if (!current()) return;
    toast(err.message || String(err));
    schedulePoll(docId, task.id);
  }
}

export async function loadAiConfig() {
  try {
    const res = await aiApi.config();
    if (res && res.ok) setAiConfig(res);
  } catch {}
}

export function syncActiveTasksFromPoll(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || !M1State.doc) return;
  const docId = M1State.doc.id;
  const current = M1State.activeTask;
  if (!launching && (!current || TERMINAL_STATUSES.has(current.status))) {
    const first = tasks.find((t) => t && t.id && t.doc_id === docId && !TERMINAL_STATUSES.has(t.status));
    if (first) {
      setActiveTask(first);
      lastProgress = Date.now();
      schedulePoll(docId, first.id);
    }
  }
}

export function initAiAnnot() {
  if (initialized) return;
  initialized = true;

  const btnCancel = document.getElementById('ai-status-cancel');
  const btnRetry = document.getElementById('ai-status-retry');
  const btnRecClose = document.getElementById('ai-recovery-close');
  const recModal = document.getElementById('ai-recovery-modal');

  document.getElementById('ai-status-copy')?.addEventListener('click', () => copyTaskInstructions(M1State.activeTask));
  if (btnCancel) btnCancel.addEventListener('click', handleCancelOrDismiss);
  if (btnRetry) {
    btnRetry.addEventListener('click', () => {
      if (lastLaunchPayload) startAiAnnotationTask(lastLaunchPayload);
    });
  }
  if (btnRecClose) btnRecClose.addEventListener('click', closeRecoveryModal);
  if (recModal) {
    recModal.addEventListener('click', (e) => {
      if (e.target === recModal) closeRecoveryModal();
    });
  }

  on('state:active-task', renderAiPill);
  on('state:ai-config', renderAiPill);
  on('state:lang', renderAiPill);
  on('state:doc', ({ changed }) => {
    if (changed) {
      lastLaunchPayload = null;
      stopPolling();
      closeRecoveryModal();
    }
    renderAiPill();
  });
  on('ai:start-task', (payload) => startAiAnnotationTask(payload));

  loadAiConfig();
  renderAiPill();
}
