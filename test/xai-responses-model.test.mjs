import test from 'node:test';
import assert from 'node:assert/strict';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';

const sse = payload => new Response('data: ' + JSON.stringify(payload) + '\n\n', {
  headers: { 'content-type': 'text/event-stream' }
});

test('xAI Responses adapter streams text and converts function calls to runAgent protocol', async () => {
  let captured, events = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async (url, init) => {
      captured = { url, init, body: JSON.parse(init.body) };
      return sse({ type: 'response.completed', response: {
        output: [{ type: 'function_call', call_id: 'call-7', name: 'search_web', arguments: '{"query":"latest"}' }]
      } });
    }
  });
  const result = await model.complete({
    messages: [{ role: 'user', content: 'Search' }],
    tools: [{ name: 'search_web', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }],
    onEvent: event => events.push(event)
  });
  assert.equal(captured.url, 'https://api.x.ai/v1/responses');
  assert.equal(captured.body.model, 'grok-4.7');
  assert.equal(captured.body.stream, true);
  assert.equal(captured.body.tools[0].name, 'search_web');
  assert.deepEqual({ kind: result.kind, calls: result.calls }, { kind: 'tool_calls', calls: [{ id: 'call-7', name: 'search_web', arguments: { query: 'latest' } }] });
  assert.equal(result.telemetry.frames, 1);
});

test('xAI Responses adapter returns streamed final text and serializes tool outputs with call IDs', async () => {
  let captured, deltas = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async (url, init) => {
      captured = JSON.parse(init.body);
      return new Response([
        'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'A grounded answer.' }) + '\n\n',
        'data: ' + JSON.stringify({ type: 'response.completed', response: {
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'A grounded answer.' }] }]
        } }) + '\n\n'
      ].join(''), { headers: { 'content-type': 'text/event-stream' } });
    }
  });
  const result = await model.complete({
    messages: [
      { role: 'user', content: [{ type: 'input_text', text: 'Look at this' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-7', name: 'search_web', arguments: { query: 'latest' } }] },
      { role: 'tool', name: 'search_web', toolCallId: 'call-7', content: '{"found":true}' }
    ],
    onEvent: event => deltas.push(event)
  });
  const { telemetry, ...rest } = result;
  assert.deepEqual(rest, { kind: 'final', text: 'A grounded answer.', usage: null });
  assert.equal(telemetry.frames, 2);
  assert.equal(captured.input[0].content[1].type, 'input_image');
  assert.deepEqual(captured.input[1], { type: 'function_call', call_id: 'call-7', name: 'search_web', arguments: '{"query":"latest"}' });
  assert.deepEqual(captured.input[2], { type: 'function_call_output', call_id: 'call-7', output: '{"found":true}' });
  assert.deepEqual(deltas.filter(event => event.type !== 'stream_activity'), [{ type: 'text_delta', text: 'A grounded answer.' }]);
});


test('xAI Responses adapter classifies provider-incomplete streams as retryable', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => sse({ type: 'response.incomplete', response: { status: 'incomplete' } })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Continue' }] }),
    error => error.code === 'XAI_RESPONSE_INCOMPLETE' && error.retryable === true
  );
});

test('xAI Responses adapter normalizes mid-stream transport failures for bounded retry', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('socket reset')); }
    }), { headers: { 'content-type': 'text/event-stream' } })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Continue' }] }),
    error => error.code === 'XAI_NETWORK_ERROR' && error.retryable === true
  );
});

test('xAI Responses adapter preserves screenshot images in function call outputs', async () => {
 let captured;
 const model=createXaiResponsesModel({
  apiKey:'xai-test-secret',
  fetchImpl:async(_url,init)=>{
   captured=JSON.parse(init.body);
   return sse({type:'response.completed',response:{output:[{type:'message',content:[{type:'output_text',text:'I see a dashboard.'}]}]}});
  }
 });
 await model.complete({
  messages:[
   {role:'assistant',content:'',toolCalls:[{id:'browser-1',name:'browser_execute',arguments:{code:'async()=>{}'}}]},
   {role:'tool',name:'browser_execute',toolCallId:'browser-1',content:[
    {type:'input_text',text:'Inspect screenshot'},
    {type:'input_image',image_url:'data:image/png;base64,AAAA',detail:'high'}
   ]}
  ]
 });
 assert.deepEqual(captured.input[1],{
  type:'function_call_output',call_id:'browser-1',
  output:[
   {type:'input_text',text:'Inspect screenshot'},
   {type:'input_image',image_url:'data:image/png;base64,AAAA',detail:'high'}
  ]
 });
});

