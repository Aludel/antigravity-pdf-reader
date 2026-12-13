import { apiPost } from './api.js';
import { M1State, tr } from './state.js';
import { currentChat } from './question-delivery.js';
import { checkAgent, deliverCard } from './graph-ai.js';

const endpoint = '/api/knowledge/mastery';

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
  panel.append(control('summary', 'kg-mastery-title', tr('Agent self-check', 'Agent 自测')));
  const body = control('div', 'kg-mastery-body');
  panel.append(body);
  const fields = () => ({ doc: doc.id, fp: doc.fp, node_id: node.id, lang: M1State.lang });
  let state, timer, busy = false, message = '', delivery = '', answer = '', own = false, practice = false;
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
    clearTimeout(timer);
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
        if (!message && panel.open && state?.assessment?.status === 'pending') {
          timer = setTimeout(() => { if (active() && panel.open) void run(load); }, 3000);
        }
      }
    }
  }

  const load = () => request('read');

  function settings(enabled) {
    return run(async () => {
      const result = await request('settings', { enabled });
      answer = delivery = '';
      own = practice = false;
      return result;
    });
  }

  function submit(chat) {
    if (!own || !answer.trim() || !state?.preview?.sources.length) return;
    const practiceOnly = Boolean(state.preview.review_window?.practice_only);
    if (practiceOnly && !practice) return;
    const reviewed = answer.trim();
    const context = state.preview.context;
    const generation = state.settings.generation;
    const valid = () => active() && panel.open;
    return run(async () => {
      checkAgent(chat, valid);
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      const attempt = 'ma_' + id;
      try {
        const ready = await request('handoff', {
          attempt, context, generation, answer: reviewed, own_answer: true, practice: practiceOnly && practice,
        });
        if (!ready.token) return ready; // identical, previously evaluated answer
        // Avoid sending a known-revoked token. This status can become stale in
        // transit, so the handoff contains only the token, never the answer.
        const approved = await request('read', { attempt });
        if (approved.settings.generation !== generation || approved.preview?.context !== context
            || approved.assessment?.id !== attempt || approved.assessment.status !== 'pending') {
          throw new Error(tr('Self-check changed. Review it again.', '自测已变化，请重新核对。'));
        }
        delivery = await deliverCard(chat, ready.token, valid, 'mastery');
        answer = '';
        own = practice = false;
        return approved;
      } catch (err) {
        // A lost authorization reply can still leave a pending assessment.
        // Cancel only this attempt and refresh the allowance; never resend.
        own = practice = false;
        state = null;
        try { state = await request('cancel', { attempt }); }
        catch { state = await load().catch(() => null); }
        throw err;
      }
    });
  }

  function renderResult(grade) {
    const result = control('div', 'kg-mastery-result');
    result.setAttribute('role', 'status');
    if (grade.status === 'pending') {
      result.append(control('p', '', delivery || tr('Waiting for the Agent.', '等待 Agent 评估。')));
      result.append(button(tr('Check status', '查看结果'), () => run(load), 'kg-mastery-check'),
        button(tr('Cancel request', '取消自测'),
          () => run(() => request('cancel', { attempt: grade.id })), 'kg-mastery-cancel'));
    } else if (grade.status === 'unknown') {
      result.append(control('p', '', tr('This request expired. No answer was resent.',
        '请求已过期，没有自动重发。')));
    } else if (grade.status === 'stale') {
      result.append(control('p', '', tr('This check was cancelled or its context changed. Progress did not change.',
        '自测已取消或资料已变化，未修改进度。')));
    } else if (grade.status === 'error') {
      result.append(control('p', '', tr('No usable assessment. Progress did not change.', '评估不可用，未修改进度。')));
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
    body.append(tick(tr('Enable Agent self-checks for this book', '为本书启用 Agent 自测'), 'kg-mastery-enabled',
      cfg.enabled, enabled => settings(enabled)));
    body.append(control('p', 'kg-mastery-budget', tr(
      `Reader self-checks and links: ${budget.remaining}/${budget.limit} left today (UTC), shared across books.`,
      `阅读器自测与连线建议今日剩余 ${budget.remaining}/${budget.limit} 次（UTC），所有书共用。`,
    )));
    if (state.undo) {
      body.append(button(tr('Undo assessment progress', '撤销评估写入的进度'),
        () => run(() => request('undo', { attempt: state.undo })), 'kg-mastery-undo'));
    }
    if (!cfg.enabled) return;
    if (assessment) body.append(renderResult(assessment));
    if (assessment?.status === 'pending') return;
    if (!preview?.sources.length) {
      body.append(control('p', 'kg-mastery-unverified',
        tr('No verified source. Index the page or pin a stronger excerpt; nothing was shared.',
          '缺少可核实的原文。请索引该页或保存明确依据，不会调用模型。')));
      return;
    }
    const chat = currentChat();
    const recipient = chat ? tr('Current Agent: ', '当前 Agent：') + chat.id + ' · ' : '';
    body.append(control('p', 'kg-mastery-destination', recipient + tr(
      'Send or copy a 15-minute token. It lets the Agent retrieve your answer, this question and the excerpts below while this check is active. Uses one reader attempt. You confirm progress.',
      '发送或复制一枚 15 分钟令牌。自测有效期间，Agent 可凭它读取你的答案、题目和下列原文。占用一次阅读器额度，进度由你确认。',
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
    const send = chat && button(tr('Send to current Agent', '交给当前 Agent'),
      () => submit(chat), 'kg-mastery-submit');
    const copy = button(tr('Copy Agent instructions', '复制 Agent 指令'),
      () => submit(null), 'kg-mastery-copy');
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
      copy.disabled = busy || !answer.trim() || !own || !budget.remaining || (review?.practice_only && !practice);
      if (send) send.disabled = copy.disabled;
    }
    input.addEventListener('input', () => { answer = input.value; updateButton(); });
    updateButton();
    body.append(attest);
    if (send) body.append(send);
    body.append(copy);
  }

  panel.open = expanded;
  panel.addEventListener('toggle', () => {
    clearTimeout(timer);
    if (panel.open) void run(load);
  });
  return panel;
}
