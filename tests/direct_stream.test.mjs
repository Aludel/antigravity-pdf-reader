import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskCapture } from '../sidecars/reader/transfers.mjs';
import { callDirectAiProvider, extractJsonObject, readAnswer } from '../sidecars/reader/direct-stream.mjs';
import { knowledgeLinkRoutes } from '../sidecars/reader/knowledge-link-routes.mjs';

function sse(...frames) {
  const bytes = Buffer.from(': ping\r\n\r\n' + frames.map(frame =>
    'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\r\n\r\n').join(''));
  return new Response(new ReadableStream({
    start(c) {
      for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

const delta = content => ({ choices: [{ delta: { content } }] });
test('decodes split UTF-8, line breaks and multiple streamed answers', async () => {
  for (const provider of ['openai', 'deepseek']) {
    const updates = [];
    const value = await readAnswer(sse(delta('字'), delta('符'), '[DONE]'), provider, t => updates.push(t));
    assert.equal(value, '字符');
    assert.deepEqual(updates, ['字', '字符']);
  }
});

test('only emits visible Gemini and Claude text, never thought fragments', async () => {
  const gemini = sse({ candidates: [{ content: { parts: [{ thought: true, text: 'private' }, { text: 'answer' }] },
    finishReason: 'STOP' }] });
  assert.equal(await readAnswer(gemini, 'gemini', () => {}), 'answer');
  const claude = sse({ delta: { type: 'thinking_delta', thinking: 'private' } },
    { delta: { type: 'text_delta', text: 'visible' } }, { type: 'message_stop' });
  assert.equal(await readAnswer(claude, 'anthropic', () => {}), 'visible');
});

test('rejects interrupted, truncated, malformed or failed streams before committing', async () => {
  for (const tail of [[], ['broken'], [{ error: {} }], [{ choices: [{ finish_reason: 'length' }] }, '[DONE]']]) {
    await assert.rejects(readAnswer(sse(delta('partial'), ...tail), 'openai', () => {}));
  }
  const json = Response.json({ choices: [{ message: { content: 'complete' } }] });
  assert.equal(await readAnswer(json, 'openai', () => {}), 'complete');
});

test('bounds non-streaming JSON including metadata before parsing', async () => {
  const body = new Response(new Uint8Array(4194305), { headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(readAnswer(body, 'openai', () => {}), /too large/);
});

test('direct AI reads only approved bytes and rejects changed captures', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pdf-reader-capture-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const path = join(root, 'image.png');
  const original = Buffer.alloc(128, 7);
  await fs.writeFile(path, original);
  assert.deepEqual(await readTaskCapture(path, original.length), original);
  await assert.rejects(readTaskCapture(path, original.length - 1), /32 MiB total/);
  await fs.truncate(path, 12 * 1024 * 1024 + 1);
  await assert.rejects(readTaskCapture(path, 32 * 1024 * 1024), /12 MiB per image/);

  // Deterministically mutate the fixture between measurement and the first read.
  const open = fs.open;
  let mutate, read, handle;
  t.mock.method(fs, 'open', async (...args) => {
    const file = handle = await open(...args);
    const readPart = file.read.bind(file);
    file.read = async (buffer, offset, length, position) => {
      if (!offset) await mutate();
      const result = await readPart(buffer, offset, Math.min(length, 32), position);
      read += result.bytesRead;
      return result;
    };
    return file;
  });
  for (mutate of [
    () => fs.appendFile(path, original),
    () => fs.truncate(path, 1),
    async () => {
      await fs.writeFile(path + '.new', original);
      await fs.rename(path + '.new', path);
    },
  ]) {
    await fs.writeFile(path, original);
    read = 0;
    await assert.rejects(readTaskCapture(path, original.length), /capture changed/);
    assert.ok(read > 0 && read <= original.length);
    assert.equal(handle.fd, -1);
  }
});
test('link suggestion limits reach every provider envelope without changing other paths', async t => {
  let request;
  let provider;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    request = { url, body: JSON.parse(opts.body) };
    const json = provider === 'gemini'
      ? { candidates: [{ content: { parts: [{ text: 'answer' }] }, finishReason: 'STOP' }] }
      : provider === 'anthropic' ? { content: [{ type: 'text', text: 'answer' }], stop_reason: 'end_turn' }
        : { choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }] };
    return Response.json(json);
  });
  const readCap = (body, name) => name === 'gemini' ? body.generationConfig?.maxOutputTokens
    : name === 'openai' ? body.max_completion_tokens : body.max_tokens;
  for (provider of ['gemini', 'openai', 'deepseek', 'anthropic']) {
    const cfg = { provider, endpoint: 'http://127.0.0.1/local-mock', model: 'fixture', apiKey: 'fixture' };
    const send = options => callDirectAiProvider(cfg, 'synthetic prompt', [], new AbortController().signal,
      () => {}, options);
    await send({ maxTokens: 1000, applyOutputLimit: true });
    assert.equal(readCap(request.body, provider), 1000, provider);
    await send({ maxTokens: 8192 });
    assert.equal(readCap(request.body, provider), provider === 'anthropic' ? 8192 : undefined, provider);
    await send({ assessmentTokens: 600 });
    assert.equal(readCap(request.body, provider), 600, provider);
    await send({});
    assert.equal(readCap(request.body, provider), provider === 'anthropic' ? 2048 : undefined, provider);
  }
});

test('link gateway retries the same SQLite receipt after an ambiguous worker result', async () => {
  const cfg = { provider: 'openai', recipient: 'localhost', model: 'fixture', endpoint_id: 'fixture-endpoint' };
  const scope = { doc: 'fixture', fp: 'fixture-edition' };
  const handlers = new Map();
  const calls = [];
  const graph = { ok: true, nodes: [], edges: [], revision: 9, link_committed_revision: 8 };
  let generations = 0;
  const link = knowledgeLinkRoutes({
    api: (route, handler) => handlers.set(route, handler),
    requireDoc: async () => ({ id: scope.doc, fp: scope.fp, pages: 1 }),
    detectDirectAiProvider: () => cfg,
    callDirectAiProvider: async () => {
      generations++;
      return '{"edges":[]}';
    },
    worker: { async call(method, d) {
      assert.equal(method, 'knowledge_links');
      if (d.op === 'budget' || d.op === 'reserve') return { remaining: 4, limit: 5 };
      if (d.op === 'prepare') return { candidates: [{ id: 'fixture-target' }], excerpts: [] };
      if (d.op === 'validate') return [{ id: '1', explicit: true }, { id: '2', explicit: false }];
      assert.equal(d.op, 'commit');
      calls.push(d);
      if (calls.length === 1) throw new Error('Storage RPC timeout: knowledge_links');
      if (calls.length === 3) throw new Error('Graph changed in another window');
      return graph;
    } },
  });
  const settings = handlers.get('/api/knowledge/links');
  const generate = handlers.get('/api/ai/knowledge-links');
  const { grant } = await settings({ ...cfg, ...scope, op: 'arm', mode: 'auto', first: 1, last: 1 });
  const { link_ai_request: request } = link.afterManualSave(
    { op: 'add', fp: scope.fp, link_grant: grant },
    { id: scope.doc }, { selected: 'fixture-new', revision: 7 });
  const submission = { ...scope, grant, request };
  await generate(submission);
  const auto = { ...submission, op: 'accept_auto', ids: ['1'] };
  await assert.rejects(settings(auto), /timeout/);
  assert.deepEqual(await settings(auto), { ok: true, graph });
  assert.deepEqual(calls[1], calls[0], 'same identity, staged selection and original revision');
  assert.equal(generations, 1);
  await assert.rejects(settings({ ...submission, op: 'accept', ids: ['2'] }), /changed in another window/);
  assert.equal(calls[2].revision, graph.link_committed_revision,
    'a later graph read must not rebase the remaining staged review');
  assert.notEqual(calls[0].commit_id, calls[2].commit_id, 'auto and review decisions are scoped separately');
  await settings({ ...submission, op: 'revoke' });
  await assert.rejects(settings(auto), /off/);
  assert.equal(calls.length, 3);
});

function linkExpiryFixture(callWorker, send) {
  const cfg = { provider: 'openai', recipient: 'localhost', model: 'expiry-test', endpoint_id: 'loopback' };
  const handlers = new Map();
  const routes = knowledgeLinkRoutes({
    api: (path, handler) => handlers.set(path, handler),
    requireDoc: async id => ({ id, fp: id + '-edition', pages: 1 }),
    detectDirectAiProvider: () => cfg,
    callDirectAiProvider: send,
    worker: { call: (_, fields) => callWorker(fields) },
  });
  const settings = handlers.get('/api/knowledge/links');
  return {
    settings,
    generate: handlers.get('/api/ai/knowledge-links'),
    async arm(doc) {
      const fp = doc + '-edition';
      return { doc, fp, ...await settings({ ...cfg, doc, fp, op: 'arm', mode: 'auto', first: 1, last: 1 }) };
    },
    stage({ doc, fp, grant }) {
      const { link_ai_request: request } = routes.afterManualSave(
        { op: 'add', fp, link_grant: grant }, { id: doc }, { selected: 'new-card', revision: 1 });
      return { doc, fp, grant, request };
    },
  };
}

test('gateway expiry aborts only the expired grant without receiving a reader revoke', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const timers = t.mock.method(globalThis, 'setTimeout', globalThis.setTimeout);
  const clearing = t.mock.method(globalThis, 'clearTimeout', globalThis.clearTimeout);
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const sends = [];
  const operations = [];
  const fixture = linkExpiryFixture(async ({ doc, op }) => {
    operations.push([doc, op]);
    if (op === 'budget' || op === 'reserve') return { remaining: 5 };
    if (op === 'prepare') return { doc, candidates: [{ id: 'a' }] };
    throw new Error('Expired provider replies must not reach validation or storage');
  }, async (_, prompt, _images, signal) => new Promise(resolve => {
    // Deliberately allow a late provider reply even after the signal is aborted.
    const { doc } = JSON.parse(prompt.split('\n').at(-1));
    sends.push({ doc, signal, finish: () => resolve('{"edges":[]}') });
    if (sends.length === 2) started();
  }));
  const old = await fixture.arm('first');
  t.mock.timers.tick(10_000);
  const other = await fixture.arm('second');
  const otherTimer = timers.mock.calls.at(-1).result;
  t.mock.timers.tick(old.expires - Date.now() - 5_000);
  const olderSubmission = fixture.stage(old);
  const otherSubmission = fixture.stage(other);
  const older = assert.rejects(fixture.generate(olderSubmission), /off/);
  const newer = assert.rejects(fixture.generate(otherSubmission), /off/);
  await ready;
  const firstSignal = sends.find(p => p.doc === old.doc).signal;
  const secondSignal = sends.find(p => p.doc === other.doc).signal;
  t.mock.timers.tick(4_999);
  assert.equal(firstSignal.aborted, false);
  t.mock.timers.tick(1);
  // There was no intervening HTTP or IPC action when the actual deadline passed.
  assert.equal(firstSignal.aborted, true);
  assert.match(firstSignal.reason.message, /expired/);
  assert.equal(secondSignal.aborted, false);
  await assert.rejects(fixture.settings({ ...olderSubmission, op: 'accept_auto', ids: ['1'] }), /off/);
  assert.throws(() => fixture.generate(olderSubmission), /off/);
  await fixture.settings({ ...otherSubmission, op: 'revoke' });
  assert.equal(secondSignal.aborted, true);
  assert.ok(clearing.mock.calls.some(({ arguments: args }) => args[0] === otherTimer));
  for (const sent of sends) sent.finish();
  await Promise.all([older, newer]);
  assert.deepEqual(operations.map(([, op]) => op).sort(), ['budget', 'budget', 'prepare', 'prepare', 'reserve', 'reserve']);
});

test('expired link authorization is not reusable after delayed preflight, reservation or validation', async t => {
  for (const phase of ['prepare', 'reserve', 'validate']) {
    await t.test(phase, async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
      const calls = [];
      let postpone;
      let entered;
      const arrived = new Promise(resolve => { entered = resolve; });
      const values = { budget: { remaining: 5 }, reserve: { remaining: 4 }, prepare: { candidates: [{ id: 'a' }] },
        validate: [{ id: '1', explicit: true }] };
      const fixture = linkExpiryFixture(async ({ op }) => {
        calls.push(op);
        if (op === phase) await new Promise(resolve => { postpone = resolve; entered(); });
        return values[op];
      }, async () => { calls.push('provider'); return '{"edges":[]}'; });
      const armed = await fixture.arm('book');
      t.mock.timers.tick(armed.expires - Date.now() - 1);
      const staged = fixture.stage(armed);
      const reply = assert.rejects(fixture.generate(staged), /off/);
      await arrived;
      t.mock.timers.tick(1);
      postpone();
      await reply;
      await assert.rejects(fixture.settings({ ...staged, op: 'accept_auto', ids: ['1'] }), /off/);
      assert.deepEqual(calls, ['budget', 'prepare', 'reserve', 'provider', 'validate'].slice(
        0, { prepare: 2, reserve: 3, validate: 5 }[phase]));
    });
  }
});

