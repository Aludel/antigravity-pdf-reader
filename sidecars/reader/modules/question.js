/* One selection, one reviewed destination, one annotation task. */
import { on } from './bus.js';
import { M1State, tr } from './state.js';
import { startAiAnnotationTask, annotationTaskBusy } from './ai-annot.js';
import { currentChat, chatIsCurrent, questionEnter } from './question-delivery.js';

const el = (id) => document.getElementById(id);
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}
const dialog = () => el('annotation-question');
const prompt = () => el('annotation-question-prompt');
let draft = null;
let committing = false;
let composing = false;

function error(message) {
  const node = el('annotation-question-error');
  setText(node, message);
  node.hidden = !message;
}

export function renderQuestionDestination() {
  if (!draft || !dialog().open) return;
  const chat = draft.chat;
  if (!chatIsCurrent(chat)) draft.chatChanged = true;
  const current = !draft.chatChanged;
  const button = el('annotation-question-submit');
  button.disabled = committing || annotationTaskBusy() || !current;
  setText(button, committing ? tr('Submitting…', '提交中…')
    : chat ? tr('Ask & annotate', '提问并批注') : tr('Copy annotation instructions', '复制批注指令'));
  setText(el('annotation-destination-label'), chat
    ? tr(`Current agent chat · ${chat.id}`, `当前 Agent 对话 · ${chat.id}`)
    : tr('Destination · Clipboard', '发送方式 · 剪贴板'));
  setText(el('annotation-destination-info'), tr(
    (chat ? '' : 'Paste into an agent chat connected to PDF Reader MCP. ') +
      'The agent can read this selection and question and save one annotation within 24 hours.',
    (chat ? '' : '请粘贴到已连接 PDF Reader MCP 的 Agent 对话。') +
      'Agent 可在 24 小时内读取这处选区和问题，并保存一条批注。',
  ));
  if (!current && !committing) error(tr(
    'The destination changed. Close and reopen to review it.', '接收方已变化，请关闭后重新打开确认。',
  ));
}

function renderQuickPrompts() {
  const host = el('annotation-quick-prompts');
  if (!host) return;
  const presets = [
    tr('Explain step by step', '逐步解释推导'),
    tr('Plain-language intuition', '通俗讲清直觉'),
    tr('Key takeaways', '提炼核心要点'),
  ];
  host.replaceChildren(...presets.map((text) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qchip';
    btn.textContent = text;
    btn.addEventListener('click', () => {
      if (committing) return;
      prompt().value = text;
      prompt().focus();
    });
    return btn;
  }));
}

export function openAnnotationQuestion(selection, origin = null) {
  const doc = M1State.doc;
  if (!doc || !selection || document.querySelector('dialog:modal')) return false;
  if (annotationTaskBusy()) {
    window.__pdfReaderBridge?.toast(tr('Finish or cancel the active annotation first.', '请先完成或取消正在处理的批注。'));
    return false;
  }
  // Snapshot now, instead of rereading window.getSelection() after focusing the input.
  const single = Object.freeze({ ...selection, ...(selection.bbox ? { bbox: Object.freeze([...selection.bbox]) } : {}) });
  draft = {
    single, doc, origin, chat: currentChat(), chatChanged: false,
    attempt: null,
  };
  composing = false;
  const box = dialog();
  const page = single.page;
  const bookPage = window.__pdfReaderBridge?.bookPageFor(page);
  const isArea = single.kind === 'area';
  el('annotation-question-title').textContent = tr('Ask & annotate', '提问并批注');
  el('annotation-question-help').textContent = tr(
    'The answer stays beside this selection. Your original PDF won’t change.',
    '回答会留在这处选区旁，不修改源 PDF。',
  );
  const location = bookPage && String(bookPage) !== String(page)
    ? tr(`PDF page ${page} · Book page ${bookPage}`, `PDF 第 ${page} 页 · 书页 ${bookPage}`)
    : tr(`Page ${page}`, `第 ${page} 页`);
  el('annotation-question-page').textContent = location + ' · ' + (isArea ? tr('Image', '截图') : tr('Text', '选文'));
  const quote = el('annotation-question-quote');
  quote.textContent = isArea ? '' : single.quote;
  quote.hidden = isArea;
  const image = el('annotation-question-image');
  image.alt = tr('Selected crop', '所选截图');
  image.hidden = !isArea;
  if (isArea) image.src = single.image_data_url;
  el('annotation-question-label').textContent = tr('Question', '问题');
  prompt().value = '';
  prompt().placeholder = tr('e.g. Why does this follow? (Optional)', '例如：为什么能推出这一步？（可不填）');
  renderQuickPrompts();
  el('annotation-question-cancel').textContent = tr('Cancel', '取消');
  error('');
  box.showModal();
  renderQuestionDestination();
  prompt().focus();
  return true;
}

