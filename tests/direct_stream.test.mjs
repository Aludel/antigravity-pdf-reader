import test from 'node:test';
import assert from 'node:assert/strict';
import { readAnswer } from '../sidecars/reader/direct-stream.mjs';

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
