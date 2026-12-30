// Standalone, explicitly selected, single-question Orca delivery.
// Only the gateway knows the CLI, credentials and conversation identifiers.
import {
  describeTarget, discoveryNotice, displayName, effortName, modelOptions,
  requestOrca as request, sameTarget, validWorkspaceName,
} from './question-delivery.js';
import { tr } from './state.js';

export { effortName, modelOptions, request, sameTarget };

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
    conflict: tr('The default changed. Choose a model again.', '默认模型已变更，请重新选择。'),
    storage: tr('Could not read the default. Choose a model for this chat.', '无法读取默认模型，请为本次对话选择模型。'),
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

// Only a status read may follow an ambiguous response. In particular, a
// second "prepared" after losing the commit response is not permission to send.
export async function runTurn({ slot, target, question, excerpt, active, unchanged, onCommit, onRetry },
  post = request, pause = delay) {
  const { agent, model, effort, revision, defaultVersion } = target;
  if (defaultVersion === undefined ? !revision : revision !== undefined || !/^[0-9a-f]{64}$/.test(defaultVersion)) {
    return { code: 'invalid' };
  }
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
  let body = { ...slot, op: 'prepare', ticket: grant.ticket, agent, model, effort,
    ...(defaultVersion ? { defaultVersion } : { revision }) };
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

export function agentOptions(agents) {
  const rank = item => !item.supported ? 2 : item.default ? 0 : 1;
  return [...agents].sort((a, b) => rank(a) - rank(b));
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

// The two forms share discovery and validation, never their in-progress
// selections. A late directory response cannot revive a cancelled editor.
export function createCatalog({ prefix, active, onChoice, validate }) {
  const $ = id => document.getElementById(prefix + id);
  const agent = $('agent'), model = $('model'), effort = $('effort');
  const info = $('catalog-status');
  let generation = 0, catalog, directory, choice;
  const valid = token => token === generation && active();

  function resetModels() {
    directory = choice = null;
    model.replaceChildren();
    effort.replaceChildren();
    model.parentElement.hidden = effort.parentElement.hidden = true;
    onChoice(null);
  }

  function updateChoice() {
    const row = directory?.models.find(item => item.id === model.value);
    const level = row?.efforts.find(item => item.value === effort.value);
    const agentName = agent.selectedOptions[0]?.textContent;
    const candidate = row && describeTarget({
      agent: agent.value, agentName, workspace: catalog.workspace, revision: directory.revision,
      unlabeled: catalog.agents.find(item => item.id === agent.value)?.name !== agentName,
    }, row, level);
    const warning = candidate && validate?.(candidate);
    choice = !warning && row && (!row.efforts.length || level) ? candidate : null;
    info.textContent = warning || '';
    onChoice(choice);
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
    const match = rows.find(item => item.id === initial);
    if (match && !(preferred?.effort && !match.efforts.length)) model.value = initial;
    else {
      model.prepend(new Option(tr('Choose model', '选择模型'), ''));
      model.value = '';
    }
    setEfforts(preferred);
    if ((preferred?.revision || preferred?.defaultVersion) && !choice && !info.textContent) info.textContent = message('stale');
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
      const name = displayName(entry.name, tr('Agent ', '助手 ') + agent.length, entry.id);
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

  async function discover(preferred, refresh = false) {
    const token = ++generation;
    const selected = refresh ? agent.value : preferred?.agent;
    catalog = null;
    resetModels();
    $('workspace').textContent = '';
    agent.replaceChildren();
    agent.disabled = true;
    info.textContent = tr('Finding agents…', '正在查找 Agent…');
    try {
      const data = await request({ op: 'agents', ...(refresh && { refresh }) });
      if (!valid(token)) return;
      if (data.status === 'error') {
        info.textContent = message(data.code);
        return;
      }
      if (!validWorkspaceName(data.workspace)) {
        info.textContent = message('workspace');
        return;
      }
      showAgents(data, preferred && preferred.workspace !== data.workspace ? '' : selected);
      if (preferred && preferred.workspace !== data.workspace) info.textContent = message('workspace');
      if (agent.value) await loadModels(refresh, preferred);
    } catch {
      if (valid(token)) info.textContent = message('unavailable');
    }
  }

  function translate() {
    $('refresh').textContent = tr('Refresh', '刷新');
    $('agent-label').textContent = 'Agent';
    $('model-label').textContent = tr('Model', '模型');
    $('effort-label').textContent = tr('Effort', '推理档位');
    $('risk').textContent = tr('Leave the new Orca chat idle. Questions and excerpts appear in local process arguments. Chats may be saved and billed. Misconfigured Agents can use tools or access files. Actual model unverified.',
      '每题新建 Orca 对话，等待期间请勿在该对话输入。问题和引用会出现在本机进程参数中，可能留存并计费。隔离配置有误时 Agent 可能调用工具或访问文件。实际模型未核实。');
    if (active() && catalog) {
      // Localize the current selection even if the user has yet to pick an effort.
      const selected = { model: model.value, effort: effort.value };
      showAgents(catalog, agent.value);
      if (directory) showModels(directory, selected);
    }
  }

  $('refresh').onclick = () => { if (active()) void discover(choice, true); };
  agent.onchange = () => { if (active()) void loadModels(); };
  model.onchange = () => { if (active()) setEfforts(); };
  effort.onchange = () => { if (active()) updateChoice(); };
  return {
    translate,
    get choice() { return choice; },
    snapshot() { return { catalog, directory, target: choice }; },
    open(preferred, cached) {
      if (!active()) return;
      if (!cached) return discover(preferred);
      showAgents(cached.catalog, preferred.agent);
      showModels(cached.directory, preferred);
    },
    reset() {
      ++generation;
      catalog = null;
      resetModels();
      agent.replaceChildren();
      agent.disabled = true;
      info.textContent = $('workspace').textContent = '';
    },
  };
}

export function createPicker({ apply, current, resize, defaults }) {
  const panel = $('channel-popover'), trigger = $('channel');
  const body = panel.querySelector('.chat-picker-body');
  let confirmed;
  const catalog = createCatalog({
    prefix: 'reader-chat-',
    active: () => !panel.hidden && current(),
    onChoice(choice) {
      $('apply').disabled = !choice;
      $('target').textContent = choice?.label || '';
      const switching = choice && $('log').childElementCount && !sameTarget(current()?.target, choice);
      $('change').hidden = !switching;
      $('change').textContent = switching ? tr('Changing the destination clears this view’s history.',
        '切换目标将清空本窗口的记录。') : '';
      if (!panel.hidden) resize();
    },
  });

  function showCatalog(open) {
    $('catalog').hidden = $('confirmation').hidden = !open;
    $('discovery').hidden = open;
    $('orca').setAttribute('aria-expanded', String(open));
    resize();
  }

  function close(restore = true) {
    panel.hidden = true;
    catalog.reset();
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus({ preventScroll: true });
    resize();
  }

  function showDefault() {
    const view = current();
    const saved = view?.saved?.target;
    const discovery = $('discovery');
    discovery.textContent = discoveryNotice();
    if (view?.target?.defaultVersion) {
      // The compact trigger can truncate long names. Let touch users check
      // the full saved destination without initiating model discovery.
      const label = document.createElement('strong');
      label.textContent = (view.invalid ? tr('Previous default · ', '原默认 · ') : tr('Default · ', '默认 · '))
        + view.target.label + ' · ' + view.target.workspace;
      discovery.prepend(label, document.createElement('br'));
    }
    const restore = $('restore-default');
    restore.hidden = !saved || sameTarget(view?.target, saved);
    restore.textContent = restore.hidden ? '' : tr('Restore default · ', '恢复默认 · ') + saved.label + ' · ' + saved.workspace;
    if (!restore.hidden && $('log').childElementCount) warnOnSwitch(restore);
    if (!panel.hidden) resize();
  }

  function warnOnSwitch(button) {
    const note = document.createElement('small');
    note.textContent = tr('Clears this view’s history', '会清空本窗口记录');
    button.append(document.createElement('br'), note);
  }

  function translate() {
    $('channel-title').textContent = defaults ? tr('Choose AI · This chat', '选择 AI · 本次') : tr('Choose AI', '选择 AI');
    $('back').setAttribute('aria-label', tr('Close chooser', '关闭选择器'));
    $('orca').textContent = tr('Orca · Choose model', 'Orca · 选择模型');
    $('copy').textContent = tr('Switch to MCP copy', '切换到 MCP 复制');
    if (current()?.target && $('log').childElementCount) warnOnSwitch($('copy'));
    $('apply').textContent = tr('Use this model', '使用此模型');
    catalog.translate();
    showDefault();
  }

  trigger.onclick = () => {
    const view = current();
    if (!view) return;
    translate();
    trigger.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    body.scrollTop = 0;
    const cached = !view.invalid && view.target && confirmed && sameTarget(view.target, confirmed.target);
    showCatalog(Boolean(cached));
    if (cached) catalog.open(view.target, confirmed);
    $(cached ? 'agent' : 'orca').focus({ preventScroll: true });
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
    if ($('catalog').hidden) {
      showCatalog(true);
      void catalog.open(current()?.target);
    } else if (!$('agent').disabled) $('agent').focus({ preventScroll: true });
  };
  $('copy').onclick = () => { if (!panel.hidden && current()) { close(false); apply(null); } };
  $('restore-default').onclick = () => {
    const target = current()?.saved?.target;
    if (panel.hidden || !target || $('restore-default').hidden) return;
    close(false);
    apply(target);
  };
  $('apply').onclick = () => {
    if (panel.hidden || !current() || !catalog.choice || $('catalog').hidden) return;
    confirmed = catalog.snapshot();
    close(false);
    apply(confirmed.target);
  };
  return {
    close, translate, showDefault,
    reset() {
      confirmed = null;
      catalog.reset();
      $('restore-default').textContent = '';
      $('restore-default').hidden = true;
    },
  };
}
