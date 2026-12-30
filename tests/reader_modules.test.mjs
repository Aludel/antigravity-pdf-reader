import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { I18N } from '../sidecars/reader/modules/i18n.js';
import { quarterTurnRect, mergeRects, selectionRect, unionRects } from '../sidecars/reader/modules/geometry.js';
import { cleanQuote, matchQuote, selectionExcerpt } from '../sidecars/reader/modules/quotes.js';
import { createReaderPreferences } from '../sidecars/reader/modules/prefs.js';
import {
  agentOptions, createQuotedDraft, editQuote, effortName, message, modelOptions, quoteReply, runTurn, sameTarget, withoutQuote,
} from '../sidecars/reader/modules/reader-orca.js';
import { defaultAction, formatPageSpan, quickActions, replyScrollDelta } from '../sidecars/reader/modules/reader-chat.js';
import { createDefaultSettings, createDefaultStore, store as defaultStore } from '../sidecars/reader/modules/reader-defaults.js';
import { describeTarget } from '../sidecars/reader/modules/question-delivery.js';
import { setLang } from '../sidecars/reader/modules/state.js';

const issued = { ok: true, ticket: 'ab'.repeat(16) };
function localTurn(overrides = {}) {
  return {
    slot: { doc: 'book', fp: 'edition', thread: 'aa', turn: 'bb', proof: 'cc' },
    target: { agent: 'local', model: '["source","name"]', effort: 'off', revision: 'r1', workspace: 'Never attach' },
    question: 'Explain', excerpt: null, active: () => true, unchanged: () => true,
    onCommit() {}, onRetry() {}, ...overrides,
  };
}

test('ticket loss or malformed replies cannot authorize preparation', async () => {
  for (const reply of [
    null, { ok: true }, { ticket: issued.ticket }, { ...issued, status: 'closed' },
    { ...issued, ticket: 'A'.repeat(32) }, { ...issued, ticket: 'ab' }, { ...issued, ticket: [issued.ticket] },
  ]) {
    const calls = [];
    const result = await runTurn(localTurn(), async body => {
      calls.push(body.op);
      if (!reply) throw new Error('lost ticket');
      return reply;
    }, tick);
    assert.deepEqual(calls, ['issue']);
    if (!reply) assert.equal(result.code, 'not_sent');
  }
});

test('a stale result after commit still invalidates the target and warns before retry', async t => {
  t.after(() => setLang('en'));
  const calls = [];
  const replies = [issued, { status: 'prepared' }, { status: 'pending' }, { status: 'error', code: 'stale' }];
  const result = await runTurn(localTurn(), async ({ op }) => { calls.push(op); return replies.shift(); }, tick);
  assert.deepEqual(calls, ['issue', 'prepare', 'commit', 'status']);
  assert.equal(result.code, 'stale');
  assert.match(message(result.code, result.committed), /PDF.*may have been sent.*check Orca/i);
  setLang('zh');
  assert.match(message(result.code, result.committed), /PDF.*可能已发.*先.*Orca/);
});

test('a lost prepare or commit acknowledgement only causes status reads, never a second send', async () => {
  const calls = [];
  const turn = localTurn();
  const result = await runTurn(turn, async body => {
    calls.push(body);
    if (body.op === 'issue') return issued;
    if (body.op !== 'status') throw new Error('lost response');
    return calls.length < 6 ? { status: 'prepared' } : { status: 'ready', answer: 'A' };
  }, tick);
  assert.deepEqual(result, { answer: 'A' });
  assert.deepEqual(calls.shift(), { ...turn.slot, op: 'issue' });
  assert.deepEqual(calls.map(body => body.op), ['prepare', 'status', 'commit', 'status', 'status']);
  assert.deepEqual(calls[0], { ...turn.slot, op: 'prepare', agent: 'local', model: '["source","name"]',
    effort: 'off', revision: 'r1', ticket: issued.ticket });
  assert.deepEqual(calls[2], { ...turn.slot, op: 'commit', question: 'Explain', excerpt: null });
  for (const i of [1, 3, 4]) assert.deepEqual(calls[i], { ...turn.slot, op: 'status' });
});

test('a changed draft, cancelled view or stale destination prevents commit', async () => {
  for (const stage of ['issue', 'prepare']) for (const reason of ['changed', 'cancelled', 'stale']) {
    const calls = [];
    const blocked = by => reason === by && calls.includes(stage);
    const turn = localTurn({ active: () => !blocked('cancelled'), unchanged: () => !blocked('changed') });
    const result = await runTurn(turn, async body => {
      calls.push(body.op);
      if (blocked('stale')) return { ok: true, status: 'error', code: 'stale' };
      return body.op === 'issue' ? issued : { status: 'prepared' };
    }, tick);
    assert.deepEqual(calls, stage === 'issue' ? ['issue'] : ['issue', 'prepare']);
    assert.equal(result.answer, undefined);
    if (reason !== 'cancelled') assert.equal(result.code, reason);
  }
});

test('a default pins the displayed tuple and saved version without a live catalog revision', async () => {
  const { revision, ...fields } = localTurn().target;
  const target = { ...fields, defaultVersion: 'b'.repeat(64) };
  const calls = [];
  const result = await runTurn(localTurn({ target }), async body => {
    calls.push(body);
    if (body.op === 'issue') return issued;
    return { status: 'error', code: 'stale' };
  }, tick);
  assert.deepEqual(calls.shift(), { ...localTurn().slot, op: 'issue' });
  assert.deepEqual(calls, [{ ...localTurn().slot, op: 'prepare', ticket: issued.ticket, agent: target.agent, model: target.model,
    effort: target.effort, defaultVersion: target.defaultVersion }]);
  assert.equal(result.code, 'stale');
  const mixed = await runTurn(localTurn({ target: { ...target, revision } }), () => assert.fail('mixed credentials'), tick);
  assert.equal(mixed.code, 'invalid');
  assert.equal(sameTarget(target, { ...target, defaultVersion: 'a'.repeat(64) }), false);
});

