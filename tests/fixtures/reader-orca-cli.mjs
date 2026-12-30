// Executed only from the disposable reader_orca_browser workspace. The
// transcript is the fixture's own synthetic input, separate from gateway logs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const path = process.cwd();
assert.equal(process.argv[1], join(path, 'fixture.mjs'));
const [group, command, ...args] = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
assert.equal(option('--environment'), 'local');
assert.ok(args.includes('--json'));
const worktree = {
  id: 'fixture::' + path, path, hostId: 'local', displayName: 'Research & Notes',
  identity: { executionHostId: 'local', key: 'wt2:local:fixture' }, environment: { id: 'local' },
};
const calls = readFileSync('calls.jsonl', 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
const agent = option('--agent');
const call = { command, agent };
const efforts = (...values) => values.map(value => ({ value, label: value }));
const catalogs = {
  dsh: ['official', 'account'].map(source => ({
    id: JSON.stringify(['deepseek-' + source, 'deepseek-flash']),
    label: 'DeepSeek Flash (DeepSeek ' + (source === 'official' ? 'API' : 'Account') + ')',
    efforts: efforts('off', 'low', 'high', 'max'), isDefault: false,
  })),
  antigravity: [
    { id: 'gemini-4-neon', label: 'Gemini Neon', isDefault: true,
      efforts: efforts('low', 'medium', 'high', 'xhigh'), defaultEffort: 'xhigh' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', isDefault: false,
      efforts: [], effortsKnown: false },
  ],
  codex: [
    { id: 'fixture-astra', label: 'Fixture Astra', isDefault: true, efforts: efforts('high', 'ultra') },
    { id: 'fixture-preview', label: 'Flash [Preview]' },
    { id: 'fixture-alt-a', label: 'Same model' },
    { id: 'fixture-alt-b', label: 'Same model' },
  ],
};

function result() {
  if (group === 'worktree') {
    assert.ok(['current', 'show'].includes(command));
    return { worktree };
  }
  assert.equal(group, 'agent');
  if (['installed', 'models', 'launch'].includes(command)) assert.equal(option('--worktree'), 'id:' + worktree.id);
  if (command === 'installed') return { agents: [
    { id: 'codex', name: 'Codex', default: true },
    { id: 'dsh', name: 'DeepSeek Harness', default: false },
    { id: 'antigravity', name: 'Antigravity', default: false },
    { id: 'claude-agent-teams', name: 'Claude Agent Teams', default: false },
  ] };
  if (command === 'models') {
    assert.ok(Object.hasOwn(catalogs, agent), 'expected one supported agent');
    return { agent, origin: 'probe', models: catalogs[agent], fetchedAt: Date.now() };
  }
  if (command === 'launch') {
    assert.equal(option('--surface'), 'chat');
    assert.ok(!args.includes('--focus') && !args.includes('--prompt'));
    const sessionId = randomUUID();
    Object.assign(call, { sessionId, model: option('--model'), effort: option('--effort') });
    return {
      worktreeId: worktree.id, operationId: Date.now() + '-' + randomUUID().replaceAll('-', ''),
      outcome: { kind: 'structured', sessionId, handle: 'structured-agent-session-' + sessionId,
        tabId: 'structured-agent-session-' + sessionId },
      receipt: { mode: 'structured', preferred: 'structured', reason: 'requested' },
    };
  }

  // Orca 1.4.323 uses the send receipt's request ID to establish turn
  // ownership. Chat history has no separate turn ID.
  if (command === 'wait') {
    const requestId = option('--request-id') ?? args[0];
    const sent = calls.find(c => c.command === 'send' && c.requestId === requestId);
    assert.ok(sent);
    call.requestId = requestId;
    return { orcaSessionId: sent.sessionId, requestId, status: 'done', turn: 'own', outcome: 'success' };
  }
  const id = option('--id') ?? args[0];
  const launch = calls.find(c => c.command === 'launch' && 'orca_session_id:' + c.sessionId === id);
  assert.ok(launch);
  const orcaSessionId = call.sessionId = launch.sessionId;
  if (command === 'send') {
    assert.ok(!args.includes('--now'));
    assert.ok(!calls.some(c => c.command === 'send' && c.sessionId === orcaSessionId));
    call.text = option('--text');
    const requestId = call.requestId = randomUUID();
    return {
      status: 'accepted', mutation: { requestId, replayed: false },
      receipt: { v: 1, kind: 'chat', orcaSessionId, requestId, delivery: 'admitted_submitted',
        chat: { sessionId: orcaSessionId, operationId: Date.now() + '-' + randomUUID().replaceAll('-', ''),
          fingerprint: 'a'.repeat(64), epoch: randomUUID(), fence: 1, commandFingerprint: 'b'.repeat(64) } },
    };
  }
  assert.equal(command, 'read');
  const entries = [];
  const sent = calls.find(c => c.command === 'send' && c.sessionId === orcaSessionId);
  if (sent) {
    assert.ok(calls.some(c => c.command === 'wait' && c.requestId === sent.requestId));
    const number = calls.filter(c => c.command === 'send').length;
    entries.push({ kind: 'message', role: 'user', text: sent.text },
      { kind: 'message', role: 'assistant', text: 'SYNTHETIC-ANSWER-' + number });
  }
  return { orcaSessionId, agent: launch.agent, kind: 'chat', source: 'chat', limited: false, entries,
    ...(sent && { state: 'done' }) };
}

const reply = result();
appendFileSync('calls.jsonl', JSON.stringify(call) + '\n');
console.log(JSON.stringify({ ok: true, id: randomUUID(), _meta: { runtimeId: 'fixture-runtime' }, result: reply }));
