// Standalone, explicitly selected, single-question Orca delivery.
// Only the gateway knows the CLI, credentials and conversation identifiers.
import { apiPost } from './api.js';
import { tr } from './state.js';

const $ = id => document.getElementById('reader-chat-' + id);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function message(code, committed = false) {
  if (code === 'stale' && committed === true) return tr(
    'The PDF or destination changed. Your question may have been sent. Check Orca before retrying.',
    'PDF 或目标已变更，问题可能已发出。重试前请先查看 Orca 对话。');
  const messages = {
    not_sent: tr('Question not sent. Check the reader connection.', '问题未发送，请检查阅读器连接。'),
    unavailable: tr('Orca is unavailable. Start it locally, then refresh.', '本机 Orca 不可用，请启动后刷新。'),
    workspace: tr('Check the configured local Orca workspace.', '请检查配置的本机 Orca 工作区。'),
    unsupported: tr('Agent unavailable. Check the isolation list and chat support.', '此 Agent 不可用，请核对隔离名单和对话支持。'),
    stale: tr('The PDF or destination changed. Refresh and choose again.', 'PDF 或目标已变更，请刷新后重新选择。'),
    busy: tr('Orca is busy. Wait for the active question to finish.', 'Orca 正忙，请等当前问题结束。'),
    invalid: tr('Invalid question, excerpt or model settings. Check them before sending.', '问题、引用或模型设置无效，请检查后再发送。'),
    balance: tr('Insufficient balance. Your question was not resent. You can choose another model.',
      '余额不足，问题未重发。你可以自行选择其他模型。'),
    uncertain: tr('Delivery unconfirmed. Check Orca before sending again.', '送达情况不明，请先查看 Orca，避免重复发送。'),
    timeout: tr('Timed out. Check the conversation in Orca.', '等待超时，请到 Orca 查看对话。'),
    failed: tr('No verified reply. Check the conversation and sign-in in Orca.', '未取得可确认的回答，请检查 Orca 对话和登录状态。'),
  };
  return Object.hasOwn(messages, code) ? messages[code] : messages.failed;
}

export async function request(body) {
  let timer;
  try {
    const data = await Promise.race([
      apiPost('/api/reader-orca', body),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timeout')), 16000); }),
    ]);
    if (data?.ok !== true) throw new Error('Invalid gateway response');
    return data;
  } finally { clearTimeout(timer); }
}

// Only a status read may follow an ambiguous response. In particular, a
// second "prepared" after losing the commit response is not permission to send.
export async function runTurn({ slot, target, question, excerpt, active, unchanged, onCommit, onRetry },
  post = request, pause = delay) {
  const { agent, model, effort, revision } = target;
  const until = Date.now() + 15 * 60_000;
  const commit = { ...slot, op: 'commit', question, excerpt };
  if (!question.trim() || question.length > 4000 || excerpt?.text.length > 4000
      || new TextEncoder().encode(JSON.stringify(commit)).length > 32768) return { code: 'invalid' };
  if (!active() || !unchanged()) return { code: 'changed' };
  // A lost ticket cannot start a chat. Never add it to the shared slot.
  let grant;
  try { grant = await post({ ...slot, op: 'issue' }); }
  catch { return { code: 'not_sent' }; }
  if (!active() || !unchanged()) return { code: 'changed' };
  if (grant?.status === 'error') return { code: grant.code };
  if (grant?.ok !== true || grant.status !== undefined || typeof grant.ticket !== 'string'
      || !/^[a-f0-9]{32}$/.test(grant.ticket)) return { code: 'failed' };
  let body = { ...slot, op: 'prepare', ticket: grant.ticket, agent, model, effort, revision };
  let committed = false, failures = 0, unconfirmed = 0;
  while (active() && Date.now() < until) {
    let result;
    try {
      result = await post(body);
      failures = 0;
    } catch {
      if (!active()) break;
      if (++failures >= 3) return { code: 'uncertain' };
      onRetry();
    }
    if (!active() || Date.now() >= until) break;
    if (committed && result?.status === 'error' && result.code === 'stale') return { code: 'stale', committed };
    if (result?.status === 'error') return { code: result.code };
    if (result?.status === 'prepared' && !committed) {
      if (!unchanged()) return { code: 'changed' };
      committed = true;
      body = commit;
      onCommit();
      continue;
    }
    if (committed && result?.status === 'ready' && typeof result.answer === 'string'
        && result.answer.trim() && result.answer.length <= 20000) return { answer: result.answer };
    if (committed && result?.status === 'prepared') {
      if (++unconfirmed >= 3) return { code: 'uncertain' };
      onRetry();
    } else if (!failures && result?.status !== 'pending') {
      return { code: committed ? 'uncertain' : 'failed' };
    }
    body = { ...slot, op: 'status' };
    await pause(failures ? 2000 : committed ? 1200 : 500);
  }
  return { code: 'timeout' };
}

