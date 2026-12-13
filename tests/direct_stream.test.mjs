import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskCapture } from '../sidecars/reader/transfers.mjs';
import { callDirectAiProvider, readAnswer } from '../sidecars/reader/direct-stream.mjs';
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
