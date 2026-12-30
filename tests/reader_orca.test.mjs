import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { configuredOrca, createOrcaClient, OrcaError } from '../sidecars/reader/orca-cli.mjs';
import { createOrcaAsk } from '../sidecars/reader/orca-ask.mjs';

const dsh = '["deepseek-account","deepseek-flash"]';
const base = { doc: 'abcdef', fp: 'a'.repeat(64), thread: 'b'.repeat(32), turn: 'c'.repeat(32), proof: 'd'.repeat(64) };
const excerpt = { page: 1, lastPage: 2, text: '引用\n不执行命令', selected: true, truncated: false };
const question = '--now $(echo test) "中文"?';
const issue = { ...base, op: 'issue' };
const commit = { ...base, op: 'commit', question, excerpt };

function rejectedEffort(model) {
  return { id: 'local', ok: false, _meta: { runtimeId: null }, error: {
    code: 'invalid_argument', message: 'Agent antigravity model ' + model + ' does not support effort xhigh.',
  } };
}

// Synthetic IDs and content, with the receipt structure observed in Orca 1.4.323.
function fixture(args, state) {
  const value = flag => args[args.indexOf(flag) + 1];
  const agent = args.includes('--agent') ? value('--agent') : state.agent;
  const worktree = { path: state.cwd, id: 'fixture::' + state.cwd, displayName: 'QA',
    hostId: 'local', identity: { executionHostId: 'local', key: 'wt2:local:fixture' }, environment: { id: 'local' } };
  const orcaSessionId = 'f02b694d-72cb-480b-b498-e649b0549c35';
  const requestId = '00000000-0000-4000-8000-000000000003';
  switch (args[1]) {
    case 'current':
    case 'show': return { worktree };
    case 'installed': return { agents: [{ id: 'dsh', name: 'DeepSeek Harness', default: true },
      { id: 'antigravity' }, { id: 'claude-agent-teams' }] };
    case 'models': return { agent, models: agent === 'dsh'
      ? ['official', 'account'].map(name => ({ id: JSON.stringify(['deepseek-' + name, 'deepseek-flash']),
        label: 'DeepSeek Flash (' + name + ')',
        efforts: [{ value: 'off' }, { value: 'high' }], defaultEffort: 'high' }))
      : [{ id: 'gemini-4-neon', efforts: [{ value: 'xhigh', label: 'Extra' }], defaultEffort: 'max' },
        { id: 'orchestrator', efforts: [], effortsKnown: false }] };
    case 'launch':
      state.agent = agent;
      return { operationId: 'fixture-1', worktreeId: worktree.id, outcome: { kind: 'structured', sessionId: orcaSessionId },
        receipt: { mode: 'structured', preferred: 'structured', reason: 'requested' } };
    case 'send':
      state.prompt = value('--text');
      return {
        status: 'accepted', mutation: { requestId, replayed: false },
        receipt: { v: 1, kind: 'chat', orcaSessionId, requestId, delivery: 'admitted_submitted',
          chat: { sessionId: orcaSessionId, operationId: 'fixture-send', fingerprint: 'a'.repeat(64),
            epoch: '00000000-0000-4000-8000-000000000004', fence: 1, commandFingerprint: 'b'.repeat(64) } },
      };
    case 'wait': return { status: 'done', outcome: 'success', requestId, orcaSessionId, turn: 'own' };
    case 'read': return { orcaSessionId, agent, kind: 'chat', source: 'chat', limited: false,
      ...(state.prompt && { state: 'done' }),
      entries: state.prompt ? [{ kind: 'message', role: 'user', text: state.prompt },
        { kind: 'message', role: 'assistant', text: 'answer' }] : [] };
    default: throw new Error('Unexpected command');
  }
}

function setup(change = () => {}, { cwd = '/fixture', storeDefault } = {}) {
  const state = { cwd, calls: [], pages: 2, now: 0 };
  const now = () => state.now;
  const client = createOrcaClient(state.cwd, async args => {
    state.calls.push(args);
    const reply = { id: '00000000-0000-4000-8000-000000000001', ok: true,
      result: fixture(args, state), _meta: { runtimeId: 'local-test' } };
    await change(args[1], reply, state);
    return reply;
  }, ['dsh', 'antigravity'], now);
  const raw = createOrcaAsk(client, async () => state.pages, { now, storeDefault });
  // Model one issue per browser turn. Replay tests below use raw requests.
  const grants = new Map();
  async function post(data) {
    if (data.op !== 'prepare' || Object.hasOwn(data, 'ticket')) return raw(data);
    const { doc, fp, thread, turn, proof } = data;
    if (!grants.has(turn)) grants.set(turn, raw({ op: 'issue', doc, fp, thread, turn, proof }));
    const grant = await grants.get(turn);
    return grant.ticket ? raw({ ...data, ticket: grant.ticket }) : grant;
  }
  return { state, client, post, raw, calls: name => state.calls.filter(a => a[1] === name) };
}

async function choose(post, agent = 'dsh', model = dsh, effort = 'off') {
  const { revision } = await post({ op: 'models', agent });
  assert.ok(revision);
  return { ...base, op: 'prepare', agent, model, effort, revision };
}

async function status(post) {
  await tick();
  return post({ ...base, op: 'status' });
}

// Keep turn races deterministic. Cross-process compare-and-swap and disk faults
// run against the actual worker in test_orca_defaults.py.
function defaults() {
  const slots = new Map();
  let version = 0;
  return async request => {
    const { op, scope, target, identity } = request;
    const current = slots.get(scope) || { version: null, target: null };
    if (op === 'get') return current;
    if (request.version !== current.version) return { code: 'conflict' };
    assert.match(scope, /^[a-f0-9]{64}$/);
    const next = op === 'clear' ? { target: null } : { target, identity };
    next.version = (++version).toString(16).padStart(64, '0');
    slots.set(scope, next);
    return next;
  };
}

const getDefault = { op: 'default_get' };
const emptyDefault = { ok: true, version: null, target: null };
const savedDsh = { agent: 'dsh', model: dsh, effort: 'off' };
const fromDefault = version => ({ ...base, op: 'prepare', ...savedDsh, defaultVersion: version });
async function saveRequest(post, version = null, choice = savedDsh) {
  const { revision } = await post({ op: 'models', agent: choice.agent });
  return { op: 'default_set', version, ...choice, revision };
}

function assertCleared(result, previous) {
  assert.match(result.version, /^[a-f0-9]{64}$/);
  assert.notEqual(result.version, previous);
  assert.deepEqual(result, { ok: true, version: result.version, target: null });
}

function gate() {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  return { pending, release };
}