test('xAI adapter sends a configured reasoning effort and drops it once if the provider rejects it', async () => {
  const bodies = [];
  const stream = 'data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}\n\n';
  let first = true;
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (first) { first = false; return new Response('{"error":{"code":"invalid_request"}}', { status: 400 }); }
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const model = createXaiResponsesModel({ apiKey: 'k', fetchImpl, reasoningEffort: 'low' });
  const result = await model.complete({ messages: [{ role: 'user', content: 'hej' }] });
  assert.equal(result.text, 'ok');
  assert.deepEqual(bodies[0].reasoning, { effort: 'low' });
  assert.equal(bodies[1].reasoning, undefined);
  assert.equal(result.telemetry.reasoningEffort, 'default');
});

test('spent xAI credits are named as such, are not retried and do not leak the team id', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => new Response(JSON.stringify({ code: 'Some resource has been exhausted',
      error: 'Your team 73925d2e-c5c5-4570-9d47-3b7ea2fb7894 has either used all available credits or reached its monthly spending limit.' }),
      { status: 403, headers: { 'content-type': 'application/json' } })
  });
  await assert.rejects(model.complete({ messages: [{ role: 'user', content: 'hej' }], tools: [] }), error => {
    assert.equal(error.code, 'XAI_CREDITS_EXHAUSTED');
    assert.equal(error.retryable, false);
    assert.doesNotMatch(error.providerMessage, /73925d2e/);
    return true;
  });
});

test('every model call reports what it cost: the provider figure when present, otherwise an estimate from tokens', async () => {
  const reply = usage => sse({ type: 'response.completed', response: { usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] } });
  const run = async usage => {
    const model = createXaiResponsesModel({ apiKey: 'xai-test-secret', fetchImpl: async () => reply(usage) });
    return (await model.complete({ messages: [{ role: 'user', content: 'Hej' }] })).telemetry;
  };
  const billed = await run({ input_tokens: 1000, output_tokens: 200, cost_in_usd_ticks: 250_000_000 });
  assert.deepEqual({ costUsd: billed.costUsd, costSource: billed.costSource, inputTokens: billed.inputTokens }, { costUsd: 0.025, costSource: 'provider', inputTokens: 1000 });
  const estimated = await run({ input_tokens: 100_000, output_tokens: 10_000, input_tokens_details: { cached_tokens: 40_000 } });
  assert.deepEqual({ costUsd: estimated.costUsd, costSource: estimated.costSource, cachedInputTokens: estimated.cachedInputTokens }, { costUsd: 0.2, costSource: 'estimate', cachedInputTokens: 40_000 });
  const unknown = await run(undefined);
  assert.deepEqual({ costUsd: unknown.costUsd, costSource: unknown.costSource }, { costUsd: null, costSource: null });
});


test('xAI model reserves spend before the request and reconciles the provider receipt', async () => {
  const calls = [];
  const costReservation = {
    async reserveOrAbort() { calls.push('reserve'); return { reservationId: 'reserve-1' }; },
    async reconcile(amount, id) { calls.push(['reconcile', amount, id]); }
  };
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costReservation,
    fetchImpl: async () => sse({ type: 'response.completed', response: {
      usage: { input_tokens: 1000, output_tokens: 200, cost_in_usd_ticks: 250_000_000 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
    } })
  });
  await model.complete({ messages: [{ role: 'user', content: 'hello' }] });
  assert.deepEqual(calls, ['reserve', ['reconcile', 25_000, 'reserve-1']]);
});

test('xAI model refuses to call the provider when the hard spend ceiling rejects a reservation', async () => {
  let providerCalls = 0;
  const costReservation = {
    async reserveOrAbort() { const error = new Error('COST_CEILING_EXCEEDED'); error.code = 'COST_CEILING_EXCEEDED'; throw error; },
    async reconcile() { throw new Error('must not reconcile'); }
  };
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costReservation,
    fetchImpl: async () => { providerCalls++; return sse({ type: 'response.completed', response: { output: [] } }); }
  });
  await assert.rejects(model.complete({ messages: [{ role: 'user', content: 'hello' }] }), error => error.code === 'COST_CEILING_EXCEEDED');
  assert.equal(providerCalls, 0);
});
