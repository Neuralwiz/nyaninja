function parseSseFrame(frame) {
  let data = '';
  for (const line of frame.split(/\r?\n/)) if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trim();
  if (!data || data === '[DONE]') return null;
  try { return JSON.parse(data); } catch { return null; }
}
async function readResponseStream(response, onEvent) {
  if (!response.body?.getReader) throw new Error('XAI_STREAM_BODY_MISSING');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', finalResponse = null;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/); buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const event = parseSseFrame(frame); if (!event) continue;
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') onEvent?.({ type: 'text_delta', text: event.delta });
        else if (event.type?.startsWith('response.web_search_call.')) onEvent?.({ type: 'web_search_progress', phase: event.type });
        else if (event.type === 'response.completed') finalResponse = event.response ?? event;
        else if (event.type === 'response.failed' || event.type === 'error') {
          const error = new Error('XAI_RESPONSE_FAILED');
          error.code = 'XAI_RESPONSE_FAILED';
          error.retryable = true;
          throw error;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const event = parseSseFrame(buffer);
      if (event?.type === 'response.completed') finalResponse = event.response ?? event;
    }
  } catch (error) {
    try { await reader.cancel(error); } catch {}
    throw error;
  } finally { reader.releaseLock(); }
  if (!finalResponse) {
    const error = new Error('XAI_RESPONSE_INCOMPLETE');
    error.code = 'XAI_RESPONSE_INCOMPLETE';
    error.retryable = true;
    throw error;
  }
  return finalResponse;
}
function outputText(result) {
  if (typeof result?.output_text === 'string') return result.output_text;
  return (result?.output ?? []).flatMap(item => Array.isArray(item.content) ? item.content : [])
    .filter(item => item.type === 'output_text' || item.type === 'text').map(item => item.text ?? '').join('\n');
}
function responseTools(tools) {
  return (tools ?? []).map(tool => ({
    type: 'function', name: tool.name, description: tool.description,
    parameters: tool.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false },
    strict: false
  }));
}
function responseInput(messages) {
  const input = [];
  for (const message of messages ?? []) {
    if (message.role === 'assistant' && Array.isArray(message.toolCalls)) {
      for (const call of message.toolCalls) input.push({
        type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments ?? {})
      });
    } else if (message.role === 'tool') {
      const output = Array.isArray(message.content)
        ? message.content
        : String(message.content ?? '');
      input.push({ type: 'function_call_output', call_id: message.toolCallId, output });
    } else {
      input.push({ role: message.role, content: message.content });
    }
  }
  return input;
}
export function createXaiResponsesModel({ apiKey, model = 'grok-4.7', fetchImpl = globalThis.fetch, maxOutputTokens = 2048 } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('XAI_API_KEY_REQUIRED');
  if (typeof fetchImpl !== 'function') throw new Error('XAI_FETCH_REQUIRED');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 64 || maxOutputTokens > 8192) throw new Error('XAI_OUTPUT_LIMIT_INVALID');
  return Object.freeze({
    provider: 'xai-responses', model,
    async complete({ messages, tools = [], signal, onEvent } = {}) {
      const definitions = responseTools(tools);
      let response;
      try {
        response = await fetchImpl('https://api.x.ai/v1/responses', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            model, input: responseInput(messages), max_output_tokens: maxOutputTokens,
            store: false, stream: true, ...(definitions.length ? { tools: definitions, tool_choice: 'auto' } : {})
          }),
          signal
        });
      } catch (cause) {
        if (signal?.aborted) throw cause;
        const error = new Error('XAI_NETWORK_ERROR');
        error.code = 'XAI_NETWORK_ERROR';
        error.retryable = true;
        throw error;
      }
      if (!response.ok) {
        let payload = null;
        try { payload = await response.clone().json(); } catch {}
        throw providerError(response, payload);
      }
      const result = await readResponseStream(response, onEvent);
      const calls = (result.output ?? []).filter(item => item.type === 'function_call').map(item => {
        let args;
        try { args = JSON.parse(item.arguments ?? '{}'); } catch { throw new Error('XAI_FUNCTION_ARGUMENTS_INVALID'); }
        return { id: item.call_id, name: item.name, arguments: args };
      });
      if (calls.length) return { kind: 'tool_calls', calls };
      const text = outputText(result);
      return text.trim() ? { kind: 'final', text, usage: result.usage ?? null } : { kind: 'final', text: 'Jag fick inget textinnehåll från modellen.' };
    }
  });
}