test('flushes trailing SSE block at EOF and accepts OpenAI stop without [DONE]', async () => {
  const noTrailingBlank = new Response(
    'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]',
    { headers: { 'content-type': 'text/event-stream' } },
  );
  assert.equal(await readAnswer(noTrailingBlank, 'openai', () => {}), 'hi');

  const stopWithoutDone = sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] });
  assert.equal(await readAnswer(stopWithoutDone, 'openai', () => {}), 'ok');

  const truncatedWithoutDone = sse({ choices: [{ delta: { content: 'cut' }, finish_reason: 'length' }] });
  await assert.rejects(readAnswer(truncatedWithoutDone, 'openai', () => {}), /incomplete or blocked/);
});

test('fires onHeartbeat for thinking and thought SSE chunks', async () => {
  let beats = 0;
  const gemini = sse(
    { candidates: [{ content: { parts: [{ thought: true, text: 'pondering' }] } }] },
    { candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] },
  );
  assert.equal(await readAnswer(gemini, 'gemini', () => {}, () => { beats++; }), 'done');
  assert.equal(beats, 2);

  beats = 0;
  const claude = sse(
    { delta: { type: 'thinking_delta', thinking: 'pondering' } },
    { delta: { type: 'text_delta', text: 'ready' } },
    { type: 'message_stop' },
  );
  assert.equal(await readAnswer(claude, 'anthropic', () => {}, () => { beats++; }), 'ready');
  assert.equal(beats, 3);
});

