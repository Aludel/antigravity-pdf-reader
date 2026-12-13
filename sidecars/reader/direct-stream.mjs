// Only the gateway consumes provider SSE. The embedded reader polls task status.
export function extractJsonObject(raw) {
  const text = String(raw || '').trim();
  // Fence-like text inside a JSON string is valid response data, not framing.
  try { return JSON.parse(text); } catch {}
  const fence = text.match(/^[ \t]*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/im);
  if (fence) {
    try { return JSON.parse(fence[1]); } catch {}
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return JSON.parse(text.slice(start, end + 1));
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

function isCustomOpenAiEndpoint(cfg) {
  const url = cfg.baseUrl || cfg.endpoint;
  if (cfg.provider !== 'openai' || !url) return false;
  try {
    return new URL(url).hostname.toLowerCase() !== 'api.openai.com';
  } catch {
    return false;
  }
}

export async function callDirectAiProvider(cfg, promptText, images, signal, onProgress, opts = {}) {
  // Other paths may use maxTokens only for Claude, which requires a limit.
  // Link suggestions opt into the same hard cap on every provider.
  const outputLimit = opts.assessmentTokens || (opts.applyOutputLimit ? opts.maxTokens : undefined);
  const onHeartbeat = typeof opts.onHeartbeat === 'function' ? opts.onHeartbeat : null;
  if (cfg.provider === 'gemini') {
    const parts = [{ text: promptText }];
    for (const img of images) {
      parts.push({ inline_data: { mime_type: 'image/png', data: img.base64 } });
    }
    const res = await fetch(cfg.endpoint, {
      method: 'POST', redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts }],
        ...(outputLimit ? { generationConfig: { maxOutputTokens: outputLimit } } : {}) }),
    });
    return readAnswer(res, cfg.provider, onProgress, onHeartbeat);
  }
  if (cfg.provider === 'anthropic') {
    const content = [{ type: 'text', text: promptText }];
    for (const img of images) {
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: img.base64 } });
    }
    const res = await fetch(cfg.endpoint, {
      method: 'POST', redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: cfg.model, stream: true, max_tokens: opts.assessmentTokens || opts.maxTokens || 2048, messages: [{ role: 'user', content }] }),
    });
    return readAnswer(res, cfg.provider, onProgress, onHeartbeat);
  }
  const content = [{ type: 'text', text: promptText }];
  for (const img of images) {
    content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${img.base64}` } });
  }
  const sendOpenAi = (limitField) => fetch(cfg.endpoint, {
    method: 'POST', redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({ model: cfg.model, stream: true, messages: [{ role: 'user', content }],
      ...(outputLimit ? { [limitField]: outputLimit } : {}) }),
  });
  let res = await sendOpenAi(cfg.provider === 'deepseek' ? 'max_tokens' : 'max_completion_tokens');
  // Custom OpenAI-compatible gateways (vLLM/Ollama/OpenRouter/etc.) may reject max_completion_tokens with HTTP 400
  // before generation starts. Retry once with max_tokens only in that specific unbilled 400 case.
  if (!res.ok && res.status === 400 && outputLimit && isCustomOpenAiEndpoint(cfg)) {
    const errBody = await res.text().catch(() => '');
    if (/max_completion_tokens/i.test(errBody)) {
      res = await sendOpenAi('max_tokens');
    } else {
      throw new Error(`${cfg.provider} API HTTP ${res.status}`);
    }
  }
  return readAnswer(res, cfg.provider, onProgress, onHeartbeat);
}
