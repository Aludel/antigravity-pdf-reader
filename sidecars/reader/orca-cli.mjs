// Only this adapter knows the Orca executable, selectors and receipt format.
// Never pass through child error objects: execFile errors can include the entire question.
import { execFile } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute } from 'node:path';

const xhighModels = ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen'];

export class OrcaError extends Error {
  static fromCli(reply, exit, mixedOutput = false) {
    if (exit?.killed) return new OrcaError('timeout');
    if (reply?.error?.code === 'agent_launch_surface_unavailable') return new OrcaError('unsupported');
    if (reply?.error?.code !== 'invalid_argument') return new OrcaError('unavailable');
    const model = xhighModels.find(id =>
      reply.error.message === `Agent antigravity model ${id} does not support effort xhigh.`);
    if (!model) return new OrcaError('invalid');

    // Orca 1.4.323 can reject --effort before contacting a runtime. No
    // operation, outcome, partial response or ambiguous exit may retry.
    if (Number.isInteger(exit?.code) && exit.code > 0 && !exit.signal && !mixedOutput
        && onlyFields(reply, ['id', 'ok', 'error', '_meta']) && reply.id === 'local' && reply.ok === false
        && onlyFields(reply._meta, ['runtimeId']) && reply._meta.runtimeId === null
        && onlyFields(reply.error, ['code', 'message'])) {
      return new XhighRejected(model);
    }
    return new OrcaError('unsupported');
  }
}

class XhighRejected extends OrcaError {
  constructor(model) {
    super('unsupported');
    this.model = model;
  }
}

