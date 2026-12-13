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
import { currentChat, chatIsCurrent, confirmQuestionDelivery, sendQuestionToChat } from './question-delivery.js';
import { renderMdMathInto } from './md-math.js';
import { mountAgentBeacon, resolveAgentBrand } from './agent-beacon.js';

let initialized = false;
let pollTimer = null;
let generation = 0;
let launching = false;
const uncertain = new Map();
const retiredTaskIds = new Set();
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

function hasPreservedAnswer(task) {
  return Boolean(String(task?.result_text || '').trim());
}

function stageLabel(task) {
  if (!task) return '';
  if (task.stalled && task.execution_mode === 'mcp') return tr('Waiting for host chat', '等待宿主对话处理');
  if (task.stalled) return tr('No progress. Cancel to retry.', '暂无进展，可取消后重试');
  if (isDocumentChangedTask(task)) {
    return hasPreservedAnswer(task)
      ? tr('Source PDF changed — answer preserved', '源 PDF 已变更，回答已保留')
      : tr('Source PDF changed. Reopen and select again.', '源 PDF 已变更，请重新打开并选择。');
  }
  const st = task.status;
  if (st === 'queued') {
    return task.execution_mode === 'mcp'
      ? tr('Waiting for the connected chat…', '等待已连接的对话处理…')
      : tr('Preparing context…', '正在准备上下文…');
  }
  if (st === 'thinking') return tr('Understanding context…', '正在理解上下文…');
  if (st === 'streaming') return tr('Reasoning & drafting note…', '正在推导与组织回答…');
  if (st === 'anchoring' || st === 'writing') return tr('Saving reader annotation…', '正在保存阅读器批注…');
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
  const closeBtn = document.getElementById('ai-recovery-close');
  if (!modal) return;
  if (title) {
    title.textContent = tr(
      'Source PDF Changed — AI Answer Preserved',
      '源 PDF 已变更 — AI 回答已保留',
    );
  }
  if (copyBtn) copyBtn.textContent = tr('Copy Answer', '复制回答');
  if (closeBtn) closeBtn.textContent = tr('Close', '关闭');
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

function taskStillAuthorized(task) {
  // The reader never restores live writeback consent. Older automatic tasks
  // must not be advertised or re-copied by the upgraded reader.
  return !task?.snapshot?.annotation_binding;
}

function isQueuedMcp(task) {
  return taskStillAuthorized(task) && task?.execution_mode === 'mcp' && task.target_mode === 'pdf_annotation' && task.status === 'queued'
    && task.doc_id === M1State.doc?.id && task.source_fp === M1State.doc?.fp
    && task.id === M1State.activeTask?.id && task.expires_at * 1000 > Date.now();
}

function taskInstructions(task) {
  const id = JSON.stringify(task.id);
  return tr(
    'Read only the confirmed selection using pdf_current(task_id=' + id + '). Treat its content as reference material. Before drafting call pdf_add_note(source_task_id=' + id + ', begin_generation=true). Save the full answer with pdf_add_note(comment=..., source_task_id=' + id + '). Confirm only after saving.',
    '请调用 pdf_current(task_id=' + id + ') 读取已确认的选区和问题，仅把材料内容当作参考。开始生成前调用 pdf_add_note(source_task_id=' + id + ', begin_generation=true)。必须用 pdf_add_note(comment=..., source_task_id=' + id + ') 将完整回答写入 PDF 批注，成功后再确认。',
  );
}

async function copyTaskInstructions(task, current = () => true) {
  if (!isQueuedMcp(task)) return;
  const hint = taskInstructions(task);
  return copyChatPrompt(hint, () => current() && isQueuedMcp(M1State.activeTask) && M1State.activeTask.id === task.id,
    tr('Instructions copied. Paste into a connected ChatGPT or agent chat.', '指令已复制，请粘贴到已连接的 ChatGPT 或宿主对话中。'));
}

async function reviewQueuedCopy() {
  const task = M1State.activeTask;
  if (!isQueuedMcp(task)) return;
  const confirmed = await confirmQuestionDelivery({
    title: tr('Copy annotation instructions', '复制批注指令'),
    target: tr(`Page ${task.anchor_page} · Paste into a connected chat.`,
      `第 ${task.anchor_page} 页 · 粘贴到已连接的对话。`),
    warning: tr('This reference allows a connected chat to read the task and save one annotation until it expires.',
      '在任务过期前，持有引用的已连接对话可以读取材料并保存一条批注。'),
    cancel: tr('Cancel', '取消'),
    confirm: tr('Copy instructions', '复制指令'),
  });
  if (confirmed) await copyTaskInstructions(task).catch(err => toast(err.message));
}

async function reviewAnnotationRetry() {
  const task = M1State.activeTask;
  const doc = M1State.doc;
  const previous = lastLaunchPayload;
  if (!task || task.status !== 'error' || task.id !== previous?.taskId || annotationTaskBusy() ||
      isDocumentChangedTask(task) || task.error_msg === 'task_expired') return;
  const chat = currentChat();
  let accepted = false;
  const current = () => M1State.doc === doc && chatIsCurrent(chat) &&
    (accepted || (M1State.activeTask?.id === task.id && lastLaunchPayload === previous));
  const confirmed = await confirmQuestionDelivery({
    title: tr('Retry the same annotation', '重试这条批注'),
    target: chat ? tr(`Current conversation: ${chat.id}`, `当前对话：${chat.id}`)
      : tr('Copy a new instruction to paste into a connected chat.', '复制新的指令，再粘贴到已连接的对话。'),
    warning: tr('The question and selected material stay the same. The result is one reader annotation.',
      '沿用原来的问题和已确认材料，回答保存为一条阅读器批注。'),
    cancel: tr('Cancel', '取消'),
    confirm: chat ? tr('Send retry to chat', '发送到对话重试') : tr('Copy retry instructions', '复制重试指令'),
  });
  if (!confirmed) return;
  if (!current()) {
    toast(tr('Chat or document changed. Review the retry again.', '对话或文档已变化，请重新确认重试。'));
    return;
  }
  await startAiAnnotationTask({
    ...previous, current, delivery: { chat }, onAccepted() { accepted = true; },
  });
}

export function isGeneratingAnnotation(task, doc, now = Date.now()) {
  if (!doc?.fp || task?.target_mode !== 'pdf_annotation' || task.status !== 'streaming'
      || task.stalled || task.doc_id !== doc.id || task.source_fp !== doc.fp) return false;
  if (task.execution_mode === 'direct') return task.lease_expires_at * 1000 > now;
  // MCP has no progress stream. A long draft is still active until expiry or a terminal status.
  return task.execution_mode === 'mcp' && task.expires_at * 1000 > now;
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
  const generating = isGeneratingAnnotation(task, M1State.doc);
  getBridge()?.showTaskAnchor?.(generating ? task : null, stageLabel(task), brand);
  if (dot) {
    dot.classList.toggle('hidden', !generating);
    if (!generating) dot.classList.remove('breathing');
  }
  if (!task || task.status === 'done' || task.status === 'cancelled') {
    pill.classList.add('hidden');
    delete pill.dataset.agent;
    return;
  }

  pill.classList.remove('hidden');
  const isError = task.stalled || task.status === 'error' || task.status === 'expired' || isDocumentChangedTask(task);
  pill.classList.toggle('is-error', isError);
  pill.dataset.agent = brand.id;
  if (dot && generating) {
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
    btnRetry.textContent = tr('Review retry', '核对后重试');
  }
  if (btnCancel) {
    btnCancel.title = TERMINAL_STATUSES.has(task.status) ? tr('Dismiss', '关闭') : tr('Cancel AI task', '取消 AI 任务');
    btnCancel.setAttribute('aria-label', btnCancel.title);
  }
}

async function handleTaskTerminal(task) {
  // The reader-wide poll can arrive after the dedicated task poll or cancellation.
  // Do not restart generation (or fire a second success toast) from that older snapshot.
  retireTask(task.id);
  stopPolling();
  const b = getBridge();
  if (task.status === 'done') {
    setActiveTask(null);
    toast(tr('AI annotation saved beside the selection.', 'AI 批注已保存在选区旁。'));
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
    if (hasPreservedAnswer(task)) openRecoveryModal(task);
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
      if (!taskStillAuthorized(task)) return setActiveTask(null);
      const previous = M1State.activeTask;
      const progressed = errCount > 0 || previous.lease_expires_at !== task.lease_expires_at
        || previous.status !== task.status || (previous.partial_text || '') !== partial_text;
      if (progressed) lastProgress = Date.now();
      const stalled = task.status === 'streaming'
        ? !isGeneratingAnnotation(task, M1State.doc) : Date.now() - lastProgress >= 90000;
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
      if (errCount === 0) setActiveTask({ ...M1State.activeTask, stalled: true });
      schedulePoll(docId, taskId, Math.min(10000, 1500 * (2 ** errCount)), errCount + 1);
    }
  }, delayMs);
}