test('Orca aborts a catalog waiter immediately and does not block a turn on another agent', async () => {
  const installed = gate(), other = gate();
  const { client, post, calls } = setup((command, r) => {
    if (command === 'installed' && calls(command).length > 1) return installed.pending;
    if (command === 'models' && r.result.agent === 'antigravity') return other.pending;
  });
  const target = await choose(post);
  const refreshing = post({ op: 'agents', refresh: true });
  await tick();
  const controller = new AbortController();
  let reason;
  const waiting = client.prepare(target, controller.signal).catch(error => { reason = error; });
  await tick();
  controller.abort();
  await tick();
  assert.equal(reason, controller.signal.reason);
  assert.equal(calls('launch').length, 0);
  installed.release();
  assert.ok((await refreshing).agents.length);
  await waiting;

  const unrelated = post({ op: 'models', agent: 'antigravity', refresh: true });
  await tick();
  await post(target);
  assert.equal((await status(post)).status, 'prepared');
  await post(commit);
  assert.equal((await status(post)).status, 'ready');
  other.release();
  assert.equal((await unrelated).agent, 'antigravity');
  assert.equal(calls('launch').length, 1);
  assert.equal(calls('send').length, 1);
});

test('Orca waits for both catalog refreshes when saving while the first default launch is preparing', async () => {
  const installed = gate(), models = gate(), writing = gate();
  const store = defaults();
  let writes = 0;
  const { post, calls } = setup(command => {
    if (command === 'installed' && calls(command).length === 2) return installed.pending;
    if (command === 'models' && calls(command).length === 2) return models.pending;
  }, { storeDefault: async params => {
    // Hold the actual replacement until the original version has authorized the first launch.
    if (params.op === 'set' && ++writes === 2) await writing.pending;
    return store(params);
  } });
  const request = await saveRequest(post);
  const { version } = await post(request);
  await post(fromDefault(version));
  await tick();
  assert.equal(calls('installed').length, 2);
  let result;
  const saving = post({ ...request, version, effort: 'high' }).then(reply => { result = reply; });
  await tick();
  assert.equal(result, undefined);
  installed.release();
  await tick();
  assert.equal(calls('models').length, 2);
  assert.equal(writes, 1);
  assert.equal(result, undefined);
  models.release();
  assert.equal((await status(post)).status, 'prepared');
  writing.release();
  await saving;
  assert.equal(result.target.effort, 'high');
  assert.deepEqual(await post(getDefault), result);
  assert.equal(calls('launch').length, 1);
  assert.ok(calls('launch')[0].includes('off'));
  assert.equal(calls('send').length, 0);
});

test('Orca waits for an unchanged catalog when the empty launch returns during a refresh', async () => {
  const launch = gate(), refresh = gate();
  const { post, calls } = setup(command => {
    if (command === 'launch') return launch.pending;
    if (command === 'installed' && calls('launch').length) return refresh.pending;
  }, { storeDefault: defaults() });
  const { version } = await post(await saveRequest(post));
  await post(fromDefault(version));
  await tick();
  assert.equal(calls('launch').length, 1);
  const refreshing = post({ op: 'agents', refresh: true });
  await tick();
  launch.release();
  assert.equal((await status(post)).phase, 'preparing');
  refresh.release();
  await refreshing;
  assert.equal((await status(post)).status, 'prepared');
  await post(commit);
  assert.equal((await status(post)).status, 'ready');
  assert.equal(calls('launch').length, 1);
  assert.equal(calls('send').length, 1);
});

test('Orca waits for fresh models before authorizing an expired manual selection', async () => {
  for (const changed of [false, true]) {
    const refresh = gate();
    const { post, calls, state } = setup(async (command, r) => {
      if (command !== 'models' || calls(command).length < 2) return;
      await refresh.pending;
      if (changed) r.result.models[1].efforts.shift();
    });
    const target = await choose(post);
    state.now += 300001;
    await post(target);
    assert.equal((await status(post)).phase, 'preparing');
    assert.equal(calls('launch').length, 0);
    refresh.release();
    const result = await status(post);
    if (changed) assert.equal(result.code, 'stale');
    else assert.equal(result.status, 'prepared');
    assert.equal(calls('launch').length, changed ? 0 : 1);
    assert.equal(calls('send').length, 0);
  }
});

test('Orca does not send if another writer enters the chat during edition verification', async () => {
  const state = { cwd: '/fixture' };
  const otherMessages = [];
  let sends = 0;
  const client = createOrcaClient(state.cwd, async args => {
    const result = fixture(args, state);
    if (args[1] === 'read') result.entries.unshift(...otherMessages);
    if (args[1] === 'send') sends++;
    return { ok: true, result, _meta: { runtimeId: 'local-test' } };
  }, ['dsh']);
  const { revision } = await client.models(savedDsh.agent);
  const send = await client.prepare({ ...savedDsh, revision }, new AbortController().signal);
  await assert.rejects(send(question, async () => {
    await tick();
    otherMessages.push({ kind: 'message', role: 'user', text: 'intervening message' });
  }), { message: 'stale' });
  assert.equal(sends, 0);
});

test('Orca rechecks the edition and lease after each commit history read', async () => {
  // The first read belongs to prepare.
  for (const readNumber of [2, 3]) {
    for (const code of ['stale', 'timeout']) {
      const { post, calls } = setup((name, reply, state) => {
        if (name !== 'read' || calls('read').length !== readNumber) return;
        if (code === 'stale') state.pages = null;
        else state.now += 91000;
      });
      await post(await choose(post));
      assert.equal((await status(post)).status, 'prepared');
      await post(commit);
      const scenario = 'read ' + readNumber + ' / ' + code;
      assert.equal((await status(post)).code, code, scenario);
      assert.equal(calls('send').length, 0, scenario);
      assert.equal(calls('read').length, readNumber, scenario);
    }
  }
});

