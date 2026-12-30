/* Optional, standalone model settings. Reading the saved choice never opens
 * a model directory. The server owns the active library and workspace. */
import { emit, on } from './bus.js';
import { tr } from './state.js';
import {
  catalogText, currentChat, describeTarget, discoveryNotice, displayName, modelOptions, requestOrca,
  validStoredLabel, validWorkspaceName,
} from './question-delivery.js';

const hasStoredDefault = record => Boolean(record?.target || record?.needsChange);

function defaultWarning(choice) {
  if (choice.ambiguous) return tr('Models from this source share the same name. Pick another default or choose this model in chat.',
    '同一来源有同名模型，无法设为默认。请改选，或在本次问答中手选。');
  if (choice.unlabeled || !validWorkspaceName(choice.workspace) || !catalogText(choice.model)
      || !displayName(choice.agentName, '', choice.agent)
      || !displayName(choice.modelLabel ?? choice.modelName, '', choice.model)
      || (choice.effort !== null && (!catalogText(choice.effort) || !displayName(choice.effortLabel ?? choice.levelName, '')))) {
    return tr('This name can’t be shown reliably. Pick another default or choose this model in chat.',
      '名称无法可靠显示，不能设为默认。请改选，或在本次问答中手选。');
  }
  return '';
}

function decodeRecord(data) {
  if (data?.ok !== true || data.status) return null;
  const { version, target } = data;
  if (version !== null && (typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version))) return null;
  // Clearing leaves a version for the next save, but no destination.
  if (target === null) return { version, target };
  if (version === null || !target) return null;
  const { agent, agentName, model, modelLabel, effort, effortLabel, workspace } = target;
  // Match the seven public fields. A corrupt record cannot authorize even a clear.
  if (Object.keys(target).length !== 7 || ![agent, model].every(catalogText)
      || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(agent) || !validWorkspaceName(workspace)
      || ![agentName, modelLabel].every(validStoredLabel)
      || (effort === null ? effortLabel !== null : !catalogText(effort) || !validStoredLabel(effortLabel))) return null;
  // Keep only the version for replacing or clearing an old, unreadable default.
  if (defaultWarning(target)) return { version, target: null, needsChange: true };
  const [row] = modelOptions([{ id: model, label: modelLabel }]);
  const level = effort === null ? null : { value: effort, label: effortLabel };
  return { version, target: describeTarget({ agent, agentName, workspace, defaultVersion: version }, row, level) };
}

// Never retry a write. A settings form submits only the version it displayed.
// A read that started before a newer read or a write cannot replace its result.
export function createDefaultStore(post) {
  let record, generation = 0, writing;
  async function exchange(body, workspace) {
    const token = ++generation;
    const reading = body.op === 'default_get';
    let result;
    try {
      result = await post(body);
    } catch {
      if (token !== generation) return null;
      record = undefined;
      return { code: reading ? 'storage' : 'unconfirmed' };
    }
    if (token !== generation) return null;
    if (result?.status === 'error') {
      if (reading || ['conflict', 'storage'].includes(result.code)) record = undefined;
      return { code: result.code || 'storage' };
    }
    const next = decodeRecord(result);
    if (!next || (body.op === 'default_clear' && (hasStoredDefault(next) || !next.version || next.version === body.version))
        || (body.op === 'default_set' && (!next.target || next.target.workspace !== workspace ||
          ['agent', 'model', 'effort'].some(key => body[key] !== next.target[key])))) {
      record = undefined;
      return { code: reading ? 'storage' : 'unconfirmed' };
    }
    record = next;
    return next;
  }

  return {
    get record() { return record; },
    read() { return writing || exchange({ op: 'default_get' }); },
    async change(version, choice) {
      if (writing) return { code: 'busy' };
      if (!record || version !== record.version) return { code: 'conflict' };
      if (choice === null ? !hasStoredDefault(record)
        : !choice?.revision || choice.defaultVersion !== undefined || defaultWarning(choice)) {
        return { code: 'invalid' };
      }
      const body = choice === null ? { op: 'default_clear', version } : {
        op: 'default_set', version, agent: choice.agent, model: choice.model, effort: choice.effort, revision: choice.revision,
      };
      writing = exchange(body, choice?.workspace).finally(() => { writing = null; });
      return writing;
    },
  };
}

function available() {
  return window.__PDF_READER_STANDALONE__ === true && window.top === window && window.__pdfReaderLoadDefaults && !currentChat();
}

export const store = createDefaultStore(body => {
  if (!available()) throw new Error('Default settings unavailable');
  return requestOrca(body);
});

