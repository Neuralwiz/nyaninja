import test from 'node:test';
import assert from 'node:assert/strict';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';

test('xAI stream reports reasoning activity without exposing reasoning content', async () => {
  const events = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => new Response([
      'data: ' + JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'private reasoning text' }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'more private reasoning' }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'response.completed', response: {
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }]
      } }) + '\n\n'
    ].join(''), { headers: { 'content-type': 'text/event-stream' } })
  });
  const result = await model.complete({
    messages: [{ role: 'user', content: 'Explain a simple fact.' }],
    onEvent: event => events.push(event)
  });
  assert.equal(result.kind, 'final');
  assert.equal(events.filter(event => event.type === 'model_progress' && event.phase === 'reasoning').length, 1);
  assert.equal(events.some(event => JSON.stringify(event).includes('private reasoning')), false);
});

const sse = payload => new Response('data: ' + JSON.stringify(payload) + '\n\n', {
  headers: { 'content-type': 'text/event-stream' }
});

test('production-paid model construction fails closed without a durable Mission budget', () => {
  assert.throws(
    () => createXaiResponsesModel({ apiKey: 'xai-test-secret', requireCostBudget: true }),
    error => error.message === 'XAI_COST_BUDGET_REQUIRED'
  );
  assert.doesNotThrow(() => createXaiResponsesModel({ apiKey: 'xai-test-secret' }),
    'standalone adapter tests and explicitly unmanaged local callers retain the opt-out');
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
    runId: 'mission-run-42',
    messages: [{ role: 'user', content: 'Search' }],
    tools: [{ name: 'search_web', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }],
    onEvent: event => events.push(event)
  });
  assert.equal(captured.url, 'https://api.x.ai/v1/responses');
  assert.equal(captured.body.model, 'grok-4.7');
  assert.equal(captured.body.prompt_cache_key, 'nyaninja:mission-run-42');
  assert.equal(captured.init.headers['x-grok-conv-id'], 'nyaninja:mission-run-42');
  assert.equal(captured.body.stream, true);
  assert.equal(captured.body.tools[0].name, 'search_web');
  assert.deepEqual({ kind: result.kind, calls: result.calls }, { kind: 'tool_calls', calls: [{ id: 'call-7', name: 'search_web', arguments: { query: 'latest' } }] });
  assert.equal(result.telemetry.frames, 1);
  assert.equal(result.telemetry.firstTextDeltaMs, null, 'tool-only responses have no first text delta');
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
  assert.ok(Number.isFinite(telemetry.firstTextDeltaMs) && telemetry.firstTextDeltaMs >= 0, 'time to first text is measured from the provider request');
  assert.equal(captured.input[0].content[1].type, 'input_image');
  assert.deepEqual(captured.input[1], { type: 'function_call', call_id: 'call-7', name: 'search_web', arguments: '{"query":"latest"}' });
  assert.deepEqual(captured.input[2], { type: 'function_call_output', call_id: 'call-7', output: '{"found":true}' });
  assert.deepEqual(deltas.filter(event => event.type !== 'stream_activity'), [{ type: 'model_progress', phase: 'provider_dispatched' }, { type: 'model_progress', phase: 'provider_headers' }, { type: 'text_delta', text: 'A grounded answer.' }]);
});


test('xAI Responses adapter marks incomplete streams as ambiguous and not automatically retryable', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => sse({ type: 'response.incomplete', response: { status: 'incomplete' } })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Continue' }] }),
    error => error.code === 'XAI_RESPONSE_INCOMPLETE' && error.retryable === false
  );
});

test('xAI Responses adapter marks mid-stream transport failures as ambiguous and not automatically retryable', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('socket reset')); }
    }), { headers: { 'content-type': 'text/event-stream' } })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Continue' }] }),
    error => error.code === 'XAI_NETWORK_ERROR' && error.retryable === false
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
    if (first) { first = false; return new Response('{"error":{"code":"unsupported_parameter","param":"reasoning.effort","message":"reasoning.effort is not supported"}}', { status: 400 }); }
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