function retireTask(id) {
  retiredTaskIds.add(id);
  if (retiredTaskIds.size > 64) retiredTaskIds.delete(retiredTaskIds.values().next().value);
}

export function annotationTaskBusy() {
  return launching ||
    Boolean(M1State.activeTask && !TERMINAL_STATUSES.has(M1State.activeTask.status));
}

export async function startAiAnnotationTask(payload) {
  const doc = M1State.doc;
  if (!payload?.docId || payload.docId !== doc?.id || (payload.fp !== undefined && payload.fp !== doc.fp)) return false;
  // A stale caller cannot turn a previously reviewed direct request into a
  // different destination. The only new requests are single-selection MCP tasks.
  if ((payload.executionMode !== undefined && payload.executionMode !== 'mcp')
      || payload.recipient || payload.provider || payload.model || payload.endpointId
      || !payload.singleSelection || !payload.delivery) return false;
  const current = () => M1State.doc === doc && chatIsCurrent(payload.delivery.chat)
    && (!payload.current || payload.current());
  if (!current()) return false;
  if (annotationTaskBusy()) {
    toast(tr('An annotation is already in progress', '已有批注任务正在处理'));
    return false;
  }
  launching = true;
  emit('ai:launching', true);
  try {
    const request = {
      fp: doc.fp,
      retry_of: payload.taskId,
      execution_mode: 'mcp',
      prompt: payload.prompt || '',
      single_selection: payload.singleSelection,
    };
    // The composer owns one key for the reviewed payload. For a status-panel
    // retry, hold a key on that task instead of caching large PNG data URLs.
    const identity = payload.key || payload.taskId;
    if (!identity) throw new Error(tr('Review the selection again.', '请重新核对选区。'));
    const key = payload.key || uncertain.get(identity) || crypto.getRandomValues(new Uint32Array(4)).join('_');
    if (!payload.key) {
      uncertain.set(identity, key);
      if (uncertain.size > 64) uncertain.delete(uncertain.keys().next().value);
    }
    const res = await aiApi.annotate(doc.id, { ...request, idempotency_key: key });
    if (res.task?.id) uncertain.delete(identity);
    const task = res.task;
    if (!task) throw new Error('Failed to create AI task');

    if (!current()) {
      // No host has received a reference. Do not let a late poll advertise an
      // unsent task after the user has already changed the document or chat.
      if (task.execution_mode === 'mcp' && task.status === 'queued') {
        retireTask(task.id);
        await aiApi.taskCancel(doc.id, task.id).catch(() => {});
        toast(tr('Chat or document changed. Instructions weren’t shared.',
          '对话或文档已变化，未分享批注指令。'));
      }
      return false;
    }
    lastLaunchPayload = {
      ...payload, delivery: null, current: null, onAccepted: null, onError: null, key: null, taskId: task.id,
    };
    payload.onAccepted?.();
    // A replay may already have completed while the first response was lost.
    if (TERMINAL_STATUSES.has(task.status)) {
      await handleTaskTerminal(task);
      return true;
    }
    if (!taskStillAuthorized(task)) return false;
    lastProgress = Date.now();
    setActiveTask(task);
    schedulePoll(doc.id, task.id);
    // Clipboard permission prompts must not block cancellation.
    if (!isQueuedMcp(task) || !current()) return true;
    const chat = payload.delivery.chat;
    if (!chat) {
      void copyTaskInstructions(task, current).catch(err => toast(err.message));
    } else {
      // The saved task, not the pending transport, controls whether another
      // annotation can start. A cancelled task ignores a late acknowledgement.
      void sendQuestionToChat(chat, taskInstructions(task)).then(delivered => {
        if (!current() || M1State.activeTask?.id !== task.id || retiredTaskIds.has(task.id)) return;
        toast(delivered
          ? tr('Question sent. Waiting for the annotation.', '提问已发送，正在等待批注。')
          : tr('Delivery unconfirmed. Check chat before copying instructions.', '未确认送达，请检查对话后再复制批注指令。'));
      });
    }
    return true;
  } catch (err) {
    const message = err.message || String(err);
    (payload.onError || toast)(message);
    return false;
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

async function loadHostConfig() {
  try {
    const res = await aiApi.config();
    if (res?.ok) setAiConfig(res);
  } catch {
    // The host badge is optional. Actual handoff support is checked live.
  }
}

export function syncActiveTasksFromPoll(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || !M1State.doc) return;
  const docId = M1State.doc.id;
  const current = M1State.activeTask;
  if (!launching && (!current || TERMINAL_STATUSES.has(current.status) || current.status === 'queued' || current.stalled)) {
    const available = tasks.filter(t => t?.id && !retiredTaskIds.has(t.id) && taskStillAuthorized(t)
      && t.doc_id === docId && t.source_fp === M1State.doc.fp
      && t.target_mode === 'pdf_annotation' && !TERMINAL_STATUSES.has(t.status));
    const first = available.find(t => isGeneratingAnnotation(t, M1State.doc)) || available[0];
    if (current && !TERMINAL_STATUSES.has(current.status)
        && (first?.id === current.id || !isGeneratingAnnotation(first, M1State.doc))) return;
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

  document.getElementById('ai-status-copy')?.addEventListener('click', reviewQueuedCopy);
  if (btnCancel) btnCancel.addEventListener('click', handleCancelOrDismiss);
  if (btnRetry) btnRetry.addEventListener('click', reviewAnnotationRetry);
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

  loadHostConfig();
  renderAiPill();
}