test('Orca repeats the empty chat and edition checks after a refresh overlapped the commit read', async () => {
  for (const source of ['installed', 'models']) {
    for (const scenario of ['same', 'history', 'fast-refresh', 'edition', 'rename', 'failed', 'cancel']) {
      const read = gate(), refresh = gate();
      const { post, calls, state } = setup(async (command, r, s) => {
        if (command === 'read' && calls(command).length === 3) return read.pending;
        if (command === 'read' && calls(command).length === 4 && !s.prompt
            && ['history', 'fast-refresh'].includes(scenario)) {
          r.result.entries.push({ kind: 'message', role: 'user', text: 'intervening message' });
        }
        if (command !== source || calls('read').length < 3) return;
        await refresh.pending;
        if (scenario === 'failed') throw new OrcaError('unavailable');
        if (scenario === 'rename') {
          if (source === 'installed') r.result.agents[0].name = 'different';
          else r.result.models[1].label = 'different';
        }
      }, { storeDefault: defaults() });
      const { version } = await post(await saveRequest(post));
      await post(fromDefault(version));
      assert.equal((await status(post)).status, 'prepared');
      await post(commit);
      await tick();
      assert.equal(calls('read').length, 3);
      const refreshing = post(source === 'installed'
        ? { op: 'agents', refresh: true } : { op: 'models', agent: 'dsh', refresh: true });
      await tick();
      if (scenario === 'fast-refresh') {
        refresh.release();
        await refreshing;
        read.release();
      } else {
        read.release();
        assert.equal((await status(post)).phase, 'waiting', source + ' ' + scenario);
        assert.equal(calls('send').length, 0);
        if (scenario === 'edition') state.pages = null;
        if (scenario === 'cancel') assert.equal((await post({ ...base, op: 'cancel' })).status, 'closed');
        refresh.release();
        await refreshing;
      }
      const result = await status(post);
      if (scenario === 'same') assert.equal(result.answer, 'answer');
      else if (scenario === 'cancel') assert.equal(result.status, 'closed');
      else assert.equal(result.code, scenario === 'failed' ? 'unavailable' : 'stale', source + ' ' + scenario);
      await post(commit);
      assert.equal(calls('launch').length, 1);
      assert.equal(calls('send').length, scenario === 'same' ? 1 : 0);
      assert.equal(calls('wait').length, calls('send').length);
    }
  }
});

test('Orca keeps new agents and revoked defaults outside its startup allowlist', async () => {
  const { client: previous } = setup();
  const { revision } = await previous.models(savedDsh.agent);
  const target = { ...savedDsh, revision };
  const saved = await previous.verifyDefault(target);
  const state = { cwd: '/fixture' };
  const isolated = ['antigravity', 'claude-agent-teams'];
  const calls = [];
  const client = createOrcaClient(state.cwd, async args => {
    calls.push(args[1]);
    const result = fixture(args, state);
    if (args[1] === 'installed' && state.updated) result.agents.push({ id: 'new-agent' });
    return { ok: true, result, _meta: { runtimeId: 'local-test' } };
  }, isolated);
  isolated.push('dsh');
  const initial = await client.agents();
  assert.equal(initial.agents.find(row => row.id === 'antigravity').supported, true);
  state.updated = true;
  const { agents } = await client.agents(true);
  for (const id of ['dsh', 'new-agent', 'claude-agent-teams']) {
    const row = agents.find(a => a.id === id);
    assert.equal(row.supported, false, id);
    row.supported = true; // Catalog metadata cannot grant permission.
    await assert.rejects(client.models(id), /unsupported/);
  }
  await assert.rejects(client.prepare(target), /unsupported/);
  const beforeRestore = calls.length;
  await assert.rejects(client.restoreDefault({ ...saved, version: '1'.repeat(64) }), /unsupported/);
  assert.equal(calls.length, beforeRestore);
  assert.deepEqual(calls.filter(op => ['models', 'launch', 'send'].includes(op)), []);
});

test('Orca saves only a verified catalog projection, isolated by workspace, without launching a chat', async () => {
  const storeDefault = defaults();
  const { state, post, calls } = setup(undefined, { storeDefault });
  assert.deepEqual(await post(getDefault), emptyDefault);
  assert.equal(state.calls.length, 0);
  const request = await saveRequest(post);
  for (const edit of [{ version: undefined }, { version: 'bad' }, { ticket: base.turn }, { modelLabel: 'forged' },
    { workspace: 'other' }, { question }, { scope: 'a'.repeat(64) }, { defaultVersion: 'b'.repeat(64) },
    { model: 'other' }, { effort: 'low' }, { agent: 'claude-agent-teams' }, { revision: 'old' }]) {
    assert.equal((await post({ ...request, ...edit })).status, 'error');
  }
  assert.deepEqual(await post(getDefault), emptyDefault);
  const saved = await post(request);
  assert.match(saved.version, /^[a-f0-9]{64}$/);
  assert.deepEqual(saved, { ok: true, version: saved.version, target: {
    ...savedDsh, agentName: 'DeepSeek Harness', modelLabel: 'DeepSeek Flash (account)',
    effortLabel: 'off', workspace: 'QA',
  } });
  assert.equal((await post(request)).code, 'conflict');
  assert.equal(calls('launch').length, 0);
  assert.equal(calls('send').length, 0);
  const restarted = setup(undefined, { storeDefault });
  assert.deepEqual(await restarted.post(getDefault), saved);
  assert.deepEqual(await setup(undefined, { storeDefault, cwd: '/elsewhere' }).post(getDefault), emptyDefault);
  assert.equal((await restarted.post({ op: 'default_clear', version: null })).code, 'conflict');
  const cleared = await restarted.post({ op: 'default_clear', version: saved.version });
  assertCleared(cleared, saved.version);
  assert.equal((await post(request)).code, 'conflict');
  assert.deepEqual(await post(getDefault), cleared);
  await restarted.post(fromDefault(cleared.version));
  assert.equal((await status(restarted.post)).code, 'stale');
  assert.equal(restarted.state.calls.length, 0);
  const noEffort = await saveRequest(post, cleared.version,
    { agent: 'antigravity', model: 'orchestrator', effort: null });
  assert.equal((await post(noEffort)).target.effortLabel, null);
});

test('Orca rejects expired catalogs, unsupported edits, private RPC fields and failed storage', async () => {
  let fail = false;
  const store = defaults();
  const { post, state, calls } = setup(undefined, { storeDefault: async params => {
    if (fail) throw new Error('/private/secret');
    return store(params);
  } });
  const request = await saveRequest(post);
  for (const incorrect of [{ ...getDefault, identity: 'wrong' }, { op: 'default_clear' },
    { op: 'default_clear', version: null, scope: 'wrong' }, { op: 'reader_orca_default' },
    { ...fromDefault('b'.repeat(64)), revision: request.revision }, fromDefault(null), fromDefault('old')]) {
    assert.equal((await post(incorrect)).code, 'invalid');
  }
  state.now += 300001;
  assert.equal((await post(request)).code, 'stale');
  assert.deepEqual(await post(getDefault), emptyDefault);
  fail = true;
  for (const op of [getDefault, await saveRequest(post), { op: 'default_clear', version: null }]) {
    assert.deepEqual(await post(op), { ok: true, status: 'error', code: 'storage' });
  }
  assert.equal(calls('launch').length, 0);
  const broken = setup(undefined, { storeDefault: async () => ({ version: null, target: null }) });
  assert.equal((await broken.post(await saveRequest(broken.post))).code, 'storage');
  const clear = { op: 'default_clear', version: 'a'.repeat(64) };
  assert.equal((await broken.post(clear)).code, 'storage');
  for (const record of [{ version: 'invalid' }, { version: clear.version },
    { version: 'b'.repeat(64), identity: 'c'.repeat(64) }]) {
    const bad = setup(undefined, { storeDefault: async () => ({ target: null, ...record }) });
    assert.equal((await bad.post(clear)).code, 'storage');
  }
});

