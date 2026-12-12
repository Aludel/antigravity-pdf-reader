/*
 * Claude-style breathing dot & AI annotation task lifecycle controller.
 * Polls `/api/ai/task-status` every 300ms while an active task is running,
 * supports cancel, timeout/error retry, `document_changed` answer recovery,
 * and completion spotlight jump + drawer refresh.
 */

import { on } from './bus.js';
import { M1State, setActiveTask, setAiConfig, tr } from './state.js';
import { aiApi } from './api.js';
import { renderMdMath } from './md-math.js';

let initialized = false;
let pollTimer = null;
let lastLaunchPayload = null;

const TERMINAL_STATUSES = new Set(['done', 'error', 'cancelled', 'expired', 'document_changed']);

function getBridge() {
  return window.__pdfReaderBridge || null;
}

function toast(msg) {
  const b = getBridge();
  if (b && typeof b.toast === 'function') b.toast(msg);
}

function stageLabel(task) {
  if (!task) return '';
  const st = task.status;
  if (st === 'queued') {
    return task.execution_mode === 'mcp'
      ? tr('Queued for chat AI (call pdf_current)…', '已入队等待对话 AI 处理…')
      : tr('Preparing context…', '正在准备上下文…');
  }
  if (st === 'thinking') return tr('Understanding context…', '正在理解上下文…');
  if (st === 'streaming') return tr('Reasoning & drafting note…', '正在推导与组织回答…');
  if (st === 'writing') return tr('Writing PDF annotation…', '正在写入 PDF 批注…');
  if (st === 'error') return tr(`AI note failed: ${task.error_msg || 'error'}`, `AI 批注失败：${task.error_msg || '未知错误'}`);
  if (st === 'expired') return tr('AI task timed out', 'AI 任务已超时');
  if (st === 'document_changed') return tr('Source PDF changed — answer preserved', '源 PDF 已变更，回答已保留');
  if (st === 'cancelled') return tr('Cancelled', '已取消');
  if (st === 'done') return tr('AI note written', 'AI 批注已写入');
  return st || '';
}

function stopPolling() {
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
    body.innerHTML = text ? renderMdMath(text) : `<p>${tr('(Empty response)', '（无文本内容）')}</p>`;
  }
  if (copyBtn) {
    copyBtn.onclick = () => {
      const b = getBridge();
      if (b && typeof b.copyText === 'function') b.copyText(text);
      else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
      toast(tr('Answer copied', '已复制回答'));
    };
  }
  modal.classList.remove('hidden');
}

function closeRecoveryModal() {
  const modal = document.getElementById('ai-recovery-modal');
  if (modal) modal.classList.add('hidden');
}

export function renderAiPill() {
  const pill = document.getElementById('ai-status-pill');
  const dot = document.getElementById('ai-status-dot');
  const text = document.getElementById('ai-status-text');
  const btnRetry = document.getElementById('ai-status-retry');
  const btnCancel = document.getElementById('ai-status-cancel');
  if (!pill) return;

  const task = M1State.activeTask;
  if (!task || task.status === 'done' || task.status === 'cancelled') {
    pill.classList.add('hidden');
    return;
  }

  pill.classList.remove('hidden');
  const isError = task.status === 'error' || task.status === 'expired' || task.status === 'document_changed';
  pill.classList.toggle('is-error', isError);
  if (dot) dot.classList.toggle('breathing', !isError);
  if (text) text.textContent = stageLabel(task);

  if (btnRetry) {
    btnRetry.classList.toggle('hidden', !isError || !lastLaunchPayload);
    btnRetry.textContent = tr('Retry', '重试');
  }
  if (btnCancel) {
    btnCancel.title = isError ? tr('Dismiss', '关闭') : tr('Cancel AI task', '取消 AI 任务');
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
    if (task.result_annotation_id && b && typeof b.focusAnnotation === 'function') {
      b.focusAnnotation(task.result_annotation_id, task.anchor_page);
    } else if (task.anchor_page && b && typeof b.goToPage === 'function') {
      b.goToPage(task.anchor_page);
    }
    return;
  }
  if (task.status === 'document_changed') {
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

function schedulePoll(taskId) {
  stopPolling();
  pollTimer = setTimeout(async () => {
    try {
      const res = await aiApi.taskStatus({ id: taskId });
      const task = res.task;
      if (!task) {
        setActiveTask(null);
        return;
      }
      if (TERMINAL_STATUSES.has(task.status)) {
        await handleTaskTerminal(task);
        return;
      }
      setActiveTask(task);
      schedulePoll(taskId);
    } catch {
      schedulePoll(taskId);
    }
  }, 300);
}

export async function startAiAnnotationTask(payload) {
  if (!payload || !payload.docId) return;
  lastLaunchPayload = payload;
  try {
    const res = await aiApi.annotate(payload.docId, {
      prompt: payload.prompt || '',
      ...(Array.isArray(payload.trayIds) ? { tray_ids: payload.trayIds } : {}),
      anchor_page: payload.anchorPage || 0,
      ...(payload.anchorBbox ? { anchor_bbox: payload.anchorBbox } : {}),
      anchor_quote: payload.anchorQuote || '',
    });
    const task = res.task;
    if (!task) throw new Error('Failed to create AI task');
    setActiveTask(task);
    if (res.execution_mode === 'mcp') {
      const b = getBridge();
      const hint = tr(
        `Please complete pending PDF annotation task ${task.id} using pdf_current(task_id="${task.id}") and pdf_add_note(..., source_task_id="${task.id}").`,
        `请调用 pdf_current(task_id="${task.id}") 读取待处理的 PDF 批注任务，并用 pdf_add_note(..., source_task_id="${task.id}") 写回批注。`,
      );
      if (b && typeof b.copyText === 'function') b.copyText(hint);
      toast(tr(
        'AI task queued for host MCP — prompt copied to clipboard',
        'AI 批注任务已入队（MCP 模式），指令已复制，粘贴到对话即可触发写回',
      ));
    }
    schedulePoll(task.id);
  } catch (err) {
    toast(err.message || String(err));
  }
}

async function handleCancelOrDismiss() {
  const task = M1State.activeTask;
  if (!task) return;
  if (TERMINAL_STATUSES.has(task.status)) {
    setActiveTask(null);
    return;
  }
  stopPolling();
  try {
    await aiApi.taskCancel(task.id);
  } catch {}
  setActiveTask(null);
  toast(tr('AI task cancelled', '已取消 AI 任务'));
}

export async function loadAiConfig() {
  try {
    const res = await aiApi.config();
    if (res && res.ok) setAiConfig(res);
  } catch {}
}

export function syncActiveTasksFromPoll(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) return;
  const current = M1State.activeTask;
  if (!current || TERMINAL_STATUSES.has(current.status)) {
    const first = tasks[0];
    if (first && first.id && !TERMINAL_STATUSES.has(first.status)) {
      setActiveTask(first);
      schedulePoll(first.id);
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
  on('state:lang', renderAiPill);
  on('state:doc', ({ changed }) => {
    if (changed) stopPolling();
    renderAiPill();
  });
  on('ai:start-task', (payload) => startAiAnnotationTask(payload));

  loadAiConfig();
  renderAiPill();
}