function feedback(code) {
  const messages = {
    reading: tr('Loading default…', '正在读取默认模型…'),
    superseded: tr('The default could not be confirmed. Reload to check it.', '未能确认当前默认模型，请重新读取。'),
    opening: tr('Loading model selector…', '正在加载模型选择器…'),
    writing: tr('Saving…', '正在保存…'),
    saved: tr('Saved. New chats use this default. Existing drafts and choices stay as shown.',
      '已保存。新对话将使用此默认模型，已有草稿和本次选择保持不变。'),
    cleared: tr('Default cleared. Current drafts and choices are unchanged.', '默认模型已清除，已有草稿和本次选择保持不变。'),
    finish: tr('Save the default or cancel editing before closing.', '请先保存默认模型或取消编辑，再完成设置。'),
    conflict: tr('Another window changed the default. Reload before editing.', '另一窗口已更改默认模型，请重新读取后再编辑。'),
    storage: tr('Could not read or save the default. Check library access and reload.',
      '无法读取或保存默认模型，请检查笔记库权限后重新读取。'),
    unconfirmed: tr('Save unconfirmed. Reload to check the current default.', '保存结果未确认，请重新读取以核对当前默认模型。'),
    unavailable: tr('Could not load the selector or connect to Orca. Try again.', '无法加载选择器或连接 Orca，请重试。'),
    timeout: tr('Orca timed out. Refresh before saving again.', 'Orca 响应超时，请刷新后再保存。'),
    workspace: tr('Workspace unavailable. Check the local Orca workspace.', '工作区不可用，请检查本机 Orca 工作区。'),
    unsupported: tr('Agent unavailable. Check the isolation list and chat support.', '此 Agent 不可用，请核对隔离名单和对话支持。'),
    stale: tr('The model directory changed. Refresh and choose again.', '模型目录已变化，请刷新后重新选择。'),
    invalid: tr('Check the agent, model and effort before saving.', '请核对 Agent、模型和档位后再保存。'),
  };
  return !code ? '' : Object.hasOwn(messages, code) ? messages[code] : messages.unavailable;
}

