import { aiApi, apiPost } from './api.js';
import { edgeTitle, relationSentence } from './knowledge-links.js';
import { tr } from './state.js';

export function linkAssistant({ doc, current, page, pageCount, nodes, jump, setGraph, el, button, onSettingsOpen, onSettingsClose }) {
  let grant = null;
  let options = null;
  let settings = null;
  let consentTimer = null;
  let output = null;
  let selected = '';
  let remainingBudget = null;
  let budgetEpoch = 0;
  const batches = new Map();
  const scope = { doc: doc.id, fp: doc.fp };
  const call = (op, fields = {}) => apiPost('/api/knowledge/links', { ...scope, op, ...fields });
  const label = button(tr('AI links', 'AI 连线'), openSettings, 'kg-ai-links-settings');
  label.title = tr('Optional connections on newly saved cards', '新建卡片后的可选 AI 连线');
  label.setAttribute('aria-pressed', 'false');
  const activeGrant = token => Boolean(token && current() && grant === token && options?.expires > Date.now());

  function paintBudget() {
    const budget = remainingBudget;
    const text = budget ? tr(
      `${budget.remaining}/${budget.limit} shared knowledge AI attempts left today.`,
      `今天共享知识 AI 剩余 ${budget.remaining}/${budget.limit} 次。`)
      : tr('Remaining AI attempts unavailable. Reopen settings to retry.', '暂时无法查看剩余 AI 次数，可重新打开设置重试。');
    for (const host of [settings, output]) {
      const visible = host?.querySelector('.kg-ai-link-budget');
      if (visible) visible.textContent = text;
    }
  }

  async function refreshBudget() {
    const epoch = ++budgetEpoch;
    let budget = null;
    try { ({ budget } = await call('budget')); } catch {}
    if (epoch !== budgetEpoch || !current()) return;
    remainingBudget = budget;
    paintBudget();
  }

  async function confirmLinks(op, token, request, ids) {
    const fields = { grant: token, request, ids };
    try { return await call(op, fields); }
    catch (err) {
      if (!activeGrant(token)) throw err;
      // Retry only the exact staged save, not generation. The worker replays a
      // durable receipt if it committed but lost the original response.
      return call(op, fields);
    }
  }

  function clearLocalGrant() {
    grant = null;
    clearTimeout(consentTimer);
    consentTimer = null;
    options = null;
    batches.clear();
    label.setAttribute('aria-pressed', 'false');
    render();
  }
  function close() {
    settings?.close();
    const live = grant && options?.expires > Date.now() ? grant : null;
    clearLocalGrant();
    if (live) void call('revoke', { grant: live }).catch(() => {});
  }

  function expire() {
    // Expiry is enforced by the gateway; the browser only updates its display.
    clearLocalGrant();
    const status = settings?.querySelector('.kg-ai-link-status');
    if (status) status.textContent = tr('AI connection authorization expired. Reopen settings to re-enable.',
      'AI 连线授权已到期。如需继续，请重新打开设置。');
    const off = settings?.querySelector('.kg-ai-links-off');
    if (off) off.disabled = true;
  }

  async function openSettings() {
    if (settings?.open) return;
    onSettingsOpen?.();
    const modal = el('dialog', 'kg-graph-confirm kg-link-ai-dialog');
    settings = modal;
    modal.setAttribute('aria-label', tr('AI connections', 'AI 连线设置'));
    const status = el('p', 'kg-ai-link-status', tr('Checking AI settings…', '正在检查 AI 设置…'));
    status.setAttribute('role', 'status');
    const allowance = el('p', 'kg-ai-link-budget');
    allowance.setAttribute('role', 'status');
    const heading = el('strong', '', tr('AI for new knowledge cards', '为新建知识卡片寻找关系'));
    const contents = el('div', 'kg-link-ai-fields');
    const dismiss = button(tr('Close', '关闭'), () => modal.close(), 'kg-ghost-btn');
    modal.append(heading, status, allowance, contents, dismiss);
    modal.addEventListener('close', () => {
      modal.remove();
      if (settings === modal) settings = null;
      if (current()) onSettingsClose?.();
    }, { once: true });
    document.body.append(modal);
    modal.showModal();
    if (grant && options?.expires <= Date.now()) clearLocalGrant();
    if (grant) {
      status.textContent = tr(
        `On for pages ${options.first}–${options.last} · ${options.destination} · ${options.model}`,
        `已开启：第 ${options.first}–${options.last} 页 · ${options.destination} · ${options.model}`);
      paintBudget();
      void refreshBudget();
      const token = grant;
      const deadline = options.expires;
      const off = button(tr('Turn off', '关闭自动连线'), async () => {
        if (grant === token) clearLocalGrant();
        if (Date.now() >= deadline) return modal.close();
        off.disabled = true;
        try {
          await call('revoke', { grant: token });
          modal.close();
        } catch {
          if (!modal.open) return;
          status.textContent = tr(
            'Turned off in this window. The server did not confirm the stop; its grant deadline still applies.',
            '本窗口已关闭自动连线，但未收到服务端确认。服务器仍会在授权到期时停止请求。');
          off.textContent = tr('Retry stop', '重试停止');
          off.disabled = false;
        }
      }, 'kg-ai-links-off');
      contents.append(off);
      return;
    }
    try {
      const [cfg, { budget }] = await Promise.all([aiApi.config(), call('budget')]);
      if (!current() || !modal.open) return;
      remainingBudget = budget;
      paintBudget();
      if (!cfg.directAvailable) {
        status.textContent = tr('Configure a direct AI provider first. No information was sent to a model.',
          '请先配置直连 AI。未向模型发送任何资料。');
        return;
      }
      const destination = cfg.endpoint_label || cfg.recipient;
      const title = doc.title || doc.name;
      status.textContent = tr(`${title} · ${destination} · ${cfg.model}.`, `《${title}》· ${destination} · ${cfg.model}。`);
      contents.append(el('p', '', tr(
        'New card and up to 8 candidate names/types plus short text or OCR excerpts from these indexed pages are sent. No notes, summaries or images. Provider charges may apply. Closing the map requests a stop. The server stops the request at the 30-minute deadline even if it cannot reach the reader. Already-sent text cannot be recalled.',
        '仅发送新卡与最多 8 张候选卡的名称和类型，以及下列已索引页的短摘录或 OCR 文字；不发送笔记、摘要或图片。服务商可能计费。关闭图谱会请求停止；即使阅读器断线，服务器也会在 30 分钟授权到期时中止请求。已发给服务商的文字不能撤回。')));
      const form = el('form', 'kg-form');
      const range = el('div', 'kg-form-grid');
      const limits = [tr('First PDF page', '起始 PDF 页'), tr('Last PDF page', '结束 PDF 页')].map(text => {
        const wrap = el('label', 'kg-field', text);
        const f = el('input');
        f.type = 'number'; f.min = '1'; f.max = String(pageCount()); f.value = String(page()); f.required = true;
        wrap.append(f);
        range.append(wrap);
        return f;
      });
      const preference = el('label', 'kg-field', tr('Action for new manually added cards', '新手工卡片的处理方式'));
      const mode = el('select');
      mode.name = 'mode';
      mode.add(new Option(tr('Suggest, then let me review', '自动推荐，人工确认'), 'suggest'));
      mode.add(new Option(tr('Also save explicit symmetric relations', '自动保存原文明确的相关或对比'), 'auto'));
      preference.append(mode);
      const info = el('small', '', tr('Prerequisites and applications always need your confirmation.',
        '先修和应用关系始终需人工确认。'));
      const enable = el('button', 'kg-graph-ok kg-ai-links-enable', tr('Confirm destination and enable', '确认接收方并开启'));
      enable.type = 'submit';
      enable.disabled = !budget.remaining;
      form.append(range, preference, info, enable);
      contents.append(form);
      form.onsubmit = async e => {
        e.preventDefault();
        const [first, last] = limits.map(f => f.valueAsNumber);
        const choice = mode.value;
        if (!current() || enable.disabled) return;
        enable.disabled = true;
        try {
          const res = await call('arm', { first, last, mode: choice, provider: cfg.provider,
            recipient: cfg.recipient, model: cfg.model, endpoint_id: cfg.endpoint_id });
          if (!current() || !modal.open) {
            await call('revoke', { grant: res.grant });
            return;
          }
          grant = res.grant;
          remainingBudget = res.budget;
          options = { first, last, mode: choice, destination, model: cfg.model, expires: res.expires };
          label.setAttribute('aria-pressed', 'true');
          // The map's visible consent badge must not outlive the grant it represents.
          clearTimeout(consentTimer);
          consentTimer = setTimeout(() => {
            if (grant === res.grant) expire();
          }, Math.max(0, res.expires - Date.now()));
          modal.close();
        } catch (err) {
          status.textContent = err.message;
          enable.disabled = false;
        }
      };
    } catch (err) {
      if (modal.open) status.textContent = err.message;
    }
  }

  function render() {
    if (!output?.isConnected) return;
    output.replaceChildren();
    const batch = batches.get(selected);
    if (!batch) return;
    output.append(el('h3', 'kg-sec-title', tr('AI connection suggestions', 'AI 连线建议')));
    const status = el('p', 'kg-ai-link-status', batch.text);
    status.setAttribute('role', 'status');
    output.append(status, el('small', 'kg-ai-link-budget'));
    paintBudget();
    if (batch.auto?.length) {
      const retry = button(tr('Retry the same save', '重试原保存'), () => saveAutomatic(batch, grant), 'kg-ai-links-retry');
      retry.disabled = batch.saving;
      output.append(retry);
      return;
    }
    if (!batch.edges?.length) return;
    const names = new Map(nodes().map(n => [n.id, n.name]));
    const boxes = [];
    for (const edge of batch.edges) {
      const a = names.get(edge.source), b = names.get(edge.target);
      if (!a || !b) continue;
      const row = el('div', 'kg-ai-link-suggestion');
      const choice = el('label', '');
      const check = el('input');
      check.type = 'checkbox';
      check.value = edge.id;
      check.checked = batch.reviewChoice?.includes(edge.id) ?? false;
      boxes.push(check);
      choice.append(check, el('strong', '', edgeTitle(edge.relation, a, b)));
      row.append(choice, el('p', '', relationSentence(edge.relation, a, b)),
        el('small', '', edge.explicit ? tr('Explicit wording', '原文明确表述') : tr('Inference; check support', '模型推断，核对依据')),
        el('p', '', edge.reason), el('blockquote', '', edge.quote),
        button(`${edge.origin} · p.${edge.page}`, () => jump(edge), 'kg-source'));
      output.append(row);
    }
    const accept = button(tr('Save selected links', '保存所选关系'), async () => {
      const token = grant;
      const ids = boxes.filter(c => c.checked).map(c => c.value);
      if (!activeGrant(token) || !ids.length || batch.saving) return;
      batch.saving = accept.disabled = true;
      try {
        batch.reviewChoice = ids;
        const response = await confirmLinks('accept', token, batch.request, ids);
        if (!activeGrant(token)) return;
        batch.edges = [];
        batch.text = tr('Connections saved.', '关系已保存。');
        setGraph(response.graph);
      } catch (err) {
        batch.text = err.message;
      } finally {
        batch.saving = false;
        render();
      }
    }, 'kg-ai-links-accept');
    const update = () => { accept.disabled = batch.saving || !boxes.some(c => c.checked); };
    for (const checkbox of boxes) checkbox.onchange = update;
    update();
    output.append(accept);
  }

  function afterCommitted(batch, count) {
    batch.text = batch.edges.length
      ? tr(`${count ? count + ' saved. ' : ''}Review the remaining suggestions and their source text.`,
        `${count ? '已自动保存 ' + count + ' 条。' : ''}请核对剩余建议和原文。`)
      : count ? tr(`Saved ${count} explicit connections.`, `已自动保存 ${count} 条明确关系。`)
        : tr('No supported new connections found in the authorized pages.', '授权范围内没有找到有依据的新关系。');
  }

  async function saveAutomatic(batch, token) {
    if (!activeGrant(token) || !batch.auto?.length || batch.saving) return;
    const ids = batch.auto;
    batch.saving = true;
    try {
      const { graph } = await confirmLinks('accept_auto', token, batch.request, ids);
      if (!activeGrant(token)) return;
      batch.edges = batch.edges.filter(e => !ids.includes(e.id));
      batch.auto = null;
      afterCommitted(batch, ids.length);
      setGraph(graph);
    } catch (err) {
      if (activeGrant(token)) batch.text = err.message;
    } finally {
      batch.saving = false;
      if (activeGrant(token)) render();
    }
  }

  async function afterSave(result) {
    const token = grant;
    if (!result.link_ai_request || !activeGrant(token)) return;
    const request = result.link_ai_request;
    const batch = { request, text: tr('Looking for related cards…', '正在寻找可关联的卡片…') };
    batches.set(result.selected, batch);
    render();
    const active = () => activeGrant(token);
    try {
      const res = await apiPost('/api/ai/knowledge-links', { ...scope, grant: token, request });
      if (!active()) return;
      batch.edges = res.edges;
      if (res.budget) {
        const prev = remainingBudget;
        if (!prev || res.budget.reset_at > prev.reset_at
            || (res.budget.reset_at === prev.reset_at && res.budget.remaining < prev.remaining)) {
          remainingBudget = res.budget;
          paintBudget();
        }
      }
      batch.auto = options.mode === 'auto' ? res.edges.filter(e => e.explicit).map(e => e.id) : [];
      if (batch.auto.length) await saveAutomatic(batch, token);
      else afterCommitted(batch, 0);
    } catch (err) {
      if (active()) batch.text = err.message;
    } finally {
      if (active()) {
        render();
        // Provider errors can consume the reservation. Also pick up another
        // knowledge feature's use rather than guessing from this card alone.
        void refreshBudget();
      }
    }
  }

  return {
    label, close, afterSave,
    get grant() { return grant && options?.expires > Date.now() ? grant : null; },
    mount(card, parent) {
      selected = card.id;
      output = el('section', 'kg-link-ai-review');
      parent.append(output);
      render();
    },
  };
}