test('Orca does not expose private paths or session strings from catalog metadata', async () => {
  const { post } = setup((command, r) => {
    if (command === 'installed') r.result.agents[0].name = 'Agent (/private/cli)';
    if (command === 'models') {
      r.result.models[1].label = 'orca_session_id:private';
      r.result.models[1].efforts[0].label = 'C:\\private\\cli';
    }
  }, { storeDefault: defaults() });
  const agents = await post({ op: 'agents' });
  const models = await post({ op: 'models', agent: 'dsh' });
  const saved = await post(await saveRequest(post));
  assert.equal(saved.target.model, dsh);
  assert.doesNotMatch(JSON.stringify([agents, models, saved]), /private/);
});

test('Orca revalidates a saved choice on first use and pins it for a single idempotent turn', async () => {
  const storeDefault = defaults();
  const author = setup(undefined, { storeDefault });
  const saved = await author.post(await saveRequest(author.post));
  const { post, state, calls } = setup((command, r) => { r._meta.runtimeId = 'after-restart'; }, { storeDefault });
  assert.deepEqual(await post(getDefault), saved);
  assert.equal(state.calls.length, 0);
  const manual = await choose(post);
  const target = fromDefault(saved.version);
  const initial = await post(target);
  assert.equal(initial.phase, 'preparing');
  assert.deepEqual(await post(target), initial);
  assert.equal((await post(manual)).code, 'invalid');
  assert.equal((await status(post)).status, 'prepared');
  assert.equal((await post(target)).status, 'prepared');
  assert.equal(calls('models').length, 2);
  assert.equal(calls('installed').length, 2);
  assert.equal(calls('launch').length, 1);
  assert.ok(calls('launch')[0].includes(dsh));
  assert.equal(calls('send').length, 0);
  const replacement = await author.post(await saveRequest(author.post, saved.version,
    { agent: 'antigravity', model: 'orchestrator', effort: null }));
  assert.equal(replacement.target.model, 'orchestrator');
  await post(commit);
  await post(commit);
  assert.deepEqual(await status(post), { ok: true, status: 'ready', answer: 'answer' });
  assert.equal(calls('send').length, 1);
  assert.equal(calls('launch').length, 1);
  assert.deepEqual(await post(getDefault), replacement);
});

test('Orca does not save a renamed agent using a previous catalog or launch after its selection expires', async () => {
  const store = defaults();
  let lookups = 0;
  const { post, state, calls } = setup((command, r) => {
    if (command === 'installed' && calls('installed').length > 1) r.result.agents[0].name = 'Renamed provider';
  }, { storeDefault: async params => {
    if (params.op === 'get' && ++lookups === 4) state.now += 2;
    return store(params);
  } });
  const old = await saveRequest(post);
  await post({ op: 'agents', refresh: true });
  assert.equal((await post(old)).code, 'stale');
  const fresh = await saveRequest(post);
  assert.notEqual(fresh.revision, old.revision);
  const saved = await post(fresh);
  assert.equal(saved.target.agentName, 'Renamed provider');
  await post(fromDefault(saved.version));
  assert.equal((await status(post)).status, 'prepared');
  await post({ ...base, op: 'cancel' });
  state.now += 299999;
  const next = { ...fromDefault(saved.version), turn: '1'.repeat(32) };
  await post(next);
  await tick();
  assert.equal((await post({ ...base, turn: next.turn, op: 'status' })).code, 'stale');
  assert.equal(calls('launch').length, 1);
  assert.equal(calls('send').length, 0);
});

test('Orca keeps a submitted turn waiting through a default clear without probing or replaying', async () => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const { post, calls } = setup(command => command === 'wait' ? wait : undefined, { storeDefault: defaults() });
  const saved = await post(await saveRequest(post));
  await post(fromDefault(saved.version));
  assert.equal((await status(post)).status, 'prepared');
  await post(commit);
  assert.equal((await status(post)).phase, 'waiting');
  assert.equal(calls('wait').length, 1);
  assertCleared(await post({ op: 'default_clear', version: saved.version }), saved.version);
  assert.equal((await post(commit)).phase, 'waiting');
  release();
  assert.equal((await status(post)).answer, 'answer');
  assert.equal(calls('send').length, 1);
  assert.equal(calls('launch').length, 1);
});

test('Orca refuses changed defaults, identities, catalog labels and unavailable choices before launch', async () => {
  for (const scenario of ['cleared', 'overwritten', 'tuple', 'identity', 'renamed', 'missing',
    'unsupported', 'modelLabel', 'agentName', 'effortLabel', 'offline', 'during-discovery']) {
    const storeDefault = defaults();
    const author = setup(undefined, { storeDefault });
    const request = await saveRequest(author.post);
    const { version } = await author.post(request);
    const target = fromDefault(version);
    const clear = { op: 'default_clear', version };
    if (scenario === 'cleared') await author.post(clear);
    if (scenario === 'overwritten') await author.post({ ...request, version });
    if (scenario === 'tuple') target.effort = 'high';
    const { post, calls } = setup(async (command, r) => {
      if (scenario === 'offline') throw new Error('private error');
      if (r.result.worktree) {
        if (scenario === 'identity') r.result.worktree.identity.key = 'reused-path';
        if (scenario === 'renamed') r.result.worktree.displayName = 'other';
      }
      if (command === 'installed') {
        if (scenario === 'unsupported') r.result.agents.shift();
        if (scenario === 'agentName') r.result.agents[0].name = 'other';
      }
      if (command === 'models') {
        if (scenario === 'missing') r.result.models.pop();
        if (scenario === 'modelLabel') r.result.models[1].label = 'other';
        if (scenario === 'effortLabel') r.result.models[1].efforts[0].label = 'other';
        if (scenario === 'during-discovery') await author.post(clear);
      }
    }, { storeDefault });
    await post(target);
    const result = await status(post);
    assert.equal(result.status, 'error', scenario);
    if (['cleared', 'overwritten', 'tuple', 'missing', 'during-discovery'].includes(scenario)) {
      assert.equal(result.code, 'stale', scenario);
    }
    if (['identity', 'renamed'].includes(scenario)) assert.equal(result.code, 'workspace', scenario);
    await post(commit);
    assert.equal(calls('launch').length, 0, scenario);
    assert.equal(calls('send').length, 0, scenario);
  }
});