test('missing model usage stays unknown at the reserved amount and is never settled as zero', async () => {
  const settlements = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: true }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    costReservationMicroUsd: 10_000,
    maxOutputTokens: 64,
    fetchImpl: async () => sse({ type: 'response.completed', response: {
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'no usage' }] }]
    } })
  });
  await model.complete({ messages: [{ role: 'user', content: 'Run' }] });
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].outcome, 'unknown');
  assert.equal(settlements[0].costSource, 'conservative_estimate');
  assert.ok(settlements[0].actualMicroUsd >= 10_000);
  assert.notEqual(settlements[0].actualMicroUsd, 0);
});

test('xAI model reserves mission spend before every provider request and settles actual usage', async () => {
  const reservations = [], settlements = [];
  let requests = 0;
  const costBudget = {
    async reserve(input) {
      reservations.push(input);
      return { reserved: true };
    },
    async settle(input) {
      settlements.push(input);
      return { settled: true };
    }
  };
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget,
    costReservationMicroUsd: 10_000,
    maxOutputTokens: 64,
    fetchImpl: async () => {
      requests++;
      return sse({ type: 'response.completed', response: {
        usage: { cost_in_usd_ticks: 250_000_000 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'budgeted' }] }]
      } });
    }
  });
  const result = await model.complete({ messages: [{ role: 'user', content: 'Run' }] });
  assert.equal(result.text, 'budgeted');
  assert.equal(requests, 1);
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].amountMicroUsd, 10_000);
  assert.match(reservations[0].reservationId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(settlements.map(item => ({
    actualMicroUsd: item.actualMicroUsd, costSource: item.costSource, outcome: item.outcome
  })), [{ actualMicroUsd: 25_000, costSource: 'provider', outcome: 'completed' }]);
});


test('large base64 screenshots use an image-token allowance instead of raw payload bytes', async () => {
  let reservation;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    model: 'grok-4.3',
    maxOutputTokens: 64,
    costReservationMicroUsd: 1_000,
    costBudget: {
      async reserve(input) { reservation = input; return { reserved: true }; },
      async settle() { return { settled: true }; }
    },
    fetchImpl: async () => sse({ type: 'response.completed', response: {
      usage: { cost_in_usd_ticks: 100_000 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'seen' }] }]
    } })
  });
  await model.complete({
    messages: [{ role: 'user', content: [
      { type: 'input_text', text: 'Inspect this screenshot.' },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,' + 'A'.repeat(1_000_000), detail: 'high' }
    ] }]
  });
  assert.ok(reservation.amountMicroUsd < 100_000,
    'a large base64 representation must not be mistaken for hundreds of thousands of text tokens');
});

test('xAI model reserves more for large contexts before contacting the provider', async () => {
  const reservations = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    model: 'grok-4.3',
    maxOutputTokens: 8192,
    costBudget: {
      async reserve(input) { reservations.push(input); return { reserved: true }; },
      async settle() { return { settled: true }; }
    },
    fetchImpl: async () => sse({ type: 'response.completed', response: {
      usage: { cost_in_usd_ticks: 100_000 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'bounded' }] }]
    } })
  });
  await model.complete({ messages: [{ role: 'user', content: 'x'.repeat(100_000) }] });
  assert.equal(reservations.length, 1);
  assert.ok(reservations[0].amountMicroUsd > 150_000,
    'large prompt contexts reserve more than the small-request floor');
});

test('oversized context is refused before xAI when its worst-case reservation exceeds the Mission budget', async () => {
  let requests = 0, reservedAmount = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    model: 'grok-4.3',
    maxOutputTokens: 8192,
    costBudget: {
      async reserve(input) {
        reservedAmount = input.amountMicroUsd;
        return { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED' };
      },
      async settle() { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { requests++; return sse({ type: 'response.completed', response: { output: [] } }); }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'x'.repeat(400_000) }] }),
    error => error.code === 'COST_CEILING_EXCEEDED'
  );
  assert.ok(reservedAmount > 1_000_000, 'the conservative reservation exceeds the one-dollar Mission ceiling');
  assert.equal(requests, 0, 'the provider is never contacted when the reservation cannot fit');
});

test('a denied reservation with remaining budget asks the loop to retry a smaller context', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    model: 'grok-4.7',
    maxOutputTokens: 8192,
    costBudget: {
      async reserve() {
        return { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd: 590_000 } };
      },
      async settle() { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { throw new Error('provider must not be contacted'); }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'x'.repeat(220_000) }] }),
    error => error.code === 'COST_CEILING_EXCEEDED' && error.safeContextRetry === true && error.inputBytes >= 200_000
  );
});

