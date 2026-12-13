import { apiPost } from './api.js';
import { M1State, tr } from './state.js';

const endpoint = '/api/knowledge/mastery';
const assessmentEndpoint = '/api/ai/knowledge-mastery';

function control(tag, cls, text) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text) item.textContent = text;
  return item;
}

const statuses = () => ({
  covered: tr('Met', '已说明'),
  missing: tr('Missing', '有遗漏'),
  incorrect: tr('Incorrect', '不正确'),
  unknown: tr('Not established', '无法核实'),
});

export function masteryPanel({ doc, node, current, onChange, expanded = false }) {
  const panel = control('details', 'kg-mastery');
  panel.append(control('summary', 'kg-mastery-title', tr('AI self-check', 'AI 自测')));
  const body = control('div', 'kg-mastery-body');
  panel.append(body);
  const fields = () => ({ doc: doc.id, fp: doc.fp, node_id: node.id, lang: M1State.lang });
  let state, destination, busy = false, message = '', answer = '', own = false, practice = false, attempt = null;
  const active = () => panel.isConnected && current();
  const request = (op, extra = {}) => apiPost(endpoint, { ...fields(), op, ...extra });

  function button(text, run, cls) {
    const b = control('button', cls, text);
    b.type = 'button';
    b.disabled = busy;
    b.addEventListener('click', run);
    return b;
  }

  function tick(text, name, checked, update) {
    const row = control('label', 'kg-mastery-checkbox');
    const check = control('input', name);
    check.type = 'checkbox';
    check.checked = checked;
    check.disabled = busy;
    check.addEventListener('change', () => update(check.checked));
    row.append(check, control('span', '', text));
    return row;
  }

  async function run(action) {
    if (busy || !active()) return;
    busy = true;
    message = '';
    render();
    try {
      const reply = await action();
      if (!active()) return;
      if (reply) state = reply;
      if (state?.changed) await onChange();
    } catch (e) {
      message = e.message || String(e);
    } finally {
      if (active()) {
        busy = false;
        render();
      }
    }
  }

  async function load() {
    const result = await request('read');
    if (result.settings.enabled) {
      destination = await apiPost('/api/ai/config', {}).then(cfg => cfg.directAvailable && cfg.endpoint_id ? cfg : null,
        () => null);
    }
    return result;
  }

  function settings(enabled, auto_mark) {
    return run(async () => {
      const result = await request('settings', { enabled, auto_mark });
      destination = enabled
        ? await apiPost('/api/ai/config', {}).then(cfg => cfg.directAvailable && cfg.endpoint_id ? cfg : null, () => null)
        : null;
      attempt = null;
      return result;
    });
  }

  function submit() {
    const cfg = destination;
    if (!cfg || !own || !answer.trim() || !state?.preview?.sources.length) return;
    const question = answer.trim();
    const practiceOnly = Boolean(state.preview.review_window?.practice_only);
    if (practiceOnly && !practice) return;
    const identity = JSON.stringify([question, state.preview.context, cfg.endpoint_id, cfg.model, practiceOnly]);
    if (!attempt || attempt.identity !== identity || (state.assessment?.id === attempt.id
        && ['error', 'unknown', 'stale'].includes(state.assessment.status))) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      attempt = { id: 'ma_' + id, identity };
    }
    return run(() => apiPost(assessmentEndpoint, {
      ...fields(), attempt: attempt.id, context: state.preview.context, answer: question, own_answer: true,
      practice: practiceOnly && practice,
      recipient: cfg.recipient, provider: cfg.provider, model: cfg.model, endpoint_id: cfg.endpoint_id,
    }));
  }

  function renderResult(grade) {
    const result = control('div', 'kg-mastery-result');
    result.setAttribute('role', 'status');
    if (grade.status === 'pending' || grade.status === 'unknown') {
      result.append(control('p', '', grade.status === 'pending'
        ? tr('The earlier submission may still be running.', '上一次提交可能仍在处理。')
        : tr('Delivery is unconfirmed. It counted toward the allowance; nothing was resent.',
          '未确认上一次是否送达，已计入额度；没有自动重发。')));
      result.append(button(tr('Check status', '查状态'),
        () => run(() => request('read', { attempt: grade.id })), 'kg-mastery-check'));
    } else if (grade.status === 'stale') {
      result.append(control('p', '', tr('The card, source or settings changed. This answer did not update progress.',
        '卡片、原文或设置已变化，本次未更新进度。')));
    } else if (grade.status === 'error') {
      result.append(control('p', '', tr('No usable evaluation. Check the provider before submitting again.',
        '未收到可用的评估。再次提交前请检查服务商。')));
    } else if (grade.result) {
      const verdict = {
        strong: tr('Both checks supported', '两项都通过'),
        partial: tr('Key detail missing or incorrect', '关键点有遗漏或不正确'),
        insufficient: tr('Not enough evidence to mark learned', '证据不足，无法标记已学'),
      };
      result.append(control('strong', 'kg-mastery-verdict', verdict[grade.result.verdict]));
      for (const key of ['core', 'application']) {
        const check = grade.result.criteria[key];
        const title = key === 'core' ? tr('Core idea', '核心意思') : tr('Application or condition', '应用或条件');
        const source = check.page ? ' · ' + tr(`PDF p.${check.page}`, `PDF 第 ${check.page} 页`) : '';
        result.append(control('p', '', `${title}: ${statuses()[check.status]}${source}`));
      }
      if (grade.can_apply) {
        result.append(button(tr('Confirm progress', '确认学习进度'),
          () => run(() => request('apply', { attempt: grade.id })), 'kg-mastery-apply'));
      } else if (grade.applied_stage) {
        result.append(control('p', '', grade.applied_stage === 1 ? tr('Saved as learned.', '已记为学完。')
          : tr('Saved as reviewed.', '已记为复习完成。')));
      } else if (grade.result.verdict === 'strong' && state.preview?.mode === 'review') {
        result.append(control('p', '', tr('AI review needs a different answer at least 24 hours after an accepted learning check.',
          'AI 复习需要在一次确认的学习评估至少 24 小时后，提交不同的应用答案。')));
      }
    }
    return result;
  }

  function render() {
    body.replaceChildren();
    if (message) {
      const error = control('p', 'kg-mastery-error', message);
      error.setAttribute('role', 'alert');
      body.append(error);
    }
    if (!state) {
      body.append(control('p', '', busy ? tr('Reading local progress…', '正在读取本地进度…')
        : tr('Could not load assessment settings.', '未能加载自测设置。')));
      if (!busy) body.append(button(tr('Reload', '重新加载'), () => run(load), 'kg-mastery-refresh'));
      return;
    }
    const { settings: cfg, budget, preview, assessment } = state;
    body.append(tick(tr('Enable AI self-check for this book', '为本书启用 AI 自测'), 'kg-mastery-enabled',
      cfg.enabled, enabled => settings(enabled, enabled && cfg.auto_mark)));
    body.append(control('p', 'kg-mastery-budget', tr(
      `AI self-check and links: ${budget.remaining}/${budget.limit} left today (UTC), shared across books.`,
      `AI 自测与关系建议今日剩余 ${budget.remaining}/${budget.limit} 次（UTC），所有书共用。`,
    )));
    if (state.undo) {
      body.append(button(tr('Undo assessment progress', '撤销评估写入的进度'),
        () => run(() => request('undo', { attempt: state.undo })), 'kg-mastery-undo'));
    }
    if (!cfg.enabled) return;
    body.append(tick(tr('Strong results may automatically mark learned', '通过强证据自测时自动标记学完'),
      'kg-mastery-auto', cfg.auto_mark, auto_mark => settings(true, auto_mark)));
    if (assessment) body.append(renderResult(assessment));
    if (!preview?.sources.length) {
      body.append(control('p', 'kg-mastery-unverified',
        tr('No verified native-text source. Index the page or pin a stronger excerpt; no model call will be made.',
          '缺少可核实的原文。请索引该页或保存明确依据，不会调用模型。')));
      return;
    }
    if (!destination) {
      body.append(control('p', '', tr('No direct AI destination configured. Manual progress remains available.',
        '未配置直连服务。仍可手动记录进度。')));
      return;
    }
    body.append(control('p', 'kg-mastery-destination', tr(
      `Send only this question, your answer and the following sources to ${destination.endpoint_label} • ${destination.model}. May cost quota.`,
      `仅将本题、你的答案和下列原文发给 ${destination.endpoint_label} • ${destination.model}，可能消耗额度。`,
    )));
    for (const source of preview.sources) {
      const item = control('blockquote', 'kg-mastery-source');
      item.append(control('small', '', tr(`PDF p.${source.page}`, `PDF 第 ${source.page} 页`)),
        control('span', '', source.text));
      body.append(item);
    }
    const label = control('label', 'kg-mastery-prompt', preview.question);
    const input = control('textarea', 'kg-mastery-answer');
    input.value = answer;
    input.maxLength = 1200;
    input.rows = 3;
    input.disabled = busy;
    input.placeholder = tr('Type your own explanation.', '用自己的话作答。');
    label.append(input);
    body.append(label);
    const send = button(assessment?.status === 'error' || assessment?.status === 'unknown'
      ? tr('Submit again', '重新提交评估') : tr('Submit for assessment', '提交评估'), submit, 'kg-mastery-submit');
    const attest = tick(tr('This answer is my own work', '这是我自己写的答案'),
      'kg-mastery-own', own, checked => { own = checked; updateButton(); });
    const review = preview.review_window;
    if (review?.practice_only) {
      if (review.not_before) {
        const ts = new Date(review.not_before * 1000);
        const locale = M1State.lang === 'zh' ? 'zh-CN' : 'en';
        const localDate = new Intl.DateTimeFormat(locale, {
          dateStyle: 'medium', timeStyle: 'short',
        }).format(ts);
        const utcDate = new Intl.DateTimeFormat(locale, {
          dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
        }).format(ts);
        body.append(control('p', 'kg-mastery-practice-only', tr(
          `New answers can count as a review from ${localDate} (${utcDate} UTC). Submitting now is practice only.`,
          `从 ${localDate}（${utcDate} UTC）起新提交的答案才可计入复习。现在提交只做练习。`,
        )));
      } else {
        body.append(control('p', 'kg-mastery-practice-only', tr(
          "This check won't update review progress. Manual controls remain available.",
          '这次自测不会更新复习进度，仍可手动记录。',
        )));
      }
      body.append(tick(tr('Use an attempt for practice', '使用一次额度做练习'), 'kg-mastery-practice',
        practice, checked => { practice = checked; updateButton(); }));
    }
    function updateButton() {
      // A pending attempt is checked separately; don't issue a second request automatically.
      send.disabled = busy || !answer.trim() || !own || !budget.remaining
        || (review?.practice_only && !practice) || assessment?.status === 'pending';
    }
    input.addEventListener('input', () => { answer = input.value; updateButton(); });
    updateButton();
    body.append(attest, send);
  }

  panel.open = expanded;
  panel.addEventListener('toggle', () => {
    if (panel.open) void run(load);
  });
  return panel;
}