test('Orca requires explicit local configuration and isolates the real child process from caller secrets',
  { skip: process.platform === 'win32' }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'reader orca-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, 'fake-orca.cjs');
    const env = { ...process.env, PDF_READER_ORCA_WORKTREE: root, PDF_READER_ORCA_BIN: bin,
      PDF_READER_ORCA_ISOLATED_AGENTS: 'dsh,antigravity',
      ORCA_PAIRING_CODE: 'not-for-child', OPENAI_API_KEY: 'fake-key' };
    assert.equal(configuredOrca({}), null);
    assert.equal(configuredOrca({ ...env, PDF_READER_ORCA_BIN: 'relative' }), null);
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.OPENAI_API_KEY || process.env.ORCA_PAIRING_CODE || !args.includes('--json')
    || args[args.indexOf('--environment') + 1] !== 'local') process.exit(1);
const state = fs.existsSync('state') ? JSON.parse(fs.readFileSync('state')) : { cwd: process.cwd(), log: [] };
state.log.push(args[1] === 'send' ? args.slice(0, 2) : args);
if (args[1] === 'launch' && args.includes('xhigh')) {
  fs.writeFileSync('state', JSON.stringify(state));
  console.log(JSON.stringify((${rejectedEffort})(args[args.indexOf('--model') + 1])));
  process.exitCode = 1;
  return;
}
if (state.sent) state.prompt = ${JSON.stringify(question + ' $HOME')};
const result = (${fixture})(args, state);
if (args[1] === 'send') {
  if (state.prompt !== ${JSON.stringify(question + ' $HOME')}) process.exit(1);
  state.sent = true;
}
delete state.prompt;
fs.writeFileSync('state', JSON.stringify(state));
console.log(JSON.stringify({ ok: true, result, _meta: { runtimeId: 'local-test' } }));
`, { mode: 0o700 });
    for (const value of [undefined, '', '*', 'dsh,', 'dsh, --now', 'dsh,*', 'dsh,dsh', 'claude-agent-teams']) {
      assert.equal(configuredOrca({ ...env, PDF_READER_ORCA_ISOLATED_AGENTS: value }), null);
    }
    const signal = new AbortController().signal;
    const restricted = configuredOrca({ ...env, PDF_READER_ORCA_ISOLATED_AGENTS: 'antigravity' });
    const directory = await restricted.agents();
    assert.equal(directory.agents.find(row => row.id === 'dsh').supported, false);
    await assert.rejects(restricted.models('dsh'), /unsupported/);
    await assert.rejects(restricted.prepare({ ...savedDsh, revision: 'old' }, signal), /stale|unsupported/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'state'))).log.map(args => args[1]),
      ['current', 'show', 'installed']);
    const neon = configuredOrca(env);
    const { revision } = await neon.models('antigravity');
    await neon.prepare({ agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh', revision }, signal);
    const launched = JSON.parse(readFileSync(join(root, 'state'))).log.filter(a => a[1] === 'launch');
    assert.equal(launched.length, 2);
    assert.equal(launched[1][launched[1].indexOf('--model') + 1], 'gemini-4-neon-xhigh');
    assert.ok(!launched[1].includes('--effort'));
    const client = configuredOrca(env);
    const post = createOrcaAsk(client, async () => 2);
    const target = await choose(post);
    const send = await client.prepare(target, signal);
    assert.equal(await send(question + ' $HOME', async () => {}), 'answer');
    assert.throws(() => send('again'), /stale/);
    const { log } = JSON.parse(readFileSync(join(root, 'state')));
    assert.equal(log.filter(args => args[1] === 'launch').length, 3);
    const launch = log.find(args => args[1] === 'launch' && args.includes('dsh'));
    assert.equal(launch[launch.indexOf('--model') + 1], dsh);
    assert.equal(launch[launch.indexOf('--effort') + 1], 'off');
    assert.equal(launch[launch.indexOf('--surface') + 1], 'chat');
    assert.ok(!launch.includes('--prompt') && !launch.includes('--focus'));
    assert.equal(log.filter(args => args[1] === 'send').length, 1);
  });

test('Orca discovery is lazy, single-flight, workspace bound and preserves opaque choices', async () => {
  const { state, post, calls } = setup();
  assert.equal(state.calls.length, 0);
  const [a, b] = await Promise.all([post({ op: 'agents' }), post({ op: 'agents' })]);
  assert.deepEqual(a, b);
  assert.equal(a.workspace, 'QA');
  assert.equal(a.agents.at(-1).supported, false);
  assert.equal(calls('installed').length, 1);
  assert.equal((await post({ op: 'models', agent: 'claude-agent-teams' })).code, 'unsupported');
  assert.equal((await post({ op: 'models', agent: '--now' })).code, 'invalid');
  assert.equal(calls('models').length, 0);
  const req = { op: 'models', agent: 'antigravity' };
  const [n, cached] = await Promise.all([post(req), post(req)]);
  assert.equal(calls('models').length, 1);
  assert.deepEqual(n, cached);
  assert.deepEqual(n.models[0].efforts, [{ value: 'xhigh', label: 'Extra' }]);
  assert.equal(n.models[0].defaultEffort, null);
  assert.equal(n.revision, (await post({ ...req, refresh: true })).revision);
  assert.equal(calls('models').length, 2);
  const target = await choose(post, 'antigravity', 'orchestrator', null);
  await post(target);
  assert.equal((await status(post)).status, 'prepared');
  assert.ok(!calls('launch')[0].includes('--effort'));
  assert.equal(calls('send').length, 0);
});

test('Orca prefers explicit effort and only retries an empty launch after a local xhigh rejection', async () => {
  for (const model of ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen']) {
    for (const legacy of [false, true]) {
      const { post, calls } = setup((command, r) => {
        if (command === 'models') r.result.models[0].id = model;
        if (command === 'launch' && legacy && calls('launch').length === 1) {
          throw OrcaError.fromCli(rejectedEffort(model), { code: 1 });
        }
      });
      await post(await choose(post, 'antigravity', model, 'xhigh'));
      assert.equal((await status(post)).status, 'prepared');
      const standard = ['agent', 'launch', '--worktree', 'id:fixture::/fixture', '--surface', 'chat',
        '--agent', 'antigravity', '--model'];
      const tail = ['--environment', 'local', '--json'];
      const expected = [[...standard, model, '--effort', 'xhigh', ...tail]];
      if (legacy) expected.push([...standard, model + '-xhigh', ...tail]);
      assert.deepEqual(calls('launch'), expected);
      assert.equal(calls('send').length, 0);
      await post(commit);
      assert.equal((await status(post)).status, 'ready');
      assert.equal(calls('send').length, 1);
    }
  }
});

test('Orca never retries an ambiguous launch, another target or the compatibility spelling itself', async () => {
  const neon = 'gemini-4-neon';
  for (const [change, exit = { code: 1 }, mixed = false] of [
    [r => { r.id = 'remote'; }], [r => { r._meta.runtimeId = 'live'; }], [r => { delete r._meta; }],
    [r => { r.ok = true; }], [r => { r.outcome = {}; }], [r => { r.result = { operationId: 'started' }; }],
    [r => { r.error.operationId = 'started'; }], [r => { r.error.message += ' Other error'; }],
    [r => { r.error.message = rejectedEffort('gemini-helium').error.message; }],
    [() => {}, { code: 0 }], [() => {}, { code: 1, signal: 'SIGKILL' }], [() => {}, { code: 'EPIPE' }],
    [() => {}, { code: 1 }, true], [() => {}, { code: 1, killed: true }],
  ]) {
    const { post, calls } = setup((command, r) => {
      if (command !== 'launch') return;
      const refusal = rejectedEffort(neon);
      change(refusal);
      if (exit.code !== 0) throw OrcaError.fromCli(refusal, exit, mixed);
      delete r.result;
      Object.assign(r, refusal);
    });
    await post(await choose(post, 'antigravity', neon, 'xhigh'));
    const code = (await status(post)).code;
    if (exit.killed) assert.equal(code, 'timeout');
    else assert.ok(['invalid', 'unsupported'].includes(code), String(change));
    assert.equal(calls('launch').length, 1);
    assert.equal(calls('send').length, 0);
  }
  for (const [agent, model, effort, count] of [
    ['antigravity', 'gemini-4-neon-preview', 'xhigh', 1], ['dsh', neon, 'xhigh', 1],
    ['antigravity', neon, 'high', 1], ['antigravity', neon, 'xhigh', 2],
  ]) {
    const { post, calls } = setup((command, r) => {
      if (command === 'models') r.result.models = [{ id: model, efforts: [{ value: effort }] }];
      if (command === 'launch') throw OrcaError.fromCli(rejectedEffort(model), { code: 1 });
    });
    await post(await choose(post, agent, model, effort));
    assert.ok(['invalid', 'unsupported'].includes((await status(post)).code));
    assert.equal(calls('launch').length, count);
    assert.equal(calls('send').length, 0);
  }
});

test('Orca keeps the catalog, workspace and selected model bound across a compatibility launch', async () => {
  const model = 'gemini-4-neon';
  for (const [scenario, code, launches] of [
    ['missing', 'invalid', 0], ['collision', 'unsupported', 1], ['cancel', undefined, 1],
    ['restart', 'workspace', 1], ['wrong-target', 'stale', 2], ['changed', 'stale', 1],
  ]) {
    const { post, calls } = setup(async (command, r) => {
      if (command === 'models') {
        if (scenario === 'missing' || (scenario === 'changed' && calls('launch').length)) {
          r.result.models[0].efforts = [{ value: 'high' }];
        }
        if (scenario === 'collision') r.result.models.push({ id: model + '-xhigh', efforts: [] });
      }
      if (scenario === 'restart' && command === 'current' && calls('launch').length) r._meta.runtimeId = 'other';
      if (command !== 'launch') return;
      if (calls('launch').length === 1) {
        if (scenario === 'cancel') await post({ ...base, op: 'cancel' });
        if (scenario === 'changed') await post({ op: 'models', agent: 'antigravity', refresh: true });
        throw OrcaError.fromCli(rejectedEffort(model), { code: 1 });
      }
      if (scenario === 'wrong-target') r.result.receipt.effort = 'high';
    });
    await post(await choose(post, 'antigravity', model, 'xhigh'));
    const result = await status(post);
    assert.equal(result.status, scenario === 'cancel' ? 'closed' : 'error', scenario);
    assert.equal(result.code, code, scenario);
    await post(commit);
    assert.equal(calls('launch').length, launches, scenario);
    assert.equal(calls('send').length, 0, scenario);
  }
});

test('Orca cannot replay a saved-default turn after receipt expiry or a gateway restart', async () => {
  const storeDefault = defaults();
  const first = setup(undefined, { storeDefault });
  const { raw, calls } = first;
  const { version } = await raw(await saveRequest(raw));
  const { ticket } = await raw(issue);
  assert.match(ticket, /^[a-f0-9]{32}$/);
  const prepare = { ...fromDefault(version), ticket };
  const [start, duplicate] = await Promise.all([raw(prepare), raw(prepare)]);
  assert.equal(start.phase, 'preparing');
  assert.deepEqual(duplicate, start);
  assert.equal((await raw(issue)).code, 'busy');
  assert.equal((await status(raw)).status, 'prepared');
  assert.equal((await raw({ ...commit, ticket })).code, 'invalid');
  await raw(commit);
  assert.equal((await status(raw)).status, 'ready');
  await raw({ ...base, op: 'ack' });
  for (const request of [issue, prepare, commit]) assert.equal((await raw(request)).status, 'collected');
  assert.equal(calls('launch').length, 1);
  assert.equal(calls('send').length, 1);

  first.state.now += 900001;
  for (const gateway of [first, setup(undefined, { storeDefault })]) {
    const send = gateway.raw;
    assert.equal((await send(getDefault)).version, version);
    const before = gateway.state.calls.length;
    for (const reissue of [false, true]) {
      if (reissue) assert.match((await send(issue)).ticket, /^[a-f0-9]{32}$/);
      assert.equal((await send(prepare)).code, 'stale');
      assert.equal((await send(commit)).status, 'closed');
    }
    await tick();
    assert.equal(gateway.state.calls.length, before, 'old requests must not reach the CLI');
  }
});

test('Orca tickets are owner-bound, short-lived, bounded and revocable before launch', async () => {
  const { raw, state, calls } = setup();
  const target = await choose(raw);
  assert.equal((await raw(target)).code, 'invalid');
  assert.equal((await raw({ ...issue, question })).code, 'invalid');
  const { ticket } = await raw(issue);
  const prepare = { ...target, ticket };
  assert.equal((await raw({ ...prepare, question })).code, 'invalid');
  const cancel = { ...base, op: 'cancel' };
  for (const data of [issue, prepare, cancel]) {
    assert.equal((await raw({ ...data, proof: '0'.repeat(64) })).code, 'invalid');
  }
  state.now += 89999;
  const replacement = await raw(issue);
  assert.notEqual(replacement.ticket, ticket);
  assert.equal((await raw(prepare)).code, 'stale');
  state.now++;
  assert.equal((await raw({ ...target, ticket: replacement.ticket })).code, 'stale');
  for (let i = 0; i < 512; i++) {
    assert.ok((await raw({ ...issue, turn: i.toString(16).padStart(32, '0') })).ticket);
  }
  assert.equal((await raw(issue)).code, 'busy');
  state.now += 90000;
  const fresh = await raw(issue);
  assert.ok(fresh.ticket);
  await raw(cancel);
  assert.equal((await raw({ ...target, ticket: fresh.ticket })).status, 'closed');
  assert.equal((await raw(issue)).status, 'closed');
  await tick();
  assert.equal(calls('launch').length, 0);
  assert.equal(calls('send').length, 0);
});

test('Orca reserves a single turn, sends only the reviewed snapshot once and requires the same proof to collect', async () => {
  const { post, calls, state } = setup();
  const target = await choose(post);
  const first = await post(target);
  assert.equal(first.phase, 'preparing');
  assert.deepEqual(await post(target), first);
  assert.equal((await post({ ...target, model: 'other' })).code, 'invalid');
  assert.equal((await post({ ...target, turn: '7'.repeat(32) })).code, 'busy');
  assert.equal((await status(post)).status, 'prepared');
  assert.equal(calls('launch').length, 1);
  assert.equal(calls('send').length, 0);
  for (const edit of [{ path: '/no' }, { question: 'x'.repeat(4001) }, { excerpt: { ...excerpt, note: 'no' } },
    { proof: '0'.repeat(64) }, { thread: 'e'.repeat(32) }, { fp: 'f'.repeat(64) }]) {
    assert.equal((await post({ ...commit, ...edit })).code, 'invalid');
  }
  assert.equal((await post(commit)).phase, 'waiting');
  await post(commit);
  assert.equal((await post({ ...commit, question: 'changed' })).code, 'invalid');
  const ready = await status(post);
  assert.deepEqual(ready, { ok: true, status: 'ready', answer: 'answer' });
  assert.equal(calls('send').length, 1);
  const { marker, ...sent } = JSON.parse(state.prompt.split('\n').at(-1));
  assert.match(marker, /^[a-f0-9]{32}$/);
  assert.deepEqual(sent, { question, excerpt });
  assert.ok(!state.prompt.includes(base.proof) && !state.prompt.includes('pdf_chat_reply'));
  assert.equal(calls('wait')[0][2], '00000000-0000-4000-8000-000000000003');
  assert.deepEqual(await status(post), ready);
  for (const op of ['ack', 'ack', 'status']) assert.equal((await post({ ...base, op })).status, 'collected');
  assert.equal((await post(target)).status, 'collected');
  assert.equal(calls('send').length, 1);
});

test('Orca refuses invalid workspace, stale model and nonempty or fallback sessions before sending', async () => {
  for (const [stage, corrupt] of [
    ['show', r => { r.result.worktree.hostId = 'remote'; }],
    ['show', r => { r.result.worktree.id = 'other::/fixture'; }],
    ['installed', r => { r._meta.runtimeId = 'other'; }],
  ]) {
    const { post, calls } = setup((command, r) => { if (stage === command) corrupt(r); });
    assert.equal((await post({ op: 'agents' })).code, 'workspace');
    assert.equal(calls('launch').length, 0);
  }
  for (const [stage, corrupt] of [
    ['launch', r => { r.outcome.kind = 'terminal'; }],
    ['launch', r => { r.worktreeId = 'different'; }],
    ['launch', r => { r.effort = 'max'; }],
    ['launch', r => { r.outcome.sessionId = '--now'; }],
    ['read', r => { r.agent = 'other'; }],
    ['read', r => { r.entries.push({ role: 'user' }); }],
    ['read', r => { r.limited = true; }],
    ['read', r => { r.state = 'working'; }],
  ]) {
    const { post, calls } = setup((command, r) => { if (stage === command) corrupt(r.result); });
    await post(await choose(post));
    assert.equal((await status(post)).status, 'error');
    await post(commit);
    assert.equal(calls('send').length, 0);
  }
  for (const edit of [{ revision: 'old' }, { model: 'not-listed' }, { effort: 'max' }, { effort: null }]) {
    const { post, calls } = setup();
    await post({ ...await choose(post), ...edit });
    assert.equal((await status(post)).status, 'error');
    assert.equal(calls('launch').length, 0);
  }
});

test('Orca rejects uncertain or shared turns, wrong request IDs, tools and unbound answers without replay', async () => {
  const other = '00000000-0000-4000-8000-000000000099';
  for (const [stage, corrupt] of [
    ['send', () => { throw new Error(question); }],
    ['send', r => {
      // Old flat receipt, with apparently matching IDs.
      r.requestId = r.receipt.requestId;
      r.orcaSessionId = r.receipt.orcaSessionId;
      delete r.receipt;
      delete r.mutation;
    }],
    ['send', r => { r.status = 'rejected'; }],
    ['send', r => { r.requestId = other; }],
    ['send', r => { r.receipt.v = 2; }],
    ['send', r => { r.receipt.kind = 'terminal'; }],
    ['send', r => { r.receipt.delivery = 'queued'; }],
    ['send', r => { r.receipt.orcaSessionId = other; }],
    ['send', r => { r.receipt.chat.sessionId = other; }],
    ['send', r => { delete r.receipt.requestId; }],
    ['send', r => { r.receipt.requestId = r.mutation.requestId = '--now'; }],
    ['send', r => { r.mutation.requestId = other; }],
    ['send', r => { r.mutation.replayed = true; }],
    ['send', r => { delete r.mutation.replayed; }],
    ['wait', r => { delete r.turn; r.turnId = 'old'; }],
    ['wait', r => { r.turn = 'shared'; }],
    ['wait', r => { r.status = 'shared'; }],
    ['wait', r => { r.shared = true; }],
    ['wait', r => { r.status = 'timed_out'; }],
    ['wait', r => { r.outcome = 'failed'; }],
    ['wait', r => { r.requestId = other; }],
    ['wait', r => { r.orcaSessionId = other; }],
    ['read', r => { r.orcaSessionId = other; }],
    ['read', r => { r.agent = 'codex'; }],
    ['read', r => { r.limited = true; }],
    ['read', r => { delete r.state; }],
    ['read', r => { r.state = 'working'; }],
    ['read', r => { r.error = 'aborted'; }],
    ['read', r => { r.entries.reverse(); }],
    ['read', r => { r.entries[0].kind = 'tool'; }],
    ['read', r => { r.entries[0].text += 'changed'; }],
    ['read', r => { r.entries[0].text = r.entries[0].text.replace(/"marker":"[a-f0-9]+"/, '"marker":"other"'); }],
    ['read', r => { r.entries[1].kind = 'reasoning'; }],
    ['read', r => { r.entries[1].phase = 'reasoning'; }],
    ['read', r => { r.entries[1].partial = true; }],
    ['read', r => { r.entries[1].error = 'interrupted'; }],
    ['read', r => { r.entries[1].text = [{ text: 'untrusted' }]; }],
    ['read', r => { r.entries[1].text = '   '; }],
    ['read', r => { r.entries[1].text = r.entries[0].text; }],
    ['read', r => { r.entries[1].role = 'tool'; }],
    ['read', r => { r.entries[1].turnId = 'wrong'; }],
    ['read', r => { r.entries[1].text = 'x'.repeat(20001); }],
    ['read', r => { r.entries.splice(1, 0, { kind: 'message', role: 'user', text: 'other' }); }],
    ['read', r => { r.entries.splice(1, 0, { kind: 'tool', role: 'assistant', text: 'tool result' }); }],
    ['read', r => { r.entries.push(r.entries[1]); }],
  ]) {
    const { post, calls } = setup((command, r, s) => { if (s.prompt && stage === command) corrupt(r.result); });
    await post(await choose(post));
    await tick();
    await post(commit);
    assert.deepEqual(await status(post), { ok: true, status: 'error', code: 'uncertain' }, String(corrupt));
    await post(commit);
    assert.equal(calls('send').length, 1);
    assert.equal(calls('wait').length, stage === 'send' ? 0 : 1);
    if (stage !== 'read') assert.equal(calls('read').length, 3);
  }
});

test('Orca only reports balance for a bound, failed turn and never returns provider diagnostics or replays', async () => {
  const diagnostic = 'Private provider details: Insufficient Balance (402)';
  for (const [stage, change, code = 'failed'] of [
    ['read', () => {}, 'balance'],
    ['read', r => { r.entries[1].text = 'Unknown rejection'; }],
    ['read', r => { r.entries[1].text = 'Insufficient Balances'; }],
    ['read', r => { r.entries[1].text = [diagnostic]; }],
    ['read', r => { r.entries[1].kind = 'tool'; }],
    ['read', r => { r.entries[1] = { kind: 'message', role: 'assistant', text: diagnostic }; }],
    ['read', r => { r.entries[1].partial = true; }],
    ['read', r => { r.entries[0].text += 'other'; }],
    ['read', r => { r.entries[0].text = r.entries[0].text.replace(/"marker":"[a-f0-9]+"/, '"marker":"other"'); }],
    ['read', r => { r.entries[0].role = 'assistant'; }],
    ['read', r => { r.entries.push(r.entries[0]); }],
    ['read', r => { r.agent = 'other'; }],
    ['read', r => { r.orcaSessionId = 'other'; }],
    ['read', r => { r.limited = true; }],
    ['read', r => { r.state = 'done'; }],
    ['read', (r, meta) => { meta.runtimeId = 'other'; }],
    ['read', () => { throw new Error(diagnostic); }],
    ['wait', r => { r.turn = 'shared'; }, 'uncertain'],
    ['wait', r => { r.status = 'timed_out'; }, 'uncertain'],
    ['wait', r => { r.requestId = 'other'; }, 'uncertain'],
    ['wait', r => { r.orcaSessionId = 'other'; }, 'uncertain'],
    ['wait', (r, meta) => { meta.runtimeId = 'other'; }, 'uncertain'],
  ]) {
    const { post, calls } = setup((command, r, state) => {
      if (!state.prompt) return;
      if (command === 'wait') r.result.outcome = 'failure';
      if (command === 'read') {
        delete r.result.state;
        r.result.entries[1] = { kind: 'error', text: diagnostic };
      }
      if (command === stage) change(r.result, r._meta);
    });
    await post(await choose(post));
    await tick();
    await post(commit);
    const expected = { ok: true, status: 'error', code };
    assert.deepEqual(await status(post), expected, String(change));
    assert.deepEqual(await post(commit), expected);
    assert.equal(calls('send').length, 1);
    assert.equal(calls('wait').length, 1);
    assert.equal(calls('read').length, stage === 'wait' ? 3 : 4);
  }
});

test('Orca checks a fresh empty session, catalog and edition again at commit', async () => {
  for (const stage of ['history', 'catalog', 'runtime', 'cancel']) {
    let interfere = false;
    const { post, calls } = setup(async (command, response) => {
      if (!interfere) return;
      if (stage === 'history' && command === 'read') response.result.entries.push({ role: 'user' });
      if (stage === 'catalog' && command === 'models') response.result.models.pop();
      if (stage === 'runtime') response._meta.runtimeId = 'restarted';
      if (stage === 'cancel' && command === 'read') await post({ ...base, op: 'cancel' });
    });
    await post(await choose(post));
    assert.equal((await status(post)).status, 'prepared');
    interfere = true;
    if (stage === 'catalog') await post({ op: 'models', agent: 'dsh', refresh: true });
    await post(commit);
    assert.equal((await status(post)).status, stage === 'cancel' ? 'closed' : 'error');
    assert.equal(calls('send').length, 0);
  }
});

test('Orca refuses a previously issued session and never attaches history to a question', async () => {
  const { post, calls, state } = setup();
  const target = await choose(post);
  await post(target);
  await tick();
  await post({ ...commit, excerpt: null });
  assert.equal((await status(post)).status, 'ready');
  const snapshot = JSON.parse(state.prompt.split('\n').at(-1));
  assert.deepEqual(snapshot, { marker: snapshot.marker, question, excerpt: null });
  await post({ ...base, op: 'ack' });
  const next = { ...target, turn: '1'.repeat(32), proof: '2'.repeat(64) };
  await post(next);
  await tick();
  assert.equal((await post({ ...base, turn: next.turn, proof: next.proof, op: 'status' })).code, 'stale');
  assert.equal(calls('launch').length, 2);
  assert.equal(calls('read').length, 4);
  assert.equal(calls('send').length, 1);
});

test('Orca handles cancellation before prepare, before send and during wait, and expires abandoned views', async () => {
  for (const stage of ['before', 'read', 'wait', 'expired']) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const { post, state, calls } = setup(command => { if (command === stage) return gate; });
    const target = await choose(post);
    const cancel = { ...base, op: 'cancel' };
    if (stage === 'before') await post(cancel);
    await post(target);
    await tick();
    if (stage === 'wait') await post(commit);
    await tick();
    if (stage === 'expired') state.now += 91000;
    else await post(cancel);
    release();
    await tick();
    for (const action of [commit, target, { ...base, op: 'status' }]) {
      const result = await post(action);
      if (stage === 'expired') assert.equal(result.code, 'timeout');
      else assert.equal(result.status, 'closed');
    }
    assert.equal(calls('send').length, stage === 'wait' ? 1 : 0);
    assert.equal(calls('launch').length, stage === 'before' ? 0 : 1);
  }
});

test('Orca checks for a replacement before send and again on collection', async () => {
  for (const stage of ['prepare', 'commit', 'collect', 'page']) {
    const { post, state, calls } = setup();
    if (stage === 'prepare') state.pages = null;
    await post(await choose(post));
    await tick();
    if (stage === 'commit') state.pages = null;
    if (stage === 'page') state.pages = 1;
    await post(commit);
    await tick();
    if (stage === 'collect') state.pages = null;
    assert.equal((await status(post)).code, stage === 'page' ? 'invalid' : 'stale');
    assert.equal(calls('send').length, stage === 'collect' ? 1 : 0);
  }
});