test('duplicate Mission reservations never dispatch a second paid model call', async () => {
  let requests = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: true, duplicate: true, reason: 'MISSION_COST_RESERVATION_DUPLICATE' }; },
      async settle() { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { requests++; return sse({ type: 'response.completed', response: { output: [] } }); }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Do not replay' }] }),
    error => error.code === 'COST_CEILING_EXCEEDED'
  );
  assert.equal(requests, 0);
});

test('network failure after model dispatch settles the reservation as unknown and is not retried', async () => {
  const settlements = [];
  let requests = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: true }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async () => { requests++; throw new TypeError('socket reset'); }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Continue' }] }),
    error => error.code === 'XAI_NETWORK_ERROR' && error.retryable === false
  );
  assert.equal(requests, 1);
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].outcome, 'unknown');
  assert.equal(settlements[0].costSource, 'conservative_estimate');
  assert.ok(settlements[0].actualMicroUsd > 0);
});

test('xAI model fails closed before contacting provider when mission ceiling is exhausted', async () => {
  let requests = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED' }; },
      async settle() { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { requests++; return sse({ type: 'response.completed', response: { output: [] } }); }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'No spend' }] }),
    error => error.code === 'COST_CEILING_EXCEEDED'
  );
  assert.equal(requests, 0);
});


test('xAI explicit HTTP 429 releases its reservation and remains safe to retry', async () => {
  const settlements = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: true }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async () => new Response('{"error":{"message":"rate limit exceeded"}}', {
      status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' }
    })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Retry later' }] }),
    error => error.code === 'XAI_RATE_LIMITED' && error.retryable === true
  );
  assert.deepEqual(settlements.map(item => ({
    actualMicroUsd: item.actualMicroUsd, costSource: item.costSource, outcome: item.outcome
  })), [{ actualMicroUsd: 0, costSource: 'estimate', outcome: 'failed' }]);
});

test('generic HTTP 400 is not retried as a reasoning-parameter fallback', async () => {
  let requests = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    reasoningEffort: 'low',
    fetchImpl: async () => {
      requests++;
      return new Response('{"error":{"code":"invalid_request","param":"input","message":"invalid input"}}', {
        status: 400, headers: { 'content-type': 'application/json' }
      });
    }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Bad request' }] }),
    error => error.code === 'XAI_REQUEST_REJECTED' && error.retryable === false
  );
  assert.equal(requests, 1);
});