// The displayed label may describe a model on several accounts. Extract a
// human-readable channel for the picker only. Never rebuild the request ID.
function displayName(value, fallback) {
  return value && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ./_+:,()·#–—-]*$/u.test(value)
      && !/^orca\s| --|^[a-f0-9-]{32,}$/i.test(value) ? value : fallback;
}

function channelFor(id) {
  if (!id.startsWith('[')) return '';
  try {
    const pair = JSON.parse(id);
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(part => typeof part === 'string')) return '';
    if (pair[0] === 'deepseek-official' || pair[0] === 'api') return 'API';
    if (pair[0] === 'deepseek-account' || pair[0] === 'account') return 'Account';
    return displayName(pair[0].replace(/[-_]+/g, ' '), '');
  } catch { return ''; }
}

export function modelOptions(models) {
  const counts = new Map();
  return models.map((model, index) => {
    const source = channelFor(model.id);
    const fallback = tr('Model ', '模型 ') + (index + 1);
    let name = displayName(model.label, fallback);
    if (source === 'API' || source === 'Account') {
      name = name.replace(/\s*\((?:DeepSeek )?(?:API|Account)\)$/i, '') || fallback;
    }
    const key = JSON.stringify([source, name]);
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (n > 1) name += ' · ' + n;
    return { ...model, source, name, label: source ? source + ' · ' + name : name };
  });
}

export function agentOptions(agents) {
  const rank = item => !item.supported ? 2 : item.default ? 0 : 1;
  return [...agents].sort((a, b) => rank(a) - rank(b));
}

export function effortName(level) {
  if (!level) return '';
  const known = { off: '关闭', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };
  const label = displayName(level.label, displayName(level.value, tr('Effort', '档位')));
  return Object.hasOwn(known, level.value) ? tr(label, known[level.value]) : label;
}

export function sameTarget(a, b) {
  return a === b || Boolean(a && b &&
    ['agent', 'model', 'effort', 'revision', 'workspace'].every(key => a[key] === b[key]));
}

// The generation owns only the inserted quote. Keep authored text on both
// sides, including subsequent edits, without matching translated delimiters.
export function quoteReply(draft, answer, thread) {
  const block = tr('Previous reply (not PDF text)', '上一答（非 PDF 原文）')
    + '\n> ' + answer.replace(/\r\n?/g, '\n').replace(/\n/g, '\n> ') + '\n';
  const text = draft ? draft + '\n\n' + block : block;
  return { text, thread, spans: [[draft.length, text.length]] };
}

export function editQuote(ref, text, selection, protectInsertion = false) {
  if (!ref || text === ref.text) return ref;
  const old = ref.text;
  const shift = text.length - old.length;
  // beforeinput supplies the replacement range, including select-all. For
  // deletion and IME replacement extend it to cover the full changed range.
  let start = 0, end = old.length;
  const limit = selection?.start ?? old.length;
  while (start < limit && old[start] === text[start]) start++;
  const floor = Math.max(start, selection?.end ?? 0);
  while (end > floor && end + shift > start && old[end - 1] === text[end + shift - 1]) end--;
  const spans = [];
  for (const [from, to] of ref.spans) {
    if (from < start) spans.push([from, Math.min(to, start)]);
  }
  if (protectInsertion && end + shift > start) spans.push([start, end + shift]);
  for (const [from, to] of ref.spans) {
    if (to > end) spans.push([Math.max(from, end) + shift, to + shift]);
  }
  return spans.length ? { text, thread: ref.thread, spans } : null;
}

