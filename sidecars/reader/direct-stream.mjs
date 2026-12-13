// Only the gateway consumes provider SSE. The embedded reader polls task status.
async function* boundedBytes(body) {
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > 4 * 1024 * 1024) throw new Error('AI response too large');
    yield chunk;
  }
}

async function* events(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for await (const chunk of boundedBytes(body)) {
    pending += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = /\r?\n\r?\n/.exec(pending))) {
      const lines = pending.slice(0, end.index).split(/\r?\n/);
      pending = pending.slice(end.index + end[0].length);
      const data = lines.filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart()).join('\n');
      if (data) yield data;
    }
  }
  decoder.decode();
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

export async function readAnswer(response, provider, onProgress) {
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
    }
    if (!finished) throw new Error('AI stream interrupted before completion');
  }
  if (!answer.trim()) throw new Error('AI provider returned an empty answer');
  return answer.trim();
}

export async function callDirectAiProvider(cfg, promptText, images, signal, onProgress, opts = {}) {
  // Other paths may use maxTokens only for Claude, which requires a limit.
  // Link suggestions opt into the same hard cap on every provider.
  const outputLimit = opts.assessmentTokens || (opts.applyOutputLimit ? opts.maxTokens : undefined);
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
    return readAnswer(res, cfg.provider, onProgress);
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
    return readAnswer(res, cfg.provider, onProgress);
  }
  const content = [{ type: 'text', text: promptText }];
  for (const img of images) {
    content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${img.base64}` } });
  }
  const res = await fetch(cfg.endpoint, {
    method: 'POST', redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({ model: cfg.model, stream: true, messages: [{ role: 'user', content }],
      ...(outputLimit ? { [cfg.provider === 'deepseek' ? 'max_tokens' : 'max_completion_tokens']: outputLimit } : {}) }),
  });
  return readAnswer(res, cfg.provider, onProgress);
}
