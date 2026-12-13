// Legacy response decoders only. No credentials, network transport or gateway imports.
export function extractJsonObject(raw) {
  const text = String(raw || '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fence ? fence[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch {}
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return JSON.parse(candidate.slice(start, end + 1));
  }
  throw new Error('Malformed JSON object');
}

async function* boundedBytes(body) {
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > 4 * 1024 * 1024) throw new Error('AI response too large');
    yield chunk;
  }
}

function parseEventBlock(block) {
  return block.split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n');
}

async function* events(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for await (const chunk of boundedBytes(body)) {
    pending += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = /\r?\n\r?\n/.exec(pending))) {
      const data = parseEventBlock(pending.slice(0, end.index));
      pending = pending.slice(end.index + end[0].length);
      if (data) yield data;
    }
  }
  pending += decoder.decode();
  if (pending.trim()) {
    const tail = parseEventBlock(pending);
    if (tail) yield tail;
  }
}

function extract(provider, data, streaming) {
  if (data.error || data.type === 'error') throw new Error('AI provider returned an error');
  if (provider === 'gemini') {
    const candidate = data.candidates?.[0];
    return {
      text: (candidate?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join(''),
      reason: candidate?.finishReason,
    };
  }
  if (provider === 'anthropic') {
    const blocks = streaming ? [data.content_block, data.delta] : data.content || [];
    return {
      text: blocks.filter(p => p?.type === 'text' || p?.type === 'text_delta').map(p => p.text).join(''),
      reason: data.delta?.stop_reason || data.stop_reason,
    };
  }
  const first = data.choices?.[0];
  return { text: (streaming ? first?.delta : first?.message)?.content, reason: first?.finish_reason };
}

export async function readAnswer(response, provider, onProgress, onHeartbeat = null) {
  if (!response.ok) throw new Error(`${provider} API HTTP ${response.status}`);
  let answer = '';
  const append = (data, streaming) => {
    const { text, reason } = extract(provider, data, streaming);
    if (reason && !['STOP', 'stop', 'end_turn', 'stop_sequence'].includes(reason)) {
      throw new Error('AI response incomplete or blocked');
    }
    if (typeof text === 'string' && text) {
      answer += text;
      if (answer.length > 20000) throw new Error('AI annotation exceeds 20000 characters');
      onProgress(answer);
    }
    return reason;
  };
  if (response.headers.get('content-type')?.includes('application/json')) {
    // Some compatible endpoints ignore stream=true and return one message.
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    for await (const chunk of boundedBytes(response.body)) text += decoder.decode(chunk, { stream: true });
    append(JSON.parse(text + decoder.decode()), false);
  } else {
    let finished = false;
    for await (const payload of events(response.body)) {
      onHeartbeat?.();
      if (payload.trim() === '[DONE]' && provider !== 'gemini' && provider !== 'anthropic') {
        finished = true;
        break;
      }
      let data;
      try { data = JSON.parse(payload); } catch { throw new Error('Malformed AI stream'); }
      const reason = append(data, true);
      if ((provider === 'anthropic' && data.type === 'message_stop')
          || (provider === 'gemini' && reason === 'STOP')) {
        finished = true;
        break;
      }
      if (provider !== 'gemini' && provider !== 'anthropic' && (reason === 'stop' || reason === 'stop_sequence')) {
        finished = true;
      }
    }
    if (!finished) throw new Error('AI stream interrupted before completion');
  }
  if (!answer.trim()) throw new Error('AI provider returned an empty answer');
  return answer.trim();
}