export function withoutQuote(ref) {
  let draft = '', offset = 0;
  for (const [from, to] of ref.spans) {
    draft += ref.text.slice(offset, from);
    offset = to;
  }
  return draft + ref.text.slice(offset);
}

// Native undo can restore a quote even after the last quoted character was
// deleted. Keep its provenance for this editor's lifetime, including plain
// snapshots. The browser decides how many keystrokes one undo groups.
export function createQuotedDraft(draft, answer, thread) {
  const states = [quoteReply(draft, answer, thread)];
  let cursor = 0;
  return {
    thread,
    get text() { return states[cursor].text; },
    get hasQuote() { return Boolean(states[cursor].spans.length); },
    get authored() { return withoutQuote(states[cursor]); },
    edit(text, inputType, selection) {
      const before = states[cursor];
      if (text === before.text) return;
      const step = inputType === 'historyUndo' ? -1 : inputType === 'historyRedo' ? 1 : 0;
      if (step) {
        for (let i = cursor + step; states[i]; i += step) {
          if (states[i].text !== text) continue;
          cursor = i;
          return;
        }
      } else if (selection && selection.start === selection.end && inputType?.endsWith('Backward')) {
        // A collapsed selection describes the caret *after* the deleted
        // characters. Equal neighbors can belong to different authors.
        selection = { start: Math.max(0, selection.start + text.length - before.text.length), end: selection.end };
      }
      // An unrecognized undo may restore private text. Only unchanged
      // authored ranges and subsequent typing may follow a target switch.
      const next = editQuote(before, text, step ? null : selection, Boolean(step));
      states.length = cursor + 1;
      states.push(next || { text, thread, spans: [] });
      // Pin the initial quote and current edit. Bound intermediate snapshots
      // even when a very long reply or paste exceeds the send limit.
      let budget = 256 * 1024;
      for (let i = states.length - 2; i > 0; i--) {
        budget -= states[i].text.length;
        if (budget < 0 || states.length - i > 64) {
          states.splice(1, i);
          break;
        }
      }
      cursor = states.length - 1;
    },
  };
}