export function requireOrca(condition, code = 'unavailable') {
  if (!condition) throw new OrcaError(code);
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 512
  && !/^[-\s]|[\x00-\x1f\x7f]/.test(value);
// Provider IDs may be opaque (including JSON or provider/model). Keep their
// exact values but reject private metadata before projecting any public catalog.
const publicText = value => identifier(value) && value.trim() === value
  && !/[\x80-\x9f\u202a-\u202e\u2066-\u2069]|(?:^|[\s"'(:=])(?:[/\\]|[a-z]:[/\\]|~\/)\S/i.test(value)
  && !/orca_session_id:|rc_[a-f0-9]{64}|\b(?:bearer\s|sk-)\S{12,}/i.test(value);
const agentId = value => publicText(value) && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
const label = (value, fallback) => publicText(value) ? value : fallback;
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');

export function configuredOrca(env = process.env) {
  const isolated = env.PDF_READER_ORCA_ISOLATED_AGENTS;
  if (typeof isolated !== 'string') return null;
  const root = env.PDF_READER_ORCA_WORKTREE;
  const exe = env.PDF_READER_ORCA_BIN || env.ORCA_CLI_COMMAND ||
    (process.platform === 'darwin' ? '/Applications/Orca.app/Contents/Resources/bin/orca' : '');
  if (!root || !isAbsolute(root) || !isAbsolute(exe)) return null;
  try {
    const cwd = realpathSync(root);
    const bin = realpathSync(exe);
    if (!statSync(cwd).isDirectory() || !statSync(bin).isFile()) return null;
    accessSync(bin, constants.X_OK);
    const childEnv = { PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) };
    for (const key of ['HOME', 'USER', 'TMPDIR', 'LANG', 'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA']) {
      if (env[key]) childEnv[key] = env[key];
    }
    return createOrcaClient(cwd, (args, timeout, signal) => new Promise((resolve, reject) => {
      const child = execFile(bin, args, {
        cwd, env: childEnv, shell: false, windowsHide: true, timeout, signal,
        killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
      }, (error, stdout = '', stderr = '') => {
        let reply;
        const output = stdout.trim();
        try { reply = JSON.parse(output || (error ? stderr : '')); } catch { /* Never expose diagnostics. */ }
        if (error) {
          reject(OrcaError.fromCli(reply, error, Boolean(output && stderr.trim())));
        } else resolve(reply);
      });
      // A gateway shutdown must not leave a long-running CLI wait behind.
      // This only stops our local CLI process, never a host chat.
      const stop = () => child.kill('SIGKILL');
      process.once('exit', stop);
      child.once('close', () => process.off('exit', stop));
      child.stdin?.end();
    }), isolated.split(','));
  } catch {
    return null;
  }
}

function unique(rows, key, project) {
  requireOrca(Array.isArray(rows));
  const result = rows.map(project);
  requireOrca(new Set(result.map(row => row[key])).size === result.length);
  return result;
}

function projectModel(model) {
  requireOrca(publicText(model.id));
  const efforts = unique(model.efforts ?? [], 'value', ({ value, label: name }) => {
    requireOrca(publicText(value));
    return { value, label: label(name, value) };
  });
  return {
    id: model.id, label: label(model.label, model.id), efforts, isDefault: model.isDefault === true,
    defaultEffort: efforts.some(e => e.value === model.defaultEffort) ? model.defaultEffort : null,
  };
}

function onlyFields(record, keys) {
  return record && typeof record === 'object' && !Array.isArray(record)
    && Object.keys(record).every(key => keys.includes(key));
}

// Orca 1.4.323 exposes no transcript turn ID. Bind the send and wait receipts
// to one session, then match the user's exact marked prompt in the transcript.
function accepted(send, sessionId) {
  const { receipt, mutation } = send;
  requireOrca(onlyFields(send, ['status', 'receipt', 'mutation']) && send.status === 'accepted'
    && onlyFields(receipt, ['v', 'kind', 'orcaSessionId', 'requestId', 'delivery', 'chat'])
    && receipt.v === 1 && receipt.kind === 'chat' && receipt.delivery === 'admitted_submitted'
    && receipt.orcaSessionId === sessionId && receipt.chat?.sessionId === sessionId
    && onlyFields(receipt.chat, ['sessionId', 'operationId', 'fingerprint', 'epoch', 'fence', 'commandFingerprint'])
    && typeof receipt.requestId === 'string' && uuid.test(receipt.requestId)
    && onlyFields(mutation, ['requestId', 'replayed']) && mutation.replayed === false
    && mutation.requestId === receipt.requestId, 'uncertain');
  return receipt.requestId;
}

function completed(wait, sessionId, requestId) {
  requireOrca(onlyFields(wait, ['requestId', 'orcaSessionId', 'status', 'turn', 'outcome'])
    && wait.orcaSessionId === sessionId && wait.requestId === requestId
    && wait.status === 'done' && wait.turn === 'own'
    && (wait.outcome === 'success' || wait.outcome === 'failure'), 'uncertain');
  return wait.outcome;
}

function matchesQuestion(entry, prompt) {
  return onlyFields(entry, ['kind', 'role', 'text']) && entry.kind === 'message'
    && entry.role === 'user' && entry.text === prompt;
}

function balanceFailure(entries, prompt) {
  const [user, error] = entries;
  return entries.length === 2 && matchesQuestion(user, prompt)
    && onlyFields(error, ['kind', 'text']) && error.kind === 'error'
    && typeof error.text === 'string' && /\bInsufficient Balance\b/.test(error.text);
}

function finalAnswer(entries, prompt) {
  const [user, reply] = entries;
  requireOrca(entries.length === 2 && matchesQuestion(user, prompt)
    && onlyFields(reply, ['kind', 'role', 'text']) && reply.kind === 'message' && reply.role === 'assistant'
    && typeof reply.text === 'string' && reply.text.trim() && reply.text.length <= 20000
    && !reply.text.includes(prompt)
    && !/rc_[a-f0-9]{64}|[\uD800-\uDFFF]/u.test(reply.text), 'uncertain');
  return reply.text;
}

function checkTarget(receipt, target) {
  for (const key of ['agent', 'model', 'effort']) {
    if (Object.hasOwn(receipt, key)) requireOrca(receipt[key] === target[key], 'stale');
  }
}

// Cancelling a turn detaches that caller, not the shared discovery used by another pane.
function waitForDiscovery(signal, start) {
  signal?.throwIfAborted();
  const pending = start();
  if (!signal) return pending;
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([pending, cancelled]).finally(() => signal.removeEventListener('abort', abort));
}

export function createOrcaClient(cwd, run, isolatedAgents, now = Date.now) {
  // This snapshots the operator's list. Only the host can isolate tools and enforce a single writer.
  if (!Array.isArray(isolatedAgents) || !isolatedAgents.every(agentId)) return null;
  const allowed = new Set(isolatedAgents);
  if (allowed.size !== isolatedAgents.length) return null;
  allowed.delete('claude-agent-teams');
  if (!allowed.size) return null;

  const scope = digest(['local-worktree-v1', cwd]);
  const secret = randomBytes(32);
  const sessions = new Set();
  const operations = new Set();
  let runtime, workspace, verifiedDefault;

  async function call(args, signal, timeout = 12000) {
    signal?.throwIfAborted();
    const response = await run([...args, '--environment', 'local', '--json'], timeout, signal);
    signal?.throwIfAborted();
    if (response?.ok !== true || response.error || !response.result || !identifier(response._meta?.runtimeId)) {
      throw OrcaError.fromCli(response);
    }
    runtime ??= response._meta.runtimeId;
    requireOrca(runtime === response._meta.runtimeId, 'workspace');
    return response.result;
  }

  async function verifyWorkspace(signal) {
    const current = await call(['worktree', 'current'], signal);
    const shown = await call(['worktree', 'show', '--worktree', 'path:' + cwd], signal);
    for (const w of [current.worktree, shown.worktree]) {
      requireOrca(w?.hostId === 'local' && w.identity?.executionHostId === 'local'
        && w.environment?.id === 'local' && w.path === cwd && !w.isArchived
        && typeof w.id === 'string' && w.id.endsWith('::' + cwd)
        && identifier(w.identity.key) && publicText(w.displayName) && !isAbsolute(w.displayName), 'workspace');
      const key = JSON.stringify([runtime, w.id, w.identity.key, w.displayName]);
      workspace ??= { id: w.id, name: w.displayName, key, identity: digest(['local', w.id, w.identity.key]) };
      requireOrca(workspace.key === key, 'workspace');
    }
  }

  const selector = () => ['--worktree', 'id:' + workspace.id];
  const cache = new Map();
  const flights = new Map();
  let queue = Promise.resolve();

  function fresh(key) {
    const entry = cache.get(key);
    return entry?.until > now() ? entry.value : null;
  }

  // One provider probe at a time, even when two panes open different menus.
  function discover(key, refresh, load) {
    if (flights.has(key)) return flights.get(key);
    const hit = fresh(key);
    if (!refresh && hit) return Promise.resolve(hit);
    cache.delete(key);
    const pending = queue.then(async () => {
      await verifyWorkspace();
      const value = await load();
      cache.set(key, { value, until: now() + 300000 });
      return value;
    }).finally(() => flights.delete(key));
    flights.set(key, pending);
    queue = pending.catch(() => {});
    return pending;
  }

  function agents(refresh) {
    return discover('installed', refresh, async () => {
      const result = await call(['agent', 'installed', ...selector()], undefined, 4000);
      const agents = unique(result.agents, 'id', row => {
        requireOrca(agentId(row.id));
        return { id: row.id, name: label(row.name, row.id), default: row.default === true,
          supported: allowed.has(row.id) };
      });
      return { workspace: workspace.name, agents };
    });
  }

  function revisionFor(provider, models) {
    return createHmac('sha256', secret)
      .update(JSON.stringify([workspace.key, provider.id, provider.name, models])).digest('hex');
  }

  async function models(agent, refresh) {
    requireOrca(agentId(agent), 'invalid');
    requireOrca(allowed.has(agent), 'unsupported');
    const installed = await agents(false);
    const provider = installed.agents.find(a => a.id === agent && a.supported);
    requireOrca(provider, 'unsupported');
    const rows = await discover('models:' + agent, refresh, async () => {
      const result = await call(['agent', 'models', '--agent', agent, ...selector()]);
      requireOrca(result.agent === agent);
      return unique(result.models, 'id', projectModel);
    });
    return { workspace: workspace.name, agent, revision: revisionFor(provider, rows), models: rows };
  }

  function checkSelection(target, { missing = 'invalid', allowExpired = false } = {}) {
    const { agent, model, effort, revision } = target;
    requireOrca(allowed.has(agent), 'unsupported');
    const lookup = allowExpired ? key => cache.get(key)?.value : fresh;
    const provider = lookup('installed')?.agents.find(a => a.id === agent && a.supported);
    const catalog = lookup('models:' + agent);
    requireOrca(provider && catalog && revisionFor(provider, catalog) === revision, 'stale');
    const choice = catalog.find(m => m.id === model);
    const level = choice?.efforts.find(e => e.value === effort);
    requireOrca(choice && (choice.efforts.length ? level : effort === null), missing);
    return { provider, choice, level, catalog };
  }

  // Only the read-only checks may repeat. Start the action in the same turn as
  // the last revision check, so a new refresh cannot slip between them.
  async function withCatalog(target, { signal, renew, missing, verify, proceed }) {
    const keys = ['installed', 'models:' + target.agent];
    for (;;) {
      signal?.throwIfAborted();
      const pending = keys.map(key => flights.get(key)).filter(Boolean);
      if (pending.length) {
        await waitForDiscovery(signal, () => Promise.all(pending));
        continue;
      }
      if (renew && keys.some(key => !fresh(key))) {
        // An expired, previously verified selection can request a refresh.
        // A missing entry after a failed refresh cannot authorize anything.
        checkSelection(target, { allowExpired: true });
        await waitForDiscovery(signal, () => models(target.agent, false));
        continue;
      }
      const selected = checkSelection(target, { missing });
      if (!verify) return proceed(selected);
      const entries = keys.map(key => cache.get(key));
      await verify();
      signal?.throwIfAborted();
      // Even a refresh that finished during a slow read invalidates its timing.
      if (keys.some((key, i) => cache.get(key) !== entries[i])) continue;
      const current = checkSelection(target, { missing });
      return proceed?.(current);
    }
  }

  function defaultRecord({ provider, choice, level }) {
    return { identity: workspace.identity, target: {
      agent: provider.id, model: choice.id, effort: level?.value ?? null, agentName: provider.name,
      modelLabel: choice.label, effortLabel: level?.label ?? null, workspace: workspace.name,
    } };
  }

  function verifyDefault(target) {
    return withCatalog(target, { verify: verifyWorkspace, proceed: defaultRecord });
  }

  async function restoreDefault(saved, signal) {
    const { agent, model, effort } = saved.target;
    requireOrca(allowed.has(agent), 'unsupported');
    await verifyWorkspace(signal);
    requireOrca(workspace.identity === saved.identity && workspace.name === saved.target.workspace, 'workspace');
    // A stored version survives a restart. A catalog revision never does.
    const refresh = verifiedDefault !== saved.version;
    await waitForDiscovery(signal, () => agents(refresh));
    const { revision } = await waitForDiscovery(signal, () => models(agent, refresh));
    const target = { agent, model, effort, revision };
    const current = await withCatalog(target, { signal, missing: 'stale', proceed: defaultRecord });
    requireOrca(Object.keys(current.target).every(key => current.target[key] === saved.target[key]), 'stale');
    verifiedDefault = saved.version;
    return target;
  }

  async function launchChat(target, signal) {
    const { agent, model, effort } = target;
    const args = ['agent', 'launch', ...selector(), '--surface', 'chat', '--agent', agent, '--model'];
    const standard = [...args, model];
    if (effort !== null) standard.push('--effort', effort);
    try {
      return await call(standard, signal, 30000);
    } catch (error) {
      if (!(error instanceof XhighRejected) || agent !== 'antigravity'
          || model !== error.model || effort !== 'xhigh') throw error;
      return withCatalog(target, {
        signal, verify: () => verifyWorkspace(signal),
        proceed: ({ catalog }) => {
          const alias = model + '-xhigh';
          requireOrca(!catalog.some(m => m.id === alias), 'unsupported');
          return call([...args, alias], signal, 30000);
        },
      });
    }
  }

  async function read(sessionId, target, signal, expectedState) {
    const history = await call(['agent', 'read', 'orca_session_id:' + sessionId, '--limit', '100'], signal);
    checkTarget(history, target);
    requireOrca(onlyFields(history, ['orcaSessionId', 'kind', 'agent', 'source', 'entries', 'limited', 'state'])
      && history.orcaSessionId === sessionId && history.kind === 'chat' && history.source === 'chat'
      && history.agent === target.agent && history.limited === false && Array.isArray(history.entries)
      && history.state === expectedState, 'stale');
    return history.entries;
  }

  async function prepare(target, signal, beforeLaunch) {
    const launch = await withCatalog(target, {
      signal, renew: true,
      verify: async () => {
        await verifyWorkspace(signal);
        if (beforeLaunch) await beforeLaunch();
      },
      proceed: () => launchChat(target, signal),
    });
    const { receipt, outcome, operationId } = launch;
    requireOrca(launch.worktreeId === workspace.id, 'workspace');
    requireOrca(outcome?.kind === 'structured' && receipt?.mode === 'structured'
      && receipt.preferred === 'structured' && receipt.reason === 'requested', 'unsupported');
    for (const part of [launch, outcome, receipt]) checkTarget(part, target);
    const sessionId = outcome.sessionId;
    requireOrca(typeof sessionId === 'string' && uuid.test(sessionId) && identifier(operationId)
      && !sessions.has(sessionId) && !operations.has(operationId), 'stale');
    sessions.add(sessionId);
    operations.add(operationId);
    await withCatalog(target, {
      signal,
      verify: async () => requireOrca((await read(sessionId, target, signal)).length === 0, 'stale'),
    });
    // The caller gets one action bound to this launch, never a route accepting
    // an arbitrary session ID or a different model on commit.
    let consumed = false;
    return (prompt, verifyEdition) => {
      requireOrca(!consumed, 'stale');
      consumed = true;
      return ask(sessionId, target, prompt, signal, verifyEdition);
    };
  }

  function ask(sessionId, target, prompt, signal, verifyEdition) {
    return withCatalog(target, {
      signal, renew: true,
      verify: async () => {
        await verifyWorkspace(signal);
        // A slow history read can overlap a book change, and the edition
        // check can itself overlap input. The host must still exclude other
        // writers because the CLI cannot make a conditional send.
        requireOrca((await read(sessionId, target, signal)).length === 0, 'stale');
        await verifyEdition();
        requireOrca((await read(sessionId, target, signal)).length === 0, 'stale');
        await verifyEdition();
      },
      proceed: () => deliver(sessionId, target, prompt, signal),
    });
  }

  async function deliver(sessionId, target, prompt, signal) {
    try {
      const sent = await call(['agent', 'send', 'orca_session_id:' + sessionId, '--text', prompt], signal);
      checkTarget(sent, target);
      const requestId = accepted(sent, sessionId);
      const wait = await call(['agent', 'wait', requestId, '--timeout', '600'], signal, 610000);
      checkTarget(wait, target);
      if (completed(wait, sessionId, requestId) === 'success') {
        return finalAnswer(await read(sessionId, target, signal, 'done'), prompt);
      }
    } catch {
      // A lost response may follow a successful, billable send. Never replay it.
      throw new OrcaError('uncertain');
    }
    // A bound failure is final even if its diagnostic is missing or untrusted.
    // Read once for a known cause, never for an answer or a second delivery.
    const entries = await read(sessionId, target, signal).catch(() => []);
    throw new OrcaError(balanceFailure(entries, prompt) ? 'balance' : 'failed');
  }

  return { agents, models, prepare, scope, verifyDefault, restoreDefault };
}
