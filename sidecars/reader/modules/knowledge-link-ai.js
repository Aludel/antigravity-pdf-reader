import { apiPost } from './api.js';
import { edgeTitle, relationSentence } from './knowledge-links.js';
import { checkAgent, deliverCard } from './graph-ai.js';
import { currentChat } from './question-delivery.js';
import { tr } from './state.js';

// This dialog is an explicit, one-card Agent request. Drawing an edge and
// creating/editing cards never arm a grant or trigger it.
export function linkAssistant({ doc, current, page, pageCount, nodes, revision, setGraph, el, button,
  onSettingsOpen, onSettingsClose }) {
  const scope = { doc: doc.id, fp: doc.fp };
  const call = (op, fields = {}) => apiPost('/api/knowledge/links', { ...scope, op, ...fields });
  const title = tr('Suggest links with Agent', '让 Agent 推荐连线');
  const label = button(title, open, 'kg-ai-links-settings');
  let dialog, selected;

  function open() {
    if (dialog?.open || !current()) return;
    onSettingsOpen?.();
    const modal = dialog = el('dialog', 'kg-graph-confirm kg-link-ai-dialog');
    modal.setAttribute('aria-label', title);
    const status = el('p', 'kg-ai-link-status');
    status.setAttribute('role', 'status');
    const body = el('div', 'kg-link-ai-fields');
    const dismiss = button(tr('Close', '关闭'), () => modal.close(), 'kg-ghost-btn');
    const live = () => modal.open && current();
    let request, timer, busy = false, saving = false;
    const revoke = id => call('revoke', { request: id });
    modal.append(el('strong', '', title), status, body, dismiss);
    modal.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
    modal.addEventListener('close', () => {
      clearTimeout(timer);
      if (request) void revoke(request).catch(() => {});
      modal.remove();
      if (dialog === modal) dialog = null;
      if (current()) onSettingsClose?.();
    }, { once: true });
    document.body.append(modal);
    modal.showModal();

    const cards = nodes();
    const shownRevision = revision();
    if (cards.length < 2) {
      status.textContent = tr('Create at least two cards first.', '请先建立至少两张卡片。');
      return;
    }

    const names = new Map(cards.map(n => [n.id, n.name]));
    function action(text, task, cls) {
      return button(text, async () => {
        if (busy || !live()) return;
        clearTimeout(timer);
        busy = body.inert = true;
        try { await task(); }
        catch (err) {
          if (live()) status.textContent = err.message;
        } finally {
          busy = body.inert = false;
        }
      }, cls);
    }

    const choice = el('select');
    choice.name = 'node';
    for (const n of cards) choice.add(new Option(n.name, n.id));
    if (names.has(selected)) choice.value = selected;
    const input = (name, text) => {
      const wrapper = el('label', 'kg-field', text);
      const field = el('input');
      Object.assign(field, { type: 'number', name, min: 1, max: pageCount(), required: true });
      wrapper.append(field);
      return [wrapper, field];
    };
    const [from, first] = input('first', tr('First PDF page', '起始 PDF 页'));
    const [to, last] = input('last', tr('Last PDF page', '结束 PDF 页'));
    const defaultPages = () => {
      const p = cards.find(n => n.id === choice.value)?.page || page();
      first.value = last.value = Math.max(1, Math.min(pageCount(), p));
    };
    choice.onchange = defaultPages;
    defaultPages();
    const card = el('label', 'kg-field', tr('Card', '知识点'));
    card.append(choice);
    const pages = el('div', 'kg-form-grid');
    pages.append(from, to);
    const back = button(tr('Change scope', '修改范围'), configure, 'kg-ghost-btn');
    function configure() {
      status.textContent = tr(
        'Choose up to 20 indexed pages. Previewing is local and costs no attempts.',
        '选择最多 20 个已索引页。预览只在本机进行，不计次数。');
      body.replaceChildren(card, pages, action(tr('Preview evidence', '预览依据'), preview, 'kg-ai-links-preview'));
    }

    async function preview() {
      if (!first.reportValidity() || !last.reportValidity()) return;
      const fields = { node: choice.value, first: first.valueAsNumber, last: last.valueAsNumber, revision: shownRevision };
      const { packet, stamp, budget } = await call('preview', fields);
      if (!live()) return;
      if (!packet.candidates.length) {
        status.textContent = tr('No supporting excerpts. Check the page range or initialize the index first.',
          '没有找到共同依据，请调整页码或先初始化索引。');
        return;
      }
      const chat = currentChat();
      const recipients = chat ? tr('Current Agent: ', '当前 Agent：') + chat.id + ' · ' : '';
      status.textContent = tr(
        'Only the names, types and excerpts below are available for 15 minutes. No notes, images or automatic changes. Closing requests revocation.',
        '只授权下列名称、类型与摘录，15 分钟内有效。不发送笔记或图片，不自动保存。关闭窗口会请求撤销。');
      const budgetLine = el('p', 'kg-ai-link-budget', recipients + tr(
        `Reader limit: ${budget.remaining}/${budget.limit} left today. Sending or copying uses one attempt.`,
        `阅读器今日剩余 ${budget.remaining}/${budget.limit} 次。发送或复制占用一次。`));
      const descriptions = [packet.node, ...packet.candidates].map(n => n.name + ' (' + n.kind + ')');
      const evidence = el('details', 'kg-link-ai-evidence');
      evidence.append(el('summary', '', tr('Review excerpts', '核对摘录') + ' · ' + packet.excerpts.length));
      for (const e of packet.excerpts) evidence.append(el('blockquote', '', e.source + ' p.' + e.page + ' · ' + e.text));
      body.replaceChildren(el('strong', '', descriptions.shift()), el('p', '', descriptions.join(' · ')),
        evidence, budgetLine, back);
      if (!budget.remaining) return;

      async function handoff(target) {
        try {
          checkAgent(target, live);
          const result = await call('start', { ...fields, stamp });
          request = result.request;
          status.textContent = await deliverCard(target, result.token, live);
        } catch (err) {
          // A lost reply can still mean a spent attempt. Don't leave stale
          // numbers or a one-click retry behind; require a fresh preview.
          if (live()) configure();
          if (request) {
            await revoke(request);
            request = null;
          }
          throw err;
        }
        if (!live()) return;
        const refresh = action(tr('Check suggestions', '查看建议'), poll, 'kg-ai-links-refresh');
        body.replaceChildren(refresh);
        timer = setTimeout(() => refresh.click(), 2500);
        async function poll() {
          const response = await call('status', { request });
          if (!live()) return;
          if (response.pending) timer = setTimeout(() => refresh.click(), 2500);
          else review(response.edges);
        }
      }
      const row = el('div', 'kg-btn-row');
      if (chat) row.append(action(tr('Send to current Agent', '交给当前 Agent'), () => handoff(chat), 'kg-ai-links-send'));
      row.append(action(tr('Copy Agent instructions', '复制 Agent 指令'), () => handoff(null), 'kg-ai-links-copy'));
      body.append(row);
    }

    function review(edges) {
      body.replaceChildren();
      status.textContent = edges.length
        ? tr('Verify direction, evidence and reasoning before saving.', '请核对方向、依据和理由后再保存。')
        : tr('No supported new connections.', '未找到有依据的新关系。');
      if (!edges.length) return;
      const boxes = [];
      let ambiguous = false;
      const save = action(tr('Save selected links', '保存所选关系'), async () => {
        const ids = boxes.filter(c => c.checked).map(c => c.value);
        if (!ids.length) return;
        saving = dismiss.disabled = true;
        status.textContent = tr('Saving connections…', '正在保存关系…');
        try {
          const result = await call('accept', { request, ids });
          if (live()) setGraph(result.graph);
          modal.close();
        } catch (err) {
          if (!err.transactionRejected || ambiguous) {
            // Only an unconfirmed save must keep its original selection for
            // receipt replay. A known rollback can be corrected and resubmitted.
            ambiguous = true;
            for (const box of boxes) box.disabled = true;
            save.textContent = tr('Retry this save', '重试原保存');
          }
          throw err;
        } finally {
          saving = dismiss.disabled = false;
        }
      }, 'kg-ai-links-accept');
      save.disabled = true;
      for (const edge of edges) {
        const a = names.get(edge.source), b = names.get(edge.target);
        const row = el('div', 'kg-ai-link-suggestion');
        const pick = el('label');
        const box = el('input');
        box.type = 'checkbox';
        box.value = edge.id;
        box.onchange = () => { save.disabled = !boxes.some(c => c.checked); };
        boxes.push(box);
        pick.append(box, el('strong', '', edgeTitle(edge.relation, a, b)));
        row.append(pick, el('p', '', relationSentence(edge.relation, a, b)), el('p', '', edge.reason),
          el('blockquote', '', edge.origin + ' p.' + edge.page + ' · ' + edge.quote));
        body.append(row);
      }
      body.append(save);
    }
    configure();
  }

  return { label, close: () => dialog?.close(), mount(card) { selected = card.id; } };
}
