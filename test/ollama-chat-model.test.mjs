import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaChatModel } from '../src/runner/ollama-chat-model.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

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

test('long local missions preserve the scoped registry, owner goal and complete parallel call groups', async () => {
  const registry = new ToolRegistry();
  for (let index = 0; index < 72; index++) registry.register({
    name: 'inspect_' + index, risk: 'read', description: 'Inspect source ' + index,
    capabilities: [index === 0 ? 'excluded.read' : 'workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    execute() { assert.fail('transport must not dispatch tools'); }
  });
  const tools = registry.listForModel({ capabilities: ['workspace.read'] });
  const messages = [{ role: 'system', content: 'Keep the goal.' }, { role: 'user', content: 'Review my project.' }];
  for (let step = 0; step < 30; step++) {
    const toolCalls = [1, 2].map(n => ({
      id: 'read_' + step + '_' + n, name: 'inspect_' + (step * 2 + n), arguments: { path: step + '.js' }
    }));
    messages.push({ role: 'assistant', toolCalls });
    for (const call of toolCalls) messages.push({ role: 'tool', toolCallId: call.id, content: 'Observation ' + call.id });
  }
  let outbound;
  const model = createOllamaChatModel({ fetchImpl: async (url, { body }) => {
    outbound = JSON.parse(body);
    return { ok: false, status: 404 };
  } });
  await assert.rejects(model.complete({ messages, tools }), /OLLAMA_MODEL_UNAVAILABLE/);
  assert.equal(outbound.tools.length, 71);
  assert.deepEqual(outbound.tools.map(tool => tool.function.name), tools.map(tool => tool.name));
  assert.deepEqual(outbound.tools.at(-1).function.parameters, tools.at(-1).inputSchema);
  assert.deepEqual(outbound.messages.slice(0, 2), messages.slice(0, 2));
  assert.equal(outbound.messages.length, messages.length);
  for (let i = 2; i < messages.length; i += 3) {
    const expected = messages[i].toolCalls;
    const actual = outbound.messages[i].tool_calls;
    assert.deepEqual(actual.map(call => call.id), expected.map(call => call.id));
    assert.deepEqual(actual.map(call => JSON.parse(call.function.arguments)), expected.map(call => call.arguments));
    assert.deepEqual(outbound.messages.slice(i + 1, i + 3).map(row => row.tool_call_id), expected.map(call => call.id));
  }
});

test('text-only local messages preserve observations without treating base64 as model context', async () => {
  const image = { type: 'input_image', image_url: 'data:image/png;base64,' + 'A'.repeat(1_200_000) };
  const messages = [
    { role: 'user', content: [{ type: 'input_text', text: 'Describe attachment.' }, image] },
    { role: 'assistant', toolCalls: [{ id: 'browser', name: 'browser_snapshot', arguments: {} }] },
    { role: 'tool', toolCallId: 'browser', content: [{ type: 'input_text', text: 'Observed DOM' }, image] }
  ];
  let outbound;
  const model = createOllamaChatModel({ fetchImpl: async (url, { body }) => {
    outbound = JSON.parse(body);
    return { ok: false, status: 404 };
  } });
  await assert.rejects(model.complete({ messages }), /OLLAMA_MODEL_UNAVAILABLE/);
  assert.match(outbound.messages[0].content, /^Describe attachment\.\n.*Visual inspection unavailable/);
  assert.match(outbound.messages[2].content, /^Observed DOM\n.*Visual inspection unavailable/);
  assert.equal(outbound.messages[2].role, 'tool');
  assert.doesNotMatch(JSON.stringify(outbound), /data:image/);
  assert.equal(messages[2].content[1], image);
});

test('local transport rejects excess serialized UTF-8 bytes before network access', async () => {
  const model = createOllamaChatModel({ fetchImpl: async () => assert.fail('oversize request sent') });
  await assert.rejects(model.complete({ messages: [{ role: 'user', content: '漢'.repeat(360_000) }] }),
    /OLLAMA_CHAT_REQUEST_TOO_LARGE/);
  await assert.rejects(model.complete({
    messages: [{ role: 'user', content: 'Read' }],
    tools: [{ name: 'read', description: 'Read a file', inputSchema: { enum: ['a'.repeat(1024 * 1024)] } }]
  }), /OLLAMA_CHAT_REQUEST_TOO_LARGE/);
});