test('xAI reasoning fallback is limited to a positively identified unsupported reasoning parameter', async () => {
  const reservations = [], settlements = [];
  let requests = 0;
  const stream = 'data: ' + JSON.stringify({ type: 'response.completed', response: {
    usage: { input_tokens: 10, output_tokens: 10 },
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
  } }) + '\n\n';
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    reasoningEffort: 'low',
    costBudget: {
      async reserve(input) { reservations.push(input); return { reserved: true }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async () => {
      requests++;
      return requests === 1
        ? new Response('{"error":{"code":"unsupported_parameter","param":"reasoning.effort","message":"reasoning.effort is not supported"}}', { status: 400 })
        : new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
  });
  const result = await model.complete({ messages: [{ role: 'user', content: 'Fallback' }] });
  assert.equal(result.text, 'ok');
  assert.equal(reservations.length, 2);
  assert.equal(settlements.length, 2);
  assert.deepEqual(settlements.map(item => item.costSource), ['estimate', 'estimate']);
  assert.deepEqual(settlements.map(item => item.actualMicroUsd), [0, 80]);
});

test('budget pressure adapts output before any paid request without losing context or tools', async () => {
  const reservations = [], settlements = [], requests = [];
  const messages = [{ role: 'user', content: 'Inspect the repository' }];
  const tools = [{ name: 'inspect', description: 'Inspect source', inputSchema: { type: 'object', properties: {} } }];
  const remainingMicroUsd = 20000;
  const model = createXaiResponsesModel({
    apiKey: 'fixture', maxOutputTokens: 8192,
    costBudget: {
      async reserve(input) {
        reservations.push(input);
        return input.amountMicroUsd > remainingMicroUsd
          ? { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd } }
          : { reserved: true };
      },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return sse({ type: 'response.completed', response: {
        usage: { cost_in_usd_ticks: 100000 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
      } });
    }
  });
  assert.equal((await model.complete({ messages, tools })).text, 'ok');
  assert.equal(reservations.length, 2);
  assert.equal(requests.length, 1);
  assert.ok(reservations[1].amountMicroUsd <= remainingMicroUsd);
  assert.ok(requests[0].max_output_tokens >= 64 && requests[0].max_output_tokens < 8192);
  assert.equal(requests[0].tools[0].name, 'inspect');
  assert.match(JSON.stringify(requests[0].input), /Inspect the repository/);
  assert.equal(settlements[0].reservationId, reservations[1].reservationId);
});

test('delegated grant budget pressure adapts output before any paid request', async () => {
  const reservations = [], requests = [];
  const remainingMicroUsd = 20000;
  const model = createXaiResponsesModel({
    apiKey: 'fixture', maxOutputTokens: 8192,
    costBudget: {
      async reserve(input) {
        reservations.push(input);
        return input.amountMicroUsd > remainingMicroUsd
          ? { reserved: false, reason: 'DELEGATED_AGENT_BUDGET_EXCEEDED', budget: { remainingMicroUsd } }
          : { reserved: true };
      },
      async settle() { return { settled: true }; }
    },
    fetchImpl: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return sse({ type: 'response.completed', response: {
        usage: { cost_in_usd_ticks: 100000 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
      } });
    }
  });
  assert.equal((await model.complete({ messages: [{ role: 'user', content: 'Inspect the repository' }] })).text, 'ok');
  assert.equal(reservations.length, 2);
  assert.equal(requests.length, 1);
  assert.ok(reservations[1].amountMicroUsd <= remainingMicroUsd);
  assert.ok(requests[0].max_output_tokens >= 64 && requests[0].max_output_tokens < 8192);
});

test('continuation budget pressure adapts output before any paid request without losing context or tools', async () => {
  const reservations = [], settlements = [], requests = [];
  const messages = [{ role: 'user', content: 'Inspect the repository' }];
  const tools = [{ name: 'inspect', description: 'Inspect source', inputSchema: { type: 'object', properties: {} } }];
  const remainingMicroUsd = 20000;
  const model = createXaiResponsesModel({
    apiKey: 'fixture', maxOutputTokens: 8192,
    costBudget: {
      async reserve(input) {
        reservations.push(input);
        return input.amountMicroUsd > remainingMicroUsd
          ? { reserved: false, reason: 'MISSION_CONTINUATION_MODEL_COST_LIMIT', budget: { remainingMicroUsd } }
          : { reserved: true };
      },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return sse({ type: 'response.completed', response: {
        usage: { cost_in_usd_ticks: 100000 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
      } });
    }
  });
  assert.equal((await model.complete({ messages, tools })).text, 'ok');
  assert.equal(reservations.length, 2);
  assert.equal(requests.length, 1);
  assert.ok(reservations[1].amountMicroUsd <= remainingMicroUsd);
  assert.ok(requests[0].max_output_tokens >= 64 && requests[0].max_output_tokens < 8192);
  assert.equal(requests[0].tools[0].name, 'inspect');
  assert.match(JSON.stringify(requests[0].input), /Inspect the repository/);
  assert.equal(settlements[0].reservationId, reservations[1].reservationId);
});

test('owner continuation opens headroom only after a smaller output still cannot fit', async () => {
  const reservations = [], requests = [];
  let remainingMicroUsd = 20_000;
  let grants = 0;
  const model = createXaiResponsesModel({
    apiKey: 'fixture', maxOutputTokens: 8192,
    costBudget: {
      async reserve(input) {
        reservations.push(input);
        return input.amountMicroUsd > remainingMicroUsd
          ? { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd } }
          : { reserved: true };
      },
      async settle() { return { settled: true }; },
      async extendForOwnerRun() {
        grants++;
        if (grants > 1) return { raised: false, reason: 'MISSION_COST_OWNER_GRANT_USED', budget: { remainingMicroUsd } };
        remainingMicroUsd = 80_000;
        return { raised: true, budget: { remainingMicroUsd } };
      }
    },
    fetchImpl: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return sse({ type: 'response.completed', response: {
        usage: { cost_in_usd_ticks: 100000 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
      } });
    }
  });
  const messages = [{ role: 'user', content: 'x'.repeat(12_000) }];
  assert.equal((await model.complete({ messages })).text, 'ok');
  assert.equal(grants, 1);
  assert.equal(requests.length, 1);
  assert.ok(reservations.at(-1).amountMicroUsd <= 80_000);
  remainingMicroUsd = 4_000;
  await assert.rejects(() => model.complete({ messages: [{ role: 'user', content: 'y'.repeat(20_000) }] }), error => error.code === 'COST_CEILING_EXCEEDED');
  assert.equal(grants, 2);
  assert.equal(requests.length, 1);
});

test('opt-in economy fallback preserves input and reserves before the only provider call', async () => {
  const requests = [], reservations = [], settlements = [];
  const remainingMicroUsd = 35000;
  const messages = [{ role: 'user', content: 'x'.repeat(15000) }];
  const model = createXaiResponsesModel({
    apiKey: 'fixture', model: 'grok-4.7', maxOutputTokens: 8192, allowEconomyFallback: true,
    costBudget: {
      async reserve(input) {
        reservations.push(input);
        return input.amountMicroUsd > remainingMicroUsd
          ? { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd } }
          : { reserved: true };
      },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return sse({ type: 'response.completed', response: {
        usage: { input_tokens: 1000, output_tokens: 100 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
      } });
    }
  });
  const result = await model.complete({ messages });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'grok-4.3');
  assert.deepEqual(requests[0].input, messages);
  assert.equal(result.telemetry.effectiveModel, 'grok-4.3');
  assert.equal(settlements[0].actualMicroUsd, 1500);
  assert.ok(reservations.at(-1).amountMicroUsd <= remainingMicroUsd);
});

 test('empty completed xAI output is a paid failure, not a final answer', async () => {
  const model = createXaiResponsesModel({apiKey:'xai-test-secret',fetchImpl:async()=>sse({type:'response.completed',response:{output:[],usage:{input_tokens:1000,output_tokens:200}}})});
  await assert.rejects(model.complete({messages:[{role:'user',content:'Continue'}]}), error=>error.code==='XAI_RESPONSE_EMPTY' && error.retryable===false && error.usage.input_tokens===1000 && !!error.telemetry);
 });

 test('budget fit is read-only and uses the same conservative reservation floor', async () => {
  let reservations=0;
  const model=createXaiResponsesModel({apiKey:'test',costReservationMicroUsd:10000,costBudget:{remaining:async()=>5000,reserve:async()=>{reservations++;throw new Error('unexpected reservation');},settle:async()=>{throw new Error('unexpected settlement');}},fetchImpl:async()=>{throw new Error('unexpected fetch');}});
  const fit=await model.budgetFit({messages:[{role:'user',content:'hello'}]});
  assert.equal(fit.remainingMicroUsd,5000);
  assert.ok(fit.minimumMicroUsd>=10000);
  assert.ok(fit.fullMicroUsd>=fit.minimumMicroUsd);
  assert.equal(reservations,0);
});

 test('explicit client rejection after effort fallback settles both reservations', async () => {
  const reservations=[], settlements=[];
  let requests=0;
  const model=createXaiResponsesModel({apiKey:'test',reasoningEffort:'low',costBudget:{reserve:async input=>{reservations.push(input);return {reserved:true};},settle:async input=>{settlements.push(input);return {settled:true};}},fetchImpl:async()=>++requests===1?new Response(JSON.stringify({error:{param:'reasoning.effort',message:'unsupported'}}),{status:400}):new Response(JSON.stringify({error:{message:'invalid request'}}),{status:400})});
  await assert.rejects(()=>model.complete({messages:[{role:'user',content:'hello'}]}));
  assert.equal(requests,2);
  assert.equal(settlements.length,2);
  assert.deepEqual(settlements.map(x=>x.reservationId),reservations.map(x=>x.reservationId));
  assert.ok(settlements.every(x=>x.actualMicroUsd===0&&x.outcome==='failed'));
});
