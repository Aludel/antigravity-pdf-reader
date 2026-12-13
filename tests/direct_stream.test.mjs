import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskCapture } from '../sidecars/reader/transfers.mjs';
import { extractJsonObject, readAnswer } from '../sidecars/reader/direct-stream.mjs';

test('reader entry points cannot import a direct model transport', async () => {
  const reader = new URL('../sidecars/reader/', import.meta.url);
  const legacy = await import('../sidecars/reader/direct-stream.mjs');
  assert.equal('callDirectAiProvider' in legacy, false);
  for (const dir of [reader, new URL('modules/', reader)]) {
    for (const file of await fs.readdir(dir)) {
      if (!/\.m?js$/.test(file)) continue;
      const source = await fs.readFile(new URL(file, dir), 'utf8');
      assert.doesNotMatch(source, /direct-stream\.mjs|callDirectAiProvider/, file);
    }
  }
});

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

test('legacy capture guard reads only approved bytes and rejects changed captures', async t => {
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