export function createDefaultSettings(dialog) {
  const $ = id => document.getElementById('settings-ai-' + id);
  const editor = $('editor'), group = $('group');
  const content = group.parentElement;
  let generation = 0, saved, catalog, code = '', writing = false;
  let followModels;
  const active = () => dialog.open && !group.hidden && available();
  const editing = () => active() && !editor.hidden;

  function stillHere() {
    const top = content.scrollTop, focus = document.activeElement;
    return () => top === content.scrollTop && focus === document.activeElement;
  }

  // Only scroll the settings body. When the whole section fits, expose the
  // risk text and save row too. On short screens keep the active field in view.
  function reveal(control) {
    const view = content.getBoundingClientRect();
    let section = group.getBoundingClientRect();
    if (section.height > view.height && !editor.hidden) section = editor.getBoundingClientRect();
    if (section.height <= view.height) {
      content.scrollTop += Math.min(section.top - view.top, Math.max(0, section.bottom - view.bottom + 8));
    } else if (control) {
      const last = (editor.hidden && code) || code === 'finish' ? $('status') : control;
      content.scrollTop += Math.max(section.top - view.top - 6, last.getBoundingClientRect().bottom - view.bottom + 6);
    }
    control?.focus({ preventScroll: true });
  }

  // Capture the position after the old directory has been removed. Don't
  // follow a late response after the reader has scrolled or tabbed away.
  editor.addEventListener('change', event => {
    if (event.target === $('agent')) followModels = stillHere();
    else if (event.target === $('model') || event.target === $('effort')) reveal();
  });
  editor.addEventListener('click', event => {
    if (event.target === $('refresh')) followModels = stillHere();
  });

  function render() {
    const target = saved?.target, needsChange = saved?.needsChange, loading = code === 'reading';
    document.getElementById('settings-intro').textContent = tr(
      'Reading changes apply immediately. Save the default AI model separately below.',
      '阅读设置即时生效。下方的默认问答模型需单独保存。');
    $('title').textContent = tr('AI questions · Default model', 'AI 问答 · 默认模型');
    $('jump').textContent = tr('AI model ↓', '问答模型 ↓');
    $('jump').hidden = !editor.hidden;
    $('summary').hidden = !editor.hidden;
    $('value').textContent = target ? [target.modelName, target.source, target.levelName].filter(Boolean).join(' · ')
      : needsChange ? tr('Default unavailable', '默认模型不可用')
      : saved ? tr('Not set', '未设置') : tr('Default model', '默认问答模型');
    $('detail').textContent = target ? target.agentName + tr(' · Workspace · ', ' · 工作区 · ') + target.workspace
      : needsChange ? tr('The saved name can’t be shown reliably. Change or clear this default.', '无法可靠显示已存名称，请更改或清除默认模型。')
      : saved ? tr('Choose at the first question and reuse it in this view.', '首次提问时选择，可在本窗口沿用。') : '';
    $('edit').textContent = !saved && !loading ? tr('Reload', '重新读取')
      : hasStoredDefault(saved) ? tr('Change', '更改') : tr('Choose model', '选择模型');
    $('edit').disabled = loading || writing;
    $('edit').setAttribute('aria-expanded', String(!editor.hidden));
    $('clear').textContent = tr('Clear default', '清除默认');
    $('clear').hidden = !hasStoredDefault(saved);
    $('clear').disabled = writing;
    $('discovery').textContent = saved ? discoveryNotice() : '';
    $('scope').textContent = tr('Only for standalone in-page chat in this notes library and workspace. You can switch models in chat.',
      '仅用于当前笔记库和工作区的独立页内问答。对话中可临时切换模型。');
    $('cancel').textContent = tr('Cancel', '取消');
    $('cancel').disabled = writing;
    $('save').textContent = tr('Save as default', '保存为默认');
    $('save').disabled = writing || !catalog?.choice;
    $('fields').inert = writing;
    $('status').textContent = feedback(code);
  }

  function collapse() {
    followModels = null;
    editor.hidden = $('fields').hidden = true;
    catalog?.reset();
  }

  function cancel() {
    ++generation;
    collapse();
    code = '';
    render();
    reveal($('edit'));
  }

  async function load() {
    const token = ++generation;
    saved = null;
    code = 'reading';
    render();
    const result = await store.read();
    if (token !== generation || !active()) return;
    // A newer operation owns the store. Keep this form usable without
    // trusting its previous record or publishing an obsolete selection.
    code = result ? result.code || '' : 'superseded';
    if (!code) saved = result;
    if (result) emit('reader:default', result);
    render();
  }

  $('edit').onclick = async () => {
    if (!active() || writing || !editor.hidden) return;
    if (!saved) return load();
    const token = ++generation;
    editor.hidden = false;
    code = 'opening';
    render();
    reveal(editor);
    const untouched = stillHere();
    try {
      const adapter = await window.__pdfReaderLoadOrca();
      if (token !== generation || !editing()) return;
      catalog ??= adapter.createCatalog({
        prefix: 'settings-ai-',
        validate: defaultWarning,
        active: () => editing() && !writing,
        onChoice(choice) {
          $('save').disabled = writing || !choice;
          if (choice && !writing) code = $('status').textContent = '';
          if (followModels && !$('model').parentElement.hidden) {
            if (followModels()) reveal();
            followModels = null;
          }
        },
      });
      $('fields').hidden = false;
      code = '';
      catalog.translate();
      render();
      await catalog.open(saved.target);
      if (token === generation && editing() && document.activeElement === editor && !followModels && untouched()) {
        reveal($($('agent').disabled ? 'refresh' : 'agent'));
      }
    } catch {
      if (token !== generation || !editing()) return;
      const restore = untouched();
      collapse();
      code = 'unavailable';
      render();
      if (restore) reveal($('edit'));
    }
  };

  async function change(choice) {
    if (!active() || writing || !saved) return;
    const token = ++generation;
    writing = true;
    code = 'writing';
    render();
    const top = content.scrollTop;
    const result = await store.change(saved.version, choice);
    writing = false;
    if (token !== generation || !active() || !result) return;
    const moved = content.scrollTop !== top;
    if (result.code) {
      code = result.code;
      if (!store.record || code === 'conflict') {
        saved = null;
        collapse();
        emit('reader:default', result);
      } else if (choice && ['stale', 'workspace', 'unsupported', 'timeout'].includes(code)) {
        catalog.reset();
      }
    } else {
      saved = result;
      code = choice ? 'saved' : 'cleared';
      collapse();
      emit('reader:default', result);
    }
    render();
    const focus = document.activeElement;
    if (focus && focus !== document.body && focus !== dialog && !group.contains(focus)) return;
    if (!moved) reveal($(editor.hidden ? 'edit' : 'refresh'));
  }

  $('clear').onclick = () => { if (editor.hidden && hasStoredDefault(saved)) void change(null); };
  $('save').onclick = () => { if (editing() && catalog?.choice) void change(catalog.choice); };
  $('cancel').onclick = () => { if (editing() && !writing) cancel(); };
  $('jump').onclick = () => reveal($('edit'));
  dialog.addEventListener('cancel', event => {
    if (!active() || (!editing() && !writing)) return;
    event.preventDefault();
    if (!writing) cancel();
  });
  on('state:lang', () => {
    if (!active()) return;
    if (editing()) catalog?.translate();
    render();
  });
  return {
    open() {
      group.hidden = false;
      collapse();
      void load();
    },
    close() {
      ++generation;
      group.hidden = $('jump').hidden = true;
      collapse();
    },
    blockDone() {
      if (writing) return true;
      if (!editing()) return false;
      code = 'finish';
      render();
      reveal($($('save').disabled ? 'cancel' : 'save'));
      return true;
    },
  };
}
