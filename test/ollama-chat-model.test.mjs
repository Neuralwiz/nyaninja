import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaChatModel } from '../src/runner/ollama-chat-model.mjs';

test('local Ollama adapter maps agent messages and tool schemas to OpenAI-compatible chat', async () => {
  let request;
  const model = createOllamaChatModel({
    baseUrl: 'http://127.0.0.1:11434/',
    model: 'qwen3.5:4b',
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({
          choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [{
            id: 'call_1', type: 'function',
            function: { name: 'workspace_read_file', arguments: '{"path":"README.md"}' }
          }] } }],
          usage: { prompt_tokens: 120, completion_tokens: 24 }
        })
      };
    }
  });
  const result = await model.complete({
    messages: [
      { role: 'system', content: 'You are NyaNinja.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_prev', name: 'search_web', arguments: { query: 'Mars' } }] },
      { role: 'tool', toolCallId: 'call_prev', content: 'Search result' },
      { role: 'user', content: 'Read the README.' }
    ],
    tools: [{ name: 'workspace_read_file', description: 'Read a file', inputSchema: {
      type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false
    } }]
  });
  assert.equal(request.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(request.body.model, 'qwen3.5:4b');
  assert.equal(request.body.stream, false);
  assert.equal(request.body.messages[1].tool_calls[0].function.name, 'search_web');
  assert.equal(request.body.messages[2].tool_call_id, 'call_prev');
  assert.equal(request.body.tools[0].function.name, 'workspace_read_file');
  assert.equal(result.kind, 'tool_calls');
  assert.deepEqual(result.calls[0], { id: 'call_1', name: 'workspace_read_file', arguments: { path: 'README.md' } });
  assert.equal(result.telemetry.costUsd, 0);
  assert.equal(result.telemetry.costSource, 'local');
});

test('local Ollama adapter returns final text and rejects malformed tool arguments', async () => {
  const finalModel = createOllamaChatModel({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      choices: [{ message: { role: 'assistant', content: 'Local answer' }, finish_reason: 'stop' }]
    }) })
  });
  assert.deepEqual(await finalModel.complete({ messages: [{ role: 'user', content: 'Hello' }] }).then(r => [r.kind, r.text]), ['final', 'Local answer']);

  const invalidModel = createOllamaChatModel({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      choices: [{ message: { tool_calls: [{ id: 'x', function: { name: 'some_tool', arguments: '{bad' } }] } }]
    }) })
  });
  await assert.rejects(invalidModel.complete({
    messages: [{ role: 'user', content: 'Use a tool' }],
    tools: [{ name: 'some_tool', description: 'A tool' }]
  }), /OLLAMA_CHAT_TOOL_ARGUMENTS_INVALID/);
});

test('local Ollama adapter fails closed on upstream errors and does not invoke a paid fallback', async () => {
  let calls = 0;
  const model = createOllamaChatModel({
    fetchImpl: async () => { calls += 1; return { ok: false, status: 404 }; }
  });
  await assert.rejects(model.complete({ messages: [{ role: 'user', content: 'Hello' }] }), /OLLAMA_MODEL_UNAVAILABLE/);
  assert.equal(calls, 1);
});

test('local Ollama adapter rejects malformed tool-call identities', async () => {
  const model = createOllamaChatModel({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      choices: [{ message: { tool_calls: [{ id: '', function: { name: 'workspace_read_file', arguments: '{}' } }] } }]
    }) })
  });
  await assert.rejects(model.complete({
    messages: [{ role: 'user', content: 'Read a file' }],
    tools: [{ name: 'workspace_read_file', description: 'Read a file' }]
  }), /OLLAMA_CHAT_TOOL_CALL_INVALID/);
});

test('local Ollama adapter enforces its request and timeout configuration', () => {
  assert.throws(() => createOllamaChatModel({ baseUrl: 'file:///tmp/model' }), /OLLAMA_BASE_URL_INVALID/);
  assert.throws(() => createOllamaChatModel({ model: '' }), /OLLAMA_MODEL_INVALID/);
  assert.throws(() => createOllamaChatModel({ timeoutMs: 500 }), /OLLAMA_TIMEOUT_INVALID/);
});