async function submit() {
  const opened = draft;
  if (!opened || committing || !dialog().open || annotationTaskBusy()) return;
  const question = prompt().value.trim() || tr('Explain this selection.', '请解释这一处。');
  const chat = opened.chat;
  // This stays valid after closing the composer on task creation, until the
  // frozen instructions are actually copied/sent. It never retargets.
  const current = () => M1State.doc === opened.doc && !opened.chatChanged && chatIsCurrent(chat);
  if (!current()) {
    renderQuestionDestination();
    return;
  }
  if (opened.attempt?.question !== question) {
    opened.attempt = { question, key: crypto.getRandomValues(new Uint32Array(4)).join('_') };
  }
  committing = true;
  prompt().disabled = true;
  el('annotation-question-cancel').disabled = true;
  error('');
  renderQuestionDestination();
  let failure = '';
  const accepted = await startAiAnnotationTask({
    docId: opened.doc.id,
    fp: opened.doc.fp,
    singleSelection: opened.single,
    prompt: question,
    key: opened.attempt.key,
    current,
    delivery: { chat },
    onError(message) { failure = message; },
    onAccepted() {
      if (draft === opened) dialog().close('submitted');
    },
  });
  committing = false;
  prompt().disabled = false;
  el('annotation-question-cancel').disabled = false;
  if (draft !== opened || !dialog().open) return;
  if (!accepted) {
    error(failure || tr('Could not confirm this request. Check the connection and try again.',
      '未能确认此请求，请检查连接后重试。'));
    if (current()) prompt().focus();
  }
  renderQuestionDestination();
}

export function initQuestion() {
  const box = dialog();
  box.addEventListener('close', () => {
    if (box.open) return;
    const origin = draft?.origin;
    draft = null;
    el('annotation-question-image').removeAttribute('src');
    el('annotation-question-quote').textContent = '';
    prompt().value = '';
    if (document.querySelector('dialog:modal')) return;
    const focus = origin?.isConnected && origin.getClientRects().length ? origin : el('viewer-container');
    focus?.focus({ preventScroll: true });
  });
  box.addEventListener('cancel', (event) => {
    if (committing) event.preventDefault();
  });
  el('annotation-question-cancel').addEventListener('click', () => {
    if (!committing) box.close('cancel');
  });
  // Ignore repeated keys or input method commits, without triggering the
  // implicit form submit. Mouse/keyboard activation on the button still works.
  el('annotation-question-form').addEventListener('submit', (event) => event.preventDefault());
  el('annotation-question-submit').addEventListener('click', submit);
  prompt().addEventListener('compositionstart', () => { composing = true; });
  prompt().addEventListener('compositionend', () => { composing = false; });
  prompt().addEventListener('keydown', (event) => {
    if (!questionEnter(event, composing)) return;
    event.preventDefault();
    void submit();
  });
  on('state:doc', ({ doc }) => {
    if (box.open && doc !== draft?.doc) box.close('document-changed');
  });
  on('state:active-task', renderQuestionDestination);
  on('ai:launching', renderQuestionDestination);
}