export function createPicker({ apply, current, resize }) {
  const panel = $('channel-popover'), trigger = $('channel');
  const body = panel.querySelector('.chat-picker-body');
  const agent = $('agent'), model = $('model'), effort = $('effort');
  const info = $('catalog-status');
  let generation = 0, catalog, directory, choice, confirmed;
  const valid = token => token === generation && !panel.hidden && current();

  function showCatalog(open) {
    $('catalog').hidden = $('confirmation').hidden = !open;
    $('discovery').hidden = open;
    $('orca').setAttribute('aria-expanded', String(open));
    resize();
  }

  function resetModels() {
    directory = choice = null;
    model.replaceChildren();
    effort.replaceChildren();
    model.parentElement.hidden = effort.parentElement.hidden = true;
    $('apply').disabled = true;
    $('change').hidden = true;
    $('change').textContent = $('target').textContent = '';
  }

  function updateChoice() {
    const row = directory?.models.find(item => item.id === model.value);
    const level = row?.efforts.find(item => item.value === effort.value);
    const agentName = agent.selectedOptions[0]?.textContent;
    choice = row && (!row.efforts.length || level) && {
      agent: agent.value, model: row.id, effort: level?.value ?? null, revision: directory.revision,
      workspace: catalog.workspace, agentName, modelName: row.name, source: row.source,
      get levelName() { return effortName(level); },
      get label() { return [agentName, row.label, this.levelName].filter(Boolean).join(' · '); },
    };
    $('apply').disabled = !choice;
    if (choice) info.textContent = '';
    $('target').textContent = choice?.label || '';
    const switching = choice && $('log').childElementCount && !sameTarget(current()?.target, choice);
    $('change').hidden = !switching;
    $('change').textContent = switching ? tr('Changing the destination clears this view’s history.',
      '切换目标将清空本窗口的记录。') : '';
    resize();
  }

  function setEfforts(preferred) {
    const row = directory?.models.find(item => item.id === model.value);
    const levels = row?.efforts || [];
    effort.replaceChildren(...levels.map(item => new Option(effortName(item), item.value)));
    effort.parentElement.hidden = !levels.length;
    if (levels.length) {
      const selected = preferred ? preferred.effort : row.defaultEffort;
      if (levels.some(item => item.value === selected)) effort.value = selected;
      else {
        effort.prepend(new Option(tr('Choose effort', '选择档位'), ''));
        effort.value = '';
      }
    }
    updateChoice();
  }

  function showModels(data, preferred) {
    if (data.workspace !== catalog.workspace || data.agent !== agent.value || !data.revision) {
      info.textContent = message('stale');
      return;
    }
    if (!data.models.length) {
      info.textContent = tr('No models listed. Choose another agent.', '未列出模型，请改选其他 Agent。');
      return;
    }
    directory = data;
    const rows = data.models;
    model.replaceChildren(...rows.map(item => new Option(item.label, item.id)));
    model.parentElement.hidden = false;
    const initial = preferred ? preferred.model : rows.find(item => item.isDefault)?.id;
    if (rows.some(item => item.id === initial)) model.value = initial;
    else {
      model.prepend(new Option(tr('Choose model', '选择模型'), ''));
      model.value = '';
    }
    setEfforts(preferred);
    info.textContent = preferred?.revision && !choice ? message('stale') : '';
  }

  async function loadModels(refresh = false, preferred) {
    const token = ++generation;
    resetModels();
    const selected = agent.value;
    if (!selected || agent.selectedOptions[0]?.disabled) {
      info.textContent = '';
      return;
    }
    info.textContent = tr('Finding models…', '正在查找模型…');
    try {
      const data = await request({ op: 'models', agent: selected, ...(refresh && { refresh }) });
      if (!valid(token)) return;
      if (data.status === 'error') info.textContent = message(data.code);
      else showModels({ ...data, models: modelOptions(data.models) }, preferred);
    } catch {
      if (valid(token)) info.textContent = message('unavailable');
    }
  }

  function showAgents(data, selected) {
    catalog = data;
    $('workspace').textContent = tr('Workspace · ', '工作区 · ') + catalog.workspace;
    agent.replaceChildren(new Option(tr('Choose agent', '选择 Agent'), ''));
    for (const entry of agentOptions(data.agents)) {
      const name = displayName(entry.name, tr('Agent ', '助手 ') + agent.length);
      const option = new Option(name + (entry.supported ? '' : tr(' · Unavailable', ' · 不可用')), entry.id);
      option.disabled = !entry.supported;
      agent.append(option);
    }
    agent.disabled = !data.agents.some(item => item.supported);
    info.textContent = agent.disabled ? message('unsupported') : '';
    if (!selected) return;
    if (data.agents.some(item => item.id === selected && item.supported)) agent.value = selected;
    else info.textContent = message('stale');
  }

  async function discover(refresh = false) {
    const token = ++generation;
    const preferred = refresh ? choice : current()?.target;
    const selected = refresh ? agent.value : preferred?.agent;
    catalog = null;
    resetModels();
    $('workspace').textContent = '';
    agent.replaceChildren();
    agent.disabled = true;
    info.textContent = tr('Finding agents…', '正在查找 Agent…');
    showCatalog(true);
    try {
      const data = await request({ op: 'agents', ...(refresh && { refresh }) });
      if (!valid(token)) return;
      if (data.status === 'error') {
        info.textContent = message(data.code);
        return;
      }
      showAgents(data, selected);
      if (agent.value) await loadModels(refresh, preferred);
    } catch {
      if (valid(token)) info.textContent = message('unavailable');
    }
  }

  function close(restore = true) {
    ++generation;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus({ preventScroll: true });
    resize();
  }

  function translate() {
    $('channel-title').textContent = tr('Choose AI', '选择 AI');
    $('back').setAttribute('aria-label', tr('Close chooser', '关闭选择器'));
    $('orca').textContent = tr('Orca · Choose model', 'Orca · 选择模型');
    $('copy').textContent = tr('Switch to MCP copy', '切换到 MCP 复制');
    if (current()?.target && $('log').childElementCount) {
      const note = document.createElement('small');
      note.textContent = tr('Clears this view’s history', '会清空本窗口记录');
      $('copy').append(document.createElement('br'), note);
    }
    $('discovery').textContent = tr('Finding models may open a temporary session. Availability depends on sign-in.',
      '查找模型可能开启临时会话，实际可用性取决于登录。');
    $('refresh').textContent = tr('Refresh', '刷新');
    $('agent-label').textContent = 'Agent';
    $('model-label').textContent = tr('Model', '模型');
    $('effort-label').textContent = tr('Effort', '推理档位');
    $('apply').textContent = tr('Use this model', '使用此模型');
    $('risk').textContent = tr('Leave the new Orca chat idle. Questions and excerpts appear in local process arguments. Chats may be saved and billed. Misconfigured Agents can use tools or access files. Actual model unverified.',
      '每题新建 Orca 对话，等待期间请勿在该对话输入。问题和引用会出现在本机进程参数中，可能留存并计费。隔离配置有误时 Agent 可能调用工具或访问文件。实际模型未核实。');
    if (!panel.hidden && catalog) {
      // Localize the current selection even if the user has yet to pick an effort.
      const selected = { model: model.value, effort: effort.value };
      showAgents(catalog, agent.value);
      if (directory) showModels(directory, selected);
    }
  }

  trigger.onclick = () => {
    const view = current();
    if (!view) return;
    translate();
    trigger.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    body.scrollTop = 0;
    resetModels();
    const cached = view.target && confirmed && sameTarget(view.target, confirmed.target);
    showCatalog(Boolean(cached));
    if (cached) {
      showAgents(confirmed.catalog, view.target.agent);
      showModels(confirmed.directory, view.target);
    }
    (cached ? agent : $('orca')).focus({ preventScroll: true });
  };
  $('back').onclick = () => close();
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target)) close(false);
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.altKey || event.metaKey || event.ctrlKey) return;
    const stops = [...panel.querySelectorAll('button:enabled, select:enabled')]
      .filter(el => el.getClientRects().length);
    if (event.target !== (event.shiftKey ? stops[0] : stops.at(-1))) return;
    event.preventDefault();
    close();
  });
  body.addEventListener('focusin', event => {
    const box = body.getBoundingClientRect(), item = event.target.getBoundingClientRect();
    if (item.bottom > box.bottom) body.scrollTop += Math.ceil(item.bottom - box.bottom);
    else if (item.top < box.top) body.scrollTop -= Math.ceil(box.top - item.top);
  });
  $('orca').onclick = () => {
    if ($('catalog').hidden) void discover();
    else if (!agent.disabled) agent.focus({ preventScroll: true });
  };
  $('refresh').onclick = () => discover(true);
  agent.onchange = () => loadModels();
  model.onchange = () => setEfforts();
  effort.onchange = updateChoice;
  $('copy').onclick = () => { if (!panel.hidden && current()) { close(false); apply(null); } };
  $('apply').onclick = () => {
    if (panel.hidden || !current() || !choice || $('catalog').hidden) return;
    confirmed = { catalog, directory, target: choice };
    close(false);
    apply(choice);
  };
  return {
    close, translate,
    reset() {
      ++generation;
      catalog = confirmed = null;
      resetModels();
      agent.replaceChildren();
      info.textContent = $('workspace').textContent = '';
    },
  };
}
