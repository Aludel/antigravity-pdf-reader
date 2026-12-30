/* Keep the reviewed conversation and transport together across async requests. */
import { apiPost } from './api.js';
import { tr } from './state.js';

export async function requestOrca(body) {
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

export function discoveryNotice() {
  return tr('Finding models may open a temporary session. Availability depends on sign-in.',
    '查找模型可能开启临时会话，实际可用性取决于登录。');
}

// Match the gateway's public text rules. Reject line breaks and bidi controls
// before putting workspace or catalog text in the UI.
function publicText(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value
    && !/^-|[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value)
    && !/(?:^|[\s"'(:=])(?:[/\\]|[a-z]:[/\\]|~\/)\S/i.test(value)
    && !/orca_session_id:|rc_[a-f0-9]{64}|\b(?:bearer\s|sk-)\S{12,}/i.test(value);
}

export function validWorkspaceName(value) {
  return publicText(value) && !/^(?:[a-z]:)?[/\\]/i.test(value);
}

export function catalogText(value) {
  return publicText(value) && !/^orca\s| --/i.test(value);
}

// A legacy label may contain a brand name or a spaced dash. This permits
// replacing or clearing the record only. IDs and visible names stay strict.
export function validStoredLabel(value) {
  if (catalogText(value)) return true;
  return publicText(value) && !/[\\/;|&$`<>]|\s--(?:\S|$)|\s-[^\s-]/.test(value)
    && !/^orca\s+(?:agent|bot|worktree|repo|terminal|orchestration|skills|status|open|help|version)\b/i.test(value);
}

export function displayName(value, fallback, id) {
  return value !== id && catalogText(value) && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._+:,()·#–—-]*$/u.test(value)
      && !/^[a-f0-9-]{32,}$/i.test(value) ? value : fallback;
}

// Extract a human-readable channel for the picker only. Never rebuild the request ID.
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
  const names = new Map();
  const key = label => label.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const rows = models.map((model, index) => {
    const source = channelFor(model.id);
    let name = displayName(model.label, '', model.id);
    if (source === 'API' || source === 'Account') {
      name = name.replace(/\s*\((?:DeepSeek\s+)?(?:API|Account)\)$/i, '');
    }
    const row = { ...model, source, name: name || tr('Model ', '模型 ') + (index + 1), unlabeled: !name };
    row.label = source ? source + ' · ' + row.name : row.name;
    const match = names.get(key(row.label));
    if (match) match.first.ambiguous = row.ambiguous = true;
    else names.set(key(row.label), { first: row, count: 1 });
    return row;
  });
  // Ordinals only distinguish manual choices. Reserve all real names first,
  // so a literal “Flash · 2” stays usable regardless of directory order.
  for (const row of rows) {
    const group = names.get(key(row.label));
    if (group.first === row) continue;
    let suffix;
    do {
      group.count++;
      suffix = ' · ' + group.count;
    } while (names.has(key(row.label + suffix)));
    row.name += suffix;
    row.label += suffix;
  }
  return rows;
}

export function effortName(level) {
  if (!level) return '';
  const known = { off: '关闭', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };
  const label = displayName(level.label, Object.hasOwn(known, level.value) ? level.value : tr('Effort', '档位'));
  return Object.hasOwn(known, level.value) ? tr(label, known[level.value]) : label;
}

export function sameTarget(a, b) {
  return a === b || Boolean(a && b &&
    ['agent', 'model', 'effort', 'revision', 'defaultVersion', 'workspace'].every(key => a[key] === b[key]));
}

export function describeTarget(fields, row, level) {
  return {
    ...fields, model: row.id, modelName: row.name, source: row.source, effort: level?.value ?? null,
    ...(row.ambiguous && { ambiguous: true }),
    ...((row.unlabeled || (level && !displayName(level.label, ''))) && { unlabeled: true }),
    get levelName() { return effortName(level); },
    get label() { return [fields.agentName, row.label, this.levelName].filter(Boolean).join(' · '); },
  };
}

export function currentChat() {
  const sidecar = window.sidecar;
  const agent = sidecar?.agent;
  const id = typeof sidecar?.conversationId === 'string' ? sidecar.conversationId.trim() : '';
  return id && typeof agent?.sendMessage === 'function' ? { id, agent, send: agent.sendMessage } : null;
}

export function chatIsCurrent(target) {
  const chat = currentChat();
  return (!chat && !target) || Boolean(chat && target && chat.id === target.id
    && chat.agent === target.agent && chat.send === target.send);
}

// The host owns model selection, including Auto and changes between turns.
// Display branding is never a provider or model override.
export function sendToAgent(chat, text) {
  return chat.send.call(chat.agent, text, chat.id);
}

export async function sendQuestionToChat(chat, text, timeout = 15000) {
  // A host can leave its acknowledgement pending indefinitely. Timeout is
  // uncertainty, not cancellation or permission to send a second message.
  let timer;
  try {
    const sent = Promise.resolve(sendToAgent(chat, text)).then(result => result !== false && result?.ok !== false, () => false);
    return await Promise.race([sent, new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout); })]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function questionEnter(event, composing = false) {
  return event.key === 'Enter' && !composing && !event.isComposing && event.keyCode !== 229 && !event.repeat;
}

export function confirmQuestionDelivery({ title, target, warning, confirm, cancel }) {
  const dialog = document.getElementById('handoff-review');
  if (document.querySelector('dialog:modal')) return Promise.resolve(false);
  for (const [id, text] of Object.entries({ title, target, warning, confirm, cancel })) {
    document.getElementById('handoff-' + id).textContent = text;
  }
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    // The close event can arrive a frame later, after a different chat has
    // reopened this shared dialog. Settle on removal of the open attribute.
    const observer = new MutationObserver(() => {
      observer.disconnect();
      resolve(!dialog.open && dialog.returnValue === 'confirm');
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  });
}