const emptyDefault = { ok: true, version: null, target: null };
const savedDefault = {
  ok: true, version: 'a'.repeat(64),
  target: { agent: 'dsh', agentName: 'DeepSeek Harness', workspace: 'Sample library',
    model: '["deepseek-account","flash"]', modelLabel: 'Flash (DeepSeek Account)', effort: 'high', effortLabel: 'High' },
};

test('a valid but unreadable old default keeps only its version for replacement or clearing', async () => {
  const { version, target } = savedDefault;
  for (const labels of [
    { modelLabel: 'Flash [Preview]' }, { modelLabel: target.model },
    { agentName: 'Agent [Preview]' }, { effortLabel: 'High [Beta]' },
    ...['agentName', 'modelLabel', 'effortLabel'].flatMap(key => [
      { [key]: 'Orca Mini' }, { [key]: 'Flash -- Preview' },
    ]),
  ]) {
    const old = { ...savedDefault, target: { ...target, ...labels } };
    for (const replacement of [null, { ...target, revision: 'directory' }]) {
      const calls = [];
      const store = createDefaultStore(async body => {
        assert.ok(!['agentName', 'modelLabel', 'effortLabel'].some(key => Object.hasOwn(body, key)));
        calls.push([body.op, body.version]);
        if (body.op === 'default_get') return old;
        return { ok: true, version: 'b'.repeat(64), target: body.op === 'default_clear' ? null : target };
      });
      assert.deepEqual(await store.read(), { version, target: null, needsChange: true });
      assert.equal((await store.change(null, null)).code, 'conflict');
      assert.equal((await store.change(version, { ...old.target, revision: 'directory' })).code, 'invalid');
      const updated = await store.change(version, replacement);
      if (replacement) assert.equal(updated.target.model, target.model);
      else {
        assert.equal(updated.target, null);
        assert.equal((await store.change(updated.version, null)).code, 'invalid');
      }
      assert.deepEqual(calls, [['default_get', undefined], [replacement ? 'default_set' : 'default_clear', version]]);
    }
  }
});