test('custom OpenAI endpoint retries once with max_tokens on HTTP 400 max_completion_tokens error', async t => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    const body = JSON.parse(opts.body);
    seen.push(body);
    if (seen.length === 1) {
      return new Response(
        JSON.stringify({ error: { message: 'Unsupported parameter: max_completion_tokens' } }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      );
    }
    return Response.json({ choices: [{ message: { content: 'retried-ok' }, finish_reason: 'stop' }] });
  });
  const cfg = { provider: 'openai', endpoint: 'http://127.0.0.1:8000/v1/chat/completions', model: 'm', apiKey: 'k' };
  const answer = await callDirectAiProvider(cfg, 'prompt', [], new AbortController().signal, () => {}, {
    maxTokens: 1000, applyOutputLimit: true,
  });
  assert.equal(answer, 'retried-ok');
  assert.equal(seen.length, 2);
  assert.equal(seen[0].max_completion_tokens, 1000);
  assert.equal(seen[0].max_tokens, undefined);
  assert.equal(seen[1].max_tokens, 1000);
  assert.equal(seen[1].max_completion_tokens, undefined);

  // Official api.openai.com host must NOT retry on HTTP 400.
  let officialCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    officialCalls++;
    return new Response('max_completion_tokens', { status: 400 });
  });
  const officialCfg = { provider: 'openai', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'm', apiKey: 'k' };
  await assert.rejects(
    callDirectAiProvider(officialCfg, 'prompt', [], new AbortController().signal, () => {}, {
      maxTokens: 1000, applyOutputLimit: true,
    }),
    /HTTP 400/,
  );
  assert.equal(officialCalls, 1);
});

test('extractJsonObject parses fenced JSON and prose-wrapped objects', () => {
  assert.deepEqual(extractJsonObject('Here is the result:\n```json\n{"edges":[{"id":1}]}\n```\nThanks!'), {
    edges: [{ id: 1 }],
  });
  assert.deepEqual(extractJsonObject('Prefix {"a": "val {1}", "b": 2} suffix'), { a: 'val {1}', b: 2 });
  const quotedFence = { edges: [{ quote: '```\nx -= gradient\n```' }] };
  const raw = JSON.stringify(quotedFence);
  assert.deepEqual(extractJsonObject(raw), quotedFence);
  assert.deepEqual(extractJsonObject('Intro\n```json\n' + raw + '\n```\nEnd'), quotedFence);
  assert.throws(() => extractJsonObject('no json object here'), /Malformed JSON/);
});
