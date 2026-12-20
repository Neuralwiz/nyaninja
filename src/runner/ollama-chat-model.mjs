import { isImagePart } from '../core/mission-memory.mjs';

const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen3.5:4b';
// The Operator already rebases its text context and scopes the available tools.
// Bound the serialized transport, including schemas, without dropping tools or
// splitting a batch of assistant calls from its results.
const MAX_REQUEST_BYTES = 1024 * 1024;

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return JSON.stringify(content ?? '');
  // This adapter sends text-only messages. Serializing tool screenshots as
  // base64 prose can spend the entire window without providing visual evidence.
  return content.map(part => {
    if (isImagePart(part)) return '[Image omitted by the text-only local adapter. Visual inspection unavailable.]';
    if (typeof part === 'string') return part;
    if (['text', 'input_text'].includes(part?.type) && typeof part.text === 'string') return part.text;
    return JSON.stringify(part);
  }).join('\n');
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1) throw new Error('OLLAMA_CHAT_MESSAGES_INVALID');
  return messages.map(message => {
    if (!message || !['system','user','assistant','tool'].includes(message.role)) throw new Error('OLLAMA_CHAT_MESSAGE_INVALID');
    if (message.role === 'assistant' && Array.isArray(message.toolCalls)) {
      return {
        role: 'assistant',
        content: messageText(message.content ?? ''),
        tool_calls: message.toolCalls.map(call => ({
          id: String(call.id),
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) }
        }))
      };
    }
    if (message.role === 'tool') return {
      role: 'tool', tool_call_id: String(message.toolCallId ?? ''),
      content: messageText(message.content ?? '')
    };
    return { role: message.role, content: messageText(message.content ?? '') };
  });
}

function normalizeTools(tools) {
  if (!Array.isArray(tools)) throw new Error('OLLAMA_CHAT_TOOLS_INVALID');
  return tools.map(tool => {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool?.name ?? '') || typeof tool.description !== 'string') {
      throw new Error('OLLAMA_CHAT_TOOL_INVALID');
    }
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description.slice(0, 1000),
        parameters: tool.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false }
      }
    };
  });
}

function parseArguments(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') throw new Error('OLLAMA_CHAT_TOOL_ARGUMENTS_INVALID');
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw new Error('OLLAMA_CHAT_TOOL_ARGUMENTS_INVALID'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('OLLAMA_CHAT_TOOL_ARGUMENTS_INVALID');
  return parsed;
}

/**
 * OpenAI-compatible Ollama adapter for the main NyaNinja agent loop.
 * It deliberately has no paid-provider fallback: a local-model failure must never spend xAI credits.
 */
export function createOllamaChatModel({
  baseUrl = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 180_000,
  maxOutputTokens = 4096,
  temperature = 0.2
} = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) throw new Error('OLLAMA_BASE_URL_INVALID');
  if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._/-]{0,119}$/.test(model)) throw new Error('OLLAMA_MODEL_INVALID');
  if (typeof fetchImpl !== 'function') throw new Error('OLLAMA_FETCH_REQUIRED');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300_000) throw new Error('OLLAMA_TIMEOUT_INVALID');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 64 || maxOutputTokens > 8192) throw new Error('OLLAMA_OUTPUT_LIMIT_INVALID');
  if (typeof temperature !== 'number' || temperature < 0 || temperature > 1) throw new Error('OLLAMA_TEMPERATURE_INVALID');

  return Object.freeze({
    provider: 'ollama-local',
    model,
    async complete({ messages, tools = [], signal, onEvent } = {}) {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('OLLAMA_CHAT_TIMEOUT')), timeoutMs);
      const abort = () => controller.abort(signal?.reason ?? new Error('OLLAMA_CHAT_ABORTED'));
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      try {
        const definitions = normalizeTools(tools);
        const body = JSON.stringify({
          model,
          messages: normalizeMessages(messages),
          ...(definitions.length ? { tools: definitions, tool_choice: 'auto' } : {}),
          stream: false,
          temperature,
          max_tokens: maxOutputTokens
        });
        if (body.length > MAX_REQUEST_BYTES || new TextEncoder().encode(body).byteLength > MAX_REQUEST_BYTES) {
          throw new Error('OLLAMA_CHAT_REQUEST_TOO_LARGE');
        }
        const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: controller.signal
        });
        if (!response.ok) {
          const status = response.status;
          const error = new Error(status === 404 ? 'OLLAMA_MODEL_UNAVAILABLE'
            : status === 429 ? 'OLLAMA_RATE_LIMITED'
            : status >= 500 ? 'OLLAMA_UPSTREAM_UNAVAILABLE' : 'OLLAMA_REQUEST_REJECTED');
          error.code = error.message;
          error.status = status;
          error.retryable = status === 429 || status >= 500;
          throw error;
        }
        const payload = await response.json();
        const choice = payload?.choices?.[0];
        const message = choice?.message;
        if (!message || typeof message !== 'object') throw new Error('OLLAMA_CHAT_RESPONSE_EMPTY');
        const usage = payload.usage && typeof payload.usage === 'object' ? {
          input_tokens: Number.isSafeInteger(payload.usage.prompt_tokens) ? payload.usage.prompt_tokens : null,
          output_tokens: Number.isSafeInteger(payload.usage.completion_tokens) ? payload.usage.completion_tokens : null
        } : null;
        const telemetry = {
          costUsd: 0, costSource: 'local',
          durationMs: Date.now() - startedAt,
          inputTokens: usage?.input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : 'unknown'
        };
        if (!Array.isArray(message.tool_calls ?? []) || (message.tool_calls ?? []).length > 24) {
          throw new Error('OLLAMA_CHAT_TOOL_CALLS_INVALID');
        }
        const calls = (message.tool_calls ?? []).map(call => {
          const id = typeof call?.id === 'string' ? call.id : '';
          const name = call?.function?.name;
          if (!id || id.length > 128 || !/^[a-zA-Z0-9_-]{1,64}$/.test(name ?? '')) {
            throw new Error('OLLAMA_CHAT_TOOL_CALL_INVALID');
          }
          return { id, name, arguments: parseArguments(call.function?.arguments ?? '{}') };
        });
        if (calls.length) {
          onEvent?.({ type: 'model_progress', phase: 'local_tool_calls', count: calls.length });
          return { kind: 'tool_calls', calls, usage, telemetry };
        }
        const text = typeof message.content === 'string' ? message.content : '';
        return { kind: 'final', text, usage, telemetry };
      } catch (error) {
        if (controller.signal.aborted) {
          throw new Error(signal?.aborted ? 'OLLAMA_CHAT_ABORTED' : 'OLLAMA_CHAT_TIMEOUT');
        }
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
  });
}