test('same-source collisions and fallback names allow a manual turn but never a default write', async () => {
  const rows = modelOptions([
    { id: '["account","one"]', label: 'Flash' },
    { id: '["deepseek-account","two"]', label: 'Flash (DeepSeek Account)' },
    { id: '["account","three"]', label: 'Ｆｌａｓｈ' },
    { id: '["account","exact"]', label: 'Flash' },
    { id: '["account","four"]', label: 'Flash [Preview]' },
    { id: '["account","five"]', label: '["account","five"]' },
    { id: 'raw-provider-id', label: 'raw-provider-id' },
    { id: 'orca blocked', label: 'Safe title' },
    { id: '["account","literal"]', label: 'Flash · 2' },
    { id: '["api","one"]', label: 'Flash' },
  ]);
  const fields = { agent: 'dsh', agentName: 'DeepSeek Harness', workspace: 'Demo', revision: 'live' };
  const calls = [];
  const store = createDefaultStore(async body => {
    calls.push(body.op);
    if (body.op === 'default_get') return emptyDefault;
    return { ...savedDefault, target: { ...savedDefault.target, workspace: fields.workspace,
      model: body.model, modelLabel: 'Flash', effort: null, effortLabel: null } };
  });
  await store.read();
  assert.equal(new Set(rows.map(row => row.label)).size, rows.length);
  const api = rows.pop();
  assert.equal(rows.pop().label, 'Account · Flash · 2');
  for (const row of rows) {
    const target = describeTarget(fields, row, null);
    assert.doesNotMatch(target.label, /[\[\]"]|Preview|raw-provider-id/);
    assert.equal((await store.change(null, target)).code, 'invalid');
    const turn = [];
    await runTurn(localTurn({ target }), async body => {
      turn.push([body.op, body.model]);
      return body.op === 'issue' ? issued : { status: 'error', code: 'stale' };
    }, tick);
    assert.deepEqual(turn, [['issue', undefined], ['prepare', row.id]]);
  }
  const { target } = await store.change(null, describeTarget(fields, api, null));
  assert.equal(target.label, 'DeepSeek Harness · API · Flash');
  assert.deepEqual(calls, ['default_get', 'default_set']);
});

test('setting and clearing a default use only the reviewed tuple and the version shown in settings', async t => {
  t.after(() => setLang('en'));
  const calls = [];
  const cleared = { ...emptyDefault, version: 'b'.repeat(64) };
  const replies = [emptyDefault, savedDefault, cleared, cleared, { ...savedDefault, version: 'c'.repeat(64) }];
  const store = createDefaultStore(async body => {
    calls.push(body);
    return replies.shift();
  });
  const first = await store.read();
  const choice = { ...savedDefault.target, revision: 'live-only', question: 'Must not leave the editor' };
  const { version, target } = await store.change(first.version, choice);
  assert.equal(target.defaultVersion, savedDefault.version);
  assert.equal(target.revision, undefined);
  assert.equal(target.model, choice.model);
  assert.equal(target.workspace, choice.workspace);
  setLang('zh');
  assert.equal(target.label, 'DeepSeek Harness · Account · Flash · 高');
  setLang('en');
  assert.equal(target.label, 'DeepSeek Harness · Account · Flash · High');
  assert.equal((await store.change(first.version, null)).code, 'conflict');
  assert.equal((await store.change(version, target)).code, 'invalid');
  assert.equal((await store.change(version, null)).target, null);
  assert.equal(store.record.version, cleared.version);
  assert.equal((await store.change(cleared.version, null)).code, 'invalid');
  assert.equal((await store.change(first.version, choice)).code, 'conflict');
  assert.equal((await store.change(version, choice)).code, 'conflict');
  assert.deepEqual(await store.read(), { version: cleared.version, target: null });
  assert.equal((await store.change(cleared.version, choice)).target.model, choice.model);
  const set = { op: 'default_set', agent: 'dsh', model: choice.model, effort: 'high', revision: 'live-only' };
  assert.deepEqual(calls, [
    { op: 'default_get' },
    { ...set, version: null },
    { op: 'default_clear', version },
    { op: 'default_get' },
    { ...set, version: cleared.version },
  ]);
});

test('a clear without a fresh version requires a reload before another write', async () => {
  for (const reply of [
    emptyDefault, { ...emptyDefault, version: savedDefault.version },
    { ...savedDefault, version: 'b'.repeat(64), target: { ...savedDefault.target, modelLabel: 'Flash [Preview]' } },
  ]) {
    const store = createDefaultStore(async ({ op }) => op === 'default_get' ? savedDefault : reply);
    const { version } = await store.read();
    assert.equal((await store.change(version, null)).code, 'unconfirmed');
    assert.equal(store.record, undefined);
    assert.equal((await store.change(version, null)).code, 'conflict');
  }
});

test('a delayed read cannot replace a newer save and a double click never writes twice', async () => {
  const old = pending(), saving = pending();
  let reads = 0, writes = 0;
  const store = createDefaultStore(body => {
    if (body.op === 'default_get') return ++reads === 1 ? emptyDefault : old.promise;
    writes++;
    return saving.promise;
  });
  await store.read();
  const late = store.read();
  const choice = { ...savedDefault.target, revision: 'fresh' };
  const updated = store.change(null, choice);
  assert.equal((await store.change(null, choice)).code, 'busy');
  saving.resolve(savedDefault);
  await updated;
  old.resolve(emptyDefault);
  assert.equal(await late, null);
  assert.equal(store.record.version, savedDefault.version);
  assert.equal(writes, 1);
});

test('an open settings view can reload when another reader action supersedes its read', async t => {
  const previous = { window: globalThis.window, document: globalThis.document };
  const controls = new Map();
  const control = id => {
    if (!controls.has(id)) controls.set(id, Object.assign(new EventTarget(), { setAttribute() {} }));
    return controls.get(id);
  };
  const late = pending(), calls = [];
  globalThis.document = { getElementById: control };
  globalThis.window = {
    __PDF_READER_STANDALONE__: true, __pdfReaderLoadDefaults() {},
    async fetch(path, init) {
      calls.push(JSON.parse(init.body));
      return calls.length === 1 ? late.promise : Response.json(emptyDefault);
    },
  };
  window.top = window;
  const dialog = Object.assign(new EventTarget(), { open: true });
  t.after(() => {
    dialog.open = false;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  const settings = createDefaultSettings(dialog);
  settings.open();
  const edit = control('settings-ai-edit');
  assert.ok(edit.disabled);
  await defaultStore.read();
  late.resolve(Response.json(savedDefault));
  await tick();
  assert.equal(edit.disabled, false);
  assert.match(edit.textContent, /reload/i);
  assert.equal(defaultStore.record.version, null);
  assert.equal(control('settings-ai-clear').hidden, true, 'never offer to clear the stale result');
  assert.equal(calls.length, 2, 'do not retry automatically');
  await edit.onclick();
  assert.equal(control('settings-ai-value').textContent, 'Not set');
  assert.equal(control('settings-ai-status').textContent, '');
  assert.deepEqual(calls, Array(3).fill({ op: 'default_get' }));
  settings.close();
});

test('a conflicting or lost save requires a fresh read and is never retried', async () => {
  for (const code of ['conflict', 'storage', 'unconfirmed']) {
    const calls = [];
    const store = createDefaultStore(async body => {
      calls.push(body.op);
      if (body.op === 'default_get') return savedDefault;
      if (code === 'unconfirmed') throw new Error('lost receipt');
      return { ok: true, status: 'error', code };
    });
    const { version } = await store.read();
    assert.equal((await store.change(version, null)).code, code);
    assert.equal(store.record, undefined);
    assert.equal((await store.change(version, null)).code, 'conflict');
    assert.deepEqual(calls, ['default_get', 'default_clear']);
  }
});

test('saved workspace names preserve punctuation but reject private or misleading text', async () => {
  const read = workspace => createDefaultStore(async () => ({
    ...savedDefault, target: { ...savedDefault.target, workspace },
  })).read();
  for (const name of ['Research & Notes', "Alice's workspace", '.worktree', '研究/笔记', 'x'.repeat(512)]) {
    assert.equal((await read(name)).target?.workspace, name);
  }
  for (const name of ['', ' name', '-flag', 'x'.repeat(513), '/', 'C:\\', 'path /private/file', 'a\nb',
    'a\u009fb', 'a\u2028b', 'a\u200eb', 'a\u202eb', 'a\u2066b', 'orca_session_id:sample',
    'rc_' + 'a'.repeat(64), 'Bearer ' + 'x'.repeat(12), 'sk-' + 'x'.repeat(12)]) {
    assert.equal((await read(name)).code, 'storage', name);
  }
});

test('a malformed saved record cannot arm a target and a no-effort default stays unambiguous', async () => {
  const noEffort = { ...savedDefault.target, effort: null, effortLabel: null };
  for (const broken of [
    { ...savedDefault, version: 'stale' },
    { ...emptyDefault, version: 'stale' },
    { ...savedDefault, version: null },
    { ...savedDefault, target: undefined },
    { ...savedDefault, target: { ...noEffort, workspace: '/private/path' } },
    { ...savedDefault, target: { ...noEffort, agentName: 'Agent /private/path' } },
    { ...savedDefault, target: { ...noEffort, modelLabel: 'C:/private/name' } },
    { ...savedDefault, target: { ...noEffort, modelLabel: 'orca agent launch --model secret' } },
    { ...savedDefault, target: { ...noEffort, effortLabel: 'High' } },
    { ...savedDefault, target: { ...noEffort, modelLabel: null } },
    { ...savedDefault, target: { ...noEffort, model: 'Orca Mini' } },
    { ...savedDefault, target: { ...savedDefault.target, effort: 'Flash -- Preview' } },
    ...['agentName', 'modelLabel', 'effortLabel'].flatMap(key =>
      ['orca agent launch', 'Flash --model example', 'Orca Mini /path', 'Flash -- Preview\u202e'].map(value => ({
        ...savedDefault, target: { ...savedDefault.target, [key]: value },
      }))),
    { ...savedDefault, target: { ...noEffort, modelLabel: 'Flash\u202e [Preview]' } },
    { ...savedDefault, target: { ...noEffort, modelLabel: 'Flash [Preview]', extra: true } },
  ]) {
    const store = createDefaultStore(async () => broken);
    assert.equal((await store.read()).code, 'storage');
    assert.equal(store.record, undefined);
  }
  const store = createDefaultStore(async () => ({ ...savedDefault, target: noEffort }));
  const { target } = await store.read();
  assert.equal(target.effort, null);
  assert.equal(target.label, 'DeepSeek Harness · Account · Flash');
});

test('only an idle, unselected view follows a default change without user action', () => {
  const next = { ...savedDefault.target, defaultVersion: savedDefault.version };
  const old = { ...next, defaultVersion: 'b'.repeat(64) };
  for (const occupied of [true, false]) {
    assert.equal(defaultAction(null, next, occupied), 'keep');
    assert.equal(defaultAction(localTurn().target, next, occupied), 'keep');
    assert.equal(defaultAction(next, { ...next }, occupied), 'keep');
    assert.equal(defaultAction(old, next, occupied), occupied ? 'stale' : 'apply');
    assert.equal(defaultAction(old, undefined, occupied), occupied ? 'stale' : 'apply');
    assert.equal(defaultAction(undefined, next, occupied), occupied ? 'keep' : 'apply');
  }
});

test('a reply arriving after stop is discarded, and blank or premature answers are never displayed', async () => {
  for (const reason of ['stop', 'blank', 'premature']) {
    let active = true;
    const result = await runTurn(localTurn({ active: () => active }), async body => {
      if (body.op === 'issue') return issued;
      if (body.op === 'prepare' && reason !== 'premature') return { status: 'prepared' };
      if (reason === 'stop') active = false;
      return { status: 'ready', answer: reason === 'blank' ? ' ' : 'Do not show' };
    }, tick);
    assert.equal(result.answer, undefined);
  }
});

test('models with matching names retain distinct opaque IDs and their own effort options', () => {
  const entries = [
    { id: '["account","flash"]', label: 'Flash', efforts: [] },
    { id: '["api","flash"]', label: 'Flash', efforts: [{ value: 'off', label: 'Off' }] },
  ];
  const rows = modelOptions(entries);
  assert.notEqual(rows[0].label, rows[1].label);
  assert.deepEqual(rows.map(row => row.id), entries.map(row => row.id));
  assert.deepEqual(rows[0].efforts, []);
  assert.equal(rows[1].efforts[0].value, 'off');
});

test('model choices show a readable source even when the catalog has no distinct labels', () => {
  const models = [
    { id: '["deepseek-official","flash"]', label: 'Flash' },
    { id: '["deepseek-account","flash"]', label: 'Flash' },
    { id: '["deepseek-official","pro"]', label: 'Pro (DeepSeek API)' },
    { id: '["deepseek-account","small"]', label: 'small' },
    { id: 'opaque-string-1', label: 'Duplicate' }, { id: 'opaque-string-2', label: 'Duplicate' },
    { id: '["origin","variant"]', label: '["origin","variant"]' },
    { id: 'opaque-string-3', label: 'orca agent launch --model sample' },
    { id: 'opaque-string-4', label: '01010101-1234-1234-1234-123456789001' },
    { id: 'opaque-string-5', label: 'Orca Mini' }, { id: 'opaque-string-6', label: 'Flash -- Preview' },
  ];
  const rows = modelOptions(models);
  assert.deepEqual(rows.map(row => row.id), models.map(row => row.id));
  assert.match(rows[0].label, /API/);
  assert.match(rows[1].label, /Account/);
  assert.equal(rows[2].label.match(/API/g)?.length, 1);
  assert.match(rows[3].label, /Account/);
  assert.notEqual(rows[4].label, rows[5].label);
  for (const row of rows) {
    assert.doesNotMatch(row.label, /\[|\]|"|opaque-string|deepseek-official|deepseek-account|orca agent|01010101/);
    assert.doesNotMatch(row.label, /Orca Mini|Flash -- Preview/);
  }
});

test('balance, invalid choice, unsupported route and unknown delivery have distinct bilingual feedback', t => {
  t.after(() => setLang('en'));
  for (const lang of ['en', 'zh']) {
    setLang(lang);
    const errors = ['balance', 'invalid', 'unsupported', 'unavailable', 'uncertain', 'failed'];
    assert.equal(new Set(errors.map(message)).size, errors.length);
    assert.match(message('not_sent'), lang === 'zh' ? /未发送/ : /not sent/i);
    assert.match(message('balance'), lang === 'zh' ? /余额不足.*未重发/ : /insufficient balance.*not resent/i);
    assert.equal(message('private error details'), message('failed'));
  }
});

test('an account balance error after delivery does not cause another attempt', async () => {
  const calls = [];
  const result = await runTurn(localTurn(), async body => {
    calls.push(body.op);
    if (body.op === 'issue') return issued;
    if (body.op === 'prepare') return { status: 'prepared' };
    if (body.op === 'commit') return { status: 'pending', phase: 'waiting' };
    return { status: 'error', code: 'balance' };
  }, tick);
  assert.deepEqual(result, { code: 'balance' });
  assert.deepEqual(calls, ['issue', 'prepare', 'commit', 'status']);
});

test('supported defaults lead the catalog and localization never changes the selected effort value', t => {
  t.after(() => setLang('en'));
  const agents = [
    { id: 'disabled', supported: false, default: true }, { id: 'a', supported: true },
    { id: 'b', supported: true, default: true }, { id: 'c', supported: true },
  ];
  assert.deepEqual(agentOptions(agents).map(row => row.id), ['b', 'a', 'c', 'disabled']);
  assert.equal(agents[0].id, 'disabled');
  const level = { value: 'xhigh', label: 'Extra' };
  setLang('zh');
  assert.equal(effortName(level), '极高');
  assert.equal(effortName({ value: 'off', label: 'Off' }), '关闭');
  assert.equal(effortName({ value: 'custom', label: 'Persistent' }), 'Persistent');
  assert.equal(effortName(null), '');
  setLang('en');
  assert.equal(effortName(level), 'Extra');
  assert.equal(level.value, 'xhigh');
});

test('a quoted reply is isolated on every destination change without stripping hand-written lookalikes', () => {
  const target = localTurn().target;
  assert.ok(sameTarget(target, { ...target }));
  for (const key of ['agent', 'model', 'effort', 'revision', 'workspace']) {
    assert.ok(!sameTarget(target, { ...target, [key]: 'other' }));
  }
  assert.ok(!sameTarget(target, null));
  const manual = 'Previous reply (not PDF text)\n> My own question?';
  const initial = quoteReply(manual, 'Only for agent A\nNext line', 'thread-A');
  assert.match(initial.text, /Only for agent A/);
  assert.equal(withoutQuote(initial), manual);
  const prefix = editQuote(initial, 'Note: ' + initial.text, { start: 0, end: 0 });
  const extra = editQuote(prefix, prefix.text + ' More?', { start: prefix.text.length, end: prefix.text.length });
  assert.equal(withoutQuote(extra), 'Note: ' + manual + ' More?');
  const i = extra.text.indexOf('Only for');
  const edited = editQuote(extra, extra.text.slice(0, i) + '补充' + extra.text.slice(i + 4), { start: i, end: i + 4 });
  assert.equal(withoutQuote(edited), 'Note: ' + manual + '补充 More?');
  assert.equal(editQuote(initial, 'My own question?', { start: 0, end: initial.text.length }), null);
  assert.equal(editQuote(initial, ''), null);
});

test('removing a quote, undoing and redoing it never exports the old answer with the typed draft', () => {
  const draft = createQuotedDraft('KEEP', 'SYNTHETIC-A', 'thread-A');
  const quoted = draft.text;
  assert.match(quoted, /SYNTHETIC-A/);
  draft.edit('KEEP', 'deleteContentBackward', { start: 4, end: quoted.length });
  assert.equal(draft.hasQuote, false);
  assert.equal(draft.authored, 'KEEP');
  for (const action of ['historyUndo', 'historyRedo', 'historyUndo']) {
    const undo = action === 'historyUndo';
    draft.edit(undo ? quoted : 'KEEP', action);
    assert.equal(draft.text, undo ? quoted : 'KEEP');
    assert.equal(draft.hasQuote, undo);
    assert.equal(draft.thread, 'thread-A');
    assert.equal(draft.authored, 'KEEP');
  }
});

test('undo recognizes a grouped edit and preserves authored lookalikes after a cut and rewrite', () => {
  const typed = 'Previous reply (not PDF text)\n> My own text';
  const draft = createQuotedDraft(typed, 'Only in A', 'A');
  const original = draft.text;
  draft.edit('1' + original, 'insertText', { start: 0, end: 0 });
  draft.edit('12' + original, 'insertText', { start: 1, end: 1 });
  draft.edit(original, 'historyUndo');
  assert.equal(draft.authored, typed);
  draft.edit('12' + original, 'historyRedo');
  assert.equal(draft.authored, '12' + typed);
  draft.edit('', 'deleteByCut', { start: 0, end: draft.text.length });
  assert.equal(draft.authored, '');
  draft.edit('12' + original, 'historyUndo');
  draft.edit(draft.text + ' 追问', 'insertText', { start: draft.text.length, end: draft.text.length });
  assert.equal(draft.authored, '12' + typed + ' 追问');
  draft.edit('Rewritten', 'insertText', { start: 0, end: draft.text.length });
  assert.equal(draft.hasQuote, false);
  assert.equal(draft.authored, 'Rewritten');
});

test('a backspace at the quote boundary preserves the identical character typed after it', () => {
  const draft = createQuotedDraft('KEEP', 'A', 'thread-A');
  const initial = draft.text;
  const caret = { start: initial.length, end: initial.length };
  draft.edit(initial + '\n', 'insertLineBreak', caret);
  draft.edit(initial, 'deleteContentBackward', caret);
  assert.equal(draft.authored, 'KEEP\n');
  draft.edit(initial + '\n', 'historyUndo');
  draft.edit(initial, 'historyRedo');
  assert.equal(draft.authored, 'KEEP\n');
});

test('an unknown history restoration cannot introduce unverified text into a new destination', () => {
  const draft = createQuotedDraft('KEEP', 'Only in A', 'A');
  const initial = draft.text;
  draft.edit('KEEP', 'deleteContentBackward', { start: 4, end: initial.length });
  draft.edit('KEEP\nPartial answer from A', 'historyUndo');
  assert.equal(draft.text, 'KEEP\nPartial answer from A');
  assert.equal(draft.authored, 'KEEP');
  draft.edit(draft.text + '!', 'insertText', { start: draft.text.length, end: draft.text.length });
  assert.equal(draft.authored, 'KEEP!');
  for (let i = 0; i < 100; i++) draft.edit(draft.text + 'x', 'insertText');
  draft.edit(initial, 'historyUndo');
  assert.equal(draft.authored, 'KEEP');
});

test('a follow-up reveals a short reply in full and long replies from the first line', () => {
  // The restored composer on a 390×700 viewport ended just above the reply.
  const visible = { top: 240.390625, bottom: 421.890625 };
  const answer = { top: 424.1875, bottom: 448.984375 };
  const delta = replyScrollDelta(answer, visible, 503);
  assert.ok(answer.top - delta >= visible.top && answer.bottom - delta <= visible.bottom);
  const long = { top: 187.2, bottom: 1250 };
  const start = long.top - replyScrollDelta(long, visible);
  assert.ok(start >= visible.top && start < visible.top + 1);
  assert.equal(replyScrollDelta({ top: 300, bottom: 380 }, visible), 0);
});

test('page shortcuts and selected-passage shortcuts describe the actual source in both languages', t => {
  t.after(() => setLang('en'));
  for (const lang of ['zh', 'en']) {
    setLang(lang);
    assert.equal(formatPageSpan({ page: 3, lastPage: 4 }), lang === 'zh' ? '第 3–4 页' : 'p. 3–4');
    assert.equal(formatPageSpan({ page: 3 }), lang === 'zh' ? '第 3 页' : 'p. 3');
    for (const [, , , prompt] of quickActions(true)) assert.match(prompt, lang === 'zh' ? /这段文字/ : /this passage/);
    for (const [, , , prompt] of quickActions(false)) {
      assert.match(prompt, lang === 'zh' ? /本页内容/ : /this page/);
      assert.doesNotMatch(prompt, /例子|example/);
    }
  }
});

test('quoted page range counts only complete characters that fit the reviewed excerpt', () => {
  const parts = [{ page: 3, quote: 'abc' }, { page: 4, quote: '🌱d' }];
  assert.deepEqual(selectionExcerpt(parts, 6),
    { page: 3, lastPage: null, selected: true, text: 'abc', truncated: true });
  assert.deepEqual(selectionExcerpt(parts, 7),
    { page: 3, lastPage: 4, selected: true, text: 'abc\n\n🌱', truncated: true });
  assert.equal(selectionExcerpt(parts, 8).truncated, false);
  const quote = cleanQuote('字'.repeat(4002), 4001);
  assert.equal(selectionExcerpt([{ page: 1, quote }], 4000).truncated, true);
});

test('invalid drafts and oversize serialized messages do not start a chat', async () => {
  for (const overrides of [
    { question: ' ' }, { question: '🌱'.repeat(2001) },
    { excerpt: { text: 'x'.repeat(4001) } },
    { question: '\u0001'.repeat(4000), excerpt: { text: '界'.repeat(4000) } },
  ]) {
    const calls = [];
    const result = await runTurn(localTurn(overrides), async body => { calls.push(body.op); return { status: 'closed' }; }, tick);
    assert.deepEqual(calls, []);
    assert.equal(result.code, 'invalid');
  }
});

test('a commit never confirmed by status restores control without replaying the question', async () => {
  const calls = [];
  const result = await runTurn(localTurn(), async body => {
    calls.push(body.op);
    if (body.op === 'issue') return issued;
    if (body.op === 'commit') throw new Error('lost response');
    return { status: 'prepared' };
  }, tick);
  assert.equal(result.code, 'uncertain');
  assert.deepEqual(calls.filter(op => op !== 'status'), ['issue', 'prepare', 'commit']);
});

test('an unverified prepare response cannot release text to the gateway', async t => {
  const original = globalThis.window;
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  const requests = [];
  globalThis.window = { sidecar: {
    async fetch(path, init) {
      requests.push({ path, init });
      if (JSON.parse(init.body).op === 'issue') return Response.json(issued);
      return Response.json(requests.length === 2 ? { status: 'prepared' } : { ok: true, status: 'closed' });
    },
  } };
  const result = await runTurn(localTurn({ question: 'Not approved', excerpt: { text: 'Private excerpt' } }), undefined, tick);
  assert.equal(result.code, 'failed');
  assert.deepEqual(requests.map(({ init }) => JSON.parse(init.body).op), ['issue', 'prepare', 'status']);
  for (const { path, init } of requests) {
    assert.equal(path, '/api/reader-orca');
    assert.equal(init.method, 'POST');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.doesNotMatch(init.body, /Not approved|Private excerpt/);
  }
});

test('both languages expose the same labels and accept the same format arguments', () => {
  const html = readFileSync(new URL('../sidecars/reader/index.html', import.meta.url), 'utf8');
  const { zh, en } = I18N;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(zh.settingsLabels).sort(), Object.keys(en.settingsLabels).sort());
  for (const id of Object.keys(en.settingsLabels)) assert.ok(html.includes('id="' + id + '"'), id);
  const initialLabels = {
    'empty-title': 'emptyTitle',
    'empty-desc': 'emptyDesc',
    'empty-hint': 'emptyHint',
    'btn-empty-open': 'openLocalPdf',
  };
  for (const [id, key] of Object.entries(initialLabels)) {
    const text = html.match(new RegExp(`\\sid="${id}"[^>]*>([^<]*)</`))?.[1];
    assert.equal(text, en[key], `Initial #${id} should match en.${key}`);
  }
  for (const key of Object.keys(en)) {
    assert.equal(typeof zh[key], typeof en[key], key);
    if (typeof en[key] === 'function') assert.equal(zh[key].length, en[key].length, key);
  }
  for (const t of [zh, en]) {
    for (const label of Object.values({ ...t, ...t.settingsLabels })) {
      if (label === t.settingsLabels) continue;
      const text = typeof label === 'function' ? label(17, 'iv') : label;
      assert.ok(text.trim() && !/undefined|NaN/.test(text), text);
    }
    assert.match(t.pageLabel(17, 'iv'), /iv.*17/);
    assert.match(t.pageLabel(17, '17'), /17/);
    assert.match(t.backTitle(17), /17.*⌘\[/);
    assert.doesNotMatch(t.backTitle(17, false), /⌘/);
    assert.doesNotMatch(t.fwdTitle(17, false), /⌘/);
    assert.match(t.menuTip(true), /\bK\b/);
    assert.doesNotMatch(t.menuTip(false), /\bK\b/);
  }
});

test('reader quarter turns preserve the normalized PDF anchor and have an inverse', () => {
  const rect = [0.125, 0.25, 0.5, 0.125];
  assert.deepEqual(quarterTurnRect(rect, 90), [0.625, 0.125, 0.125, 0.5]);
  assert.deepEqual(quarterTurnRect(rect, -90), [0.25, 0.375, 0.125, 0.5]);
  let turned = rect;
  for (const angle of [90, 180, 270, 360]) {
    turned = quarterTurnRect(turned, 90);
    assert.deepEqual(quarterTurnRect(turned, -angle), rect);
  }
  assert.deepEqual(turned, rect);
});

test('selection clips to its own page before reversing the reader rotation', () => {
  const page = { left: 40, top: 100, width: 400, height: 800 };
  const fragment = { left: 20, right: 140, top: 200, bottom: 300, width: 120, height: 100 };
  assert.deepEqual(selectionRect(fragment, page, 90), [0.125, 0.75, 0.125, 0.25]);
  assert.equal(selectionRect({ ...fragment, right: 35, width: 15 }, page, 0), null);
  assert.equal(selectionRect({ ...fragment, width: 0.4 }, page, 0), null);
  assert.equal(selectionRect({ ...fragment, right: 400, bottom: 800, width: 380, height: 600 }, page, 0), null);
});

test('merge only neighboring fragments on the same line and bound the whole quote', () => {
  assert.deepEqual(mergeRects([]), []);
  assert.equal(unionRects([]), null);
  const input = Object.freeze([
    [0.1, 0.4, 0.15, 0.04], [0.6, 0.2, 0.1, 0.04],
    [0.205, 0.2, 0.1, 0.04], [0.1, 0.2, 0.1, 0.04],
  ]);
  const lines = mergeRects(input);
  assert.deepEqual(lines, [[0.1, 0.2, 0.205, 0.04], [0.6, 0.2, 0.1, 0.04], [0.1, 0.4, 0.15, 0.04]]);
  assert.deepEqual(unionRects(lines), [0.1, 0.2, 0.6, 0.24]);
  assert.deepEqual(unionRects([[0.75, 0.75, 0.5, 0.5]]), [0.75, 0.75, 0.25, 0.25]);
});

test('quote cleanup and matching map normalized text back to native UTF-16 offsets', () => {
  assert.equal(cleanQuote(' \n\r\n'), '');
  assert.equal(cleanQuote('Near-\nshore\t  waves\r\nand tides'), 'Nearshore waves and tides');
  assert.equal(cleanQuote('海岸\n波浪\n与潮汐'), '海岸波浪与潮汐');
  const longQuote = 'HEAD' + 'ab'.repeat(2000) + 'TAIL';
  const cleaned = cleanQuote(longQuote);
  assert.equal(cleaned.length, 4000);
  assert.equal(cleaned, longQuote.slice(0, 4000));
  assert.equal(matchQuote(['waves'], ' - '), null);
  assert.equal(matchQuote([], 'waves'), null);
  assert.deepEqual(matchQuote(['🌊  ﬁeld-', 'no\u00adtes, 2'], 'FIELD notes'), {
    startNode: 0, startOffset: 4, endNode: 1, endOffset: 6,
  });
  const quote = 'abcdef123456uvwxyz';
  assert.deepEqual(matchQuote(['  abcdef', 'OCR', 'uvwxyz!'], quote), {
    startNode: 0, startOffset: 2, endNode: 2, endOffset: 6,
  });
  assert.equal(matchQuote(['abcdef', 'X'.repeat(40), 'uvwxyz'], quote), null);
});

const legacy = 'pdf-reader-prefs';
const prefix = legacy + ':v2:';
function cache(values = {}) {
  const data = new Map(Object.entries(values).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    get length() { return data.size; },
    key: i => [...data.keys()][i],
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
  };
}

function pending() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('legacy migration seeds only valid choices and survives an older tab rewriting the aggregate', async () => {
  const storage = cache({ [legacy]: { color: 'green', zoomMode: 'page-fit', night: 'false', knowledgeEnabled: false,
    docZoom: { book: { mode: 'custom', scale: 1.75 } } }, [prefix + 'color']: 'red' });
  let seed;
  const pane = createReaderPreferences({ storage, language: 'zh-CN', api: async (path, payload) => {
    seed = payload.seed;
    throw new Error('older gateway');
  } });
  await pane.restore();
  assert.deepEqual(seed, { color: 'red', defaultZoom: 'page-fit', knowledgeEnabled: false });
  assert.equal(pane.initial.lang, 'zh');
  assert.equal(pane.initial.night, false);
  assert.deepEqual(pane.loadDocZoom('book'), { mode: 'custom', scale: 1.75 });
  storage.setItem(legacy, '{}');
  const next = createReaderPreferences({ storage });
  assert.equal(next.initial.knowledgeEnabled, false);
  assert.deepEqual(next.loadDocZoom('book'), { mode: 'custom', scale: 1.75 });
});

test('a valid library preference can repair a malformed cache entry', async () => {
  const storage = cache({ [prefix + 'night']: { invalid: true } });
  const pane = createReaderPreferences({
    storage, api: async () => ({ preferences: { night: true } }), onChange() {},
  });
  assert.equal(pane.initial.night, false);
  await pane.restore();
  assert.equal(createReaderPreferences({ storage }).initial.night, true);
});

test('a late library restore fills untouched fields without overriding local or peer actions', async () => {
  const read = pending();
  const storage = cache({ [prefix + 'night']: false });
  const updates = {};
  const pane = createReaderPreferences({
    storage, restoreTimeout: 0, api: async (_, body) => body.seed ? read.promise : {},
    onChange: (key, value) => { updates[key] = value; },
  });
  await pane.restore(); // The book can open before the library responds.
  pane.save('lang', 'zh');
  await pane.flush();
  const peer = createReaderPreferences({ storage, api: async () => ({}) });
  peer.save('night', true);
  peer.save('night', false);
  pane.handleStorage({ key: prefix + 'night', newValue: 'true', storageArea: storage });
  assert.equal(updates.night, false, 'use the latest value even when an earlier event arrives late');
  peer.save('knowledgeEnabled', false); // Its storage event is still queued.
  read.resolve({ preferences: { lang: 'en', night: true, knowledgeEnabled: true, autoHideBar: true, color: 'purple' } });
  await tick();
  assert.deepEqual(updates, { night: false, autoHideBar: true });
  assert.equal(JSON.parse(storage.getItem(prefix + 'lang')), 'zh');
  assert.equal(JSON.parse(storage.getItem(prefix + 'knowledgeEnabled')), false);
});

test('a stalled or failed write cannot block or report over a newer choice', async () => {
  const requests = [], failures = [];
  const pane = createReaderPreferences({
    storage: null, onWriteError: key => failures.push(key),
    api: (path, payload, options) => {
      const request = pending();
      requests.push({ path, payload, options, ...request });
      return request.promise;
    },
  });
  assert.equal(pane.save('night', 'yes'), false);
  pane.save('night', true);
  pane.save('night', false);
  assert.equal(requests.length, 2);
  const [first, last] = requests;
  assert.ok(first.payload.revision < last.payload.revision);
  assert.equal(last.path, '/api/preferences');
  assert.equal(last.payload.value, false);
  assert.equal(last.options.keepalive, true);
  last.resolve({});
  await pane.flush();
  first.reject(new Error('late failure'));
  await tick();
  assert.deepEqual(failures, []);
  pane.save('lang', 'zh');
  requests[2].reject(new Error('offline'));
  await pane.flush();
  assert.deepEqual(failures, ['lang']);
});

test('per-book zoom keeps the newest 60 books in shared or unavailable storage', async () => {
  for (const storage of [cache(), null]) {
    const pane = createReaderPreferences({ storage });
    const peer = storage ? createReaderPreferences({ storage }) : pane;
    for (let n = 0; n < 61; n++) pane.saveDocZoom('book:' + n, { mode: 'page-fit' });
    peer.saveDocZoom('book:1', { mode: 'custom', scale: 1.25 });
    await delay(0);
    assert.equal(pane.loadDocZoom('book:0'), null);
    assert.deepEqual(pane.loadDocZoom('book:1'), { mode: 'custom', scale: 1.25 });
    assert.deepEqual(peer.loadDocZoom('book:60'), { mode: 'page-fit' });
    if (storage) assert.equal(storage.length, 60);
  }
});
