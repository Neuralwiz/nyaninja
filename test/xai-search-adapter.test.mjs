import test from 'node:test';
import assert from 'node:assert/strict';
import { runXaiSearchRequest } from '../src/runner/xai-search-adapter.mjs';

const response = body => new Response(JSON.stringify(body), {
  status: 200, headers: { 'content-type': 'application/json' }
});

function budgetRecorder({ reserved = true } = {}) {
  const reservations = [], settlements = [];
  return {
    reservations,
    settlements,
    adapter: {
      async reserve(input) { reservations.push(input); return { reserved }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    }
  };
}

test('xAI search requires the durable Mission budget before network access', async () => {
  let requests = 0;
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'latest news',
    fetchImpl: async () => { requests++; return response({}); }
  }), error => error.code === 'XAI_COST_BUDGET_REQUIRED');
  assert.equal(requests, 0);
});

test('web search reserves Mission spend, applies prompt caching and reconciles provider cost', async () => {
  const recorded = budgetRecorder();
  let captured;
  const result = await runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'NyaNinja current status',
    runId: 'mission-42', costBudget: recorded.adapter,
    fetchImpl: async (url, init) => {
      captured = { url, headers: init.headers, body: JSON.parse(init.body) };
      return response({
        usage: { cost_in_usd_ticks: 250_000_000, server_side_tool_usage_details: { web_search_calls: 2 } },
        output: [{ type: 'web_search_call', action: { sources: [] } }]
      });
    }
  });
  assert.equal(captured.url, 'https://api.x.ai/v1/responses');
  assert.equal(captured.body.model, 'grok-4.3');
  assert.equal(captured.body.tools[0].type, 'web_search');
  assert.equal(captured.body.max_turns, 3);
  assert.equal(captured.body.prompt_cache_key, 'nyaninja:mission-42:search:web_search');
  assert.equal(captured.headers['x-client-request-id'], recorded.reservations[0].reservationId);
  assert.ok(recorded.reservations[0].amountMicroUsd >= 25_000);
  assert.equal(result.nyaninjaCost.costUsd, 0.025);
  assert.equal(result.nyaninjaCost.costSource, 'provider');
  assert.deepEqual(recorded.settlements.map(item => ({
    actualMicroUsd: item.actualMicroUsd, costSource: item.costSource, outcome: item.outcome
  })), [{ actualMicroUsd: 25_000, costSource: 'provider', outcome: 'completed' }]);
});

test('X search reconciles per-post and per-profile charges when provider total is absent', async () => {
  const recorded = budgetRecorder();
  let captured;
  const result = await runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'NyaNinja community feedback',
    tool: 'x_search', runId: 'mission-43', costBudget: recorded.adapter,
    fetchImpl: async (_url, init) => {
      captured = JSON.parse(init.body);
      return response({
        usage: {
          input_tokens: 1000, output_tokens: 200,
          server_side_tool_usage_details: { x_search_calls: 2, x_posts_fetched: 19, x_users_fetched: 2 }
        },
        output: [{ type: 'custom_tool_call', name: 'x_keyword_search' }]
      });
    }
  });
  assert.equal(captured.model, 'grok-4.7');
  assert.equal(captured.max_turns, 2);
  assert.equal(captured.include, undefined);
  assert.equal(captured.prompt_cache_key, 'nyaninja:mission-43:search:x_search');
  assert.ok(recorded.reservations[0].amountMicroUsd >= 150_000);
  assert.equal(result.nyaninjaCost.costUsd, 0.1182);
  assert.equal(result.nyaninjaCost.costSource, 'conservative_estimate');
  assert.equal(recorded.settlements[0].actualMicroUsd, 118_200);
});

test('explicit HTTP 429 releases a rejected search reservation and may be retried', async () => {
  const recorded = budgetRecorder();
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'latest news', costBudget: recorded.adapter,
    fetchImpl: async () => new Response('{"error":{"message":"rate limit exceeded"}}', {
      status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' }
    })
  }), error => error.code === 'XAI_RATE_LIMITED' && error.retryable === true);
  assert.deepEqual(recorded.settlements.map(item => ({
    actualMicroUsd: item.actualMicroUsd, costSource: item.costSource, outcome: item.outcome
  })), [{ actualMicroUsd: 0, costSource: 'estimate', outcome: 'failed' }]);
});

test('duplicate search reservations never dispatch a second paid search', async () => {
  let requests = 0;
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'latest news',
    costBudget: {
      async reserve() { return { reserved: true, duplicate: true }; },
      async settle() { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { requests++; return response({}); }
  }), error => error.code === 'COST_CEILING_EXCEEDED');
  assert.equal(requests, 0);
});

test('ambiguous search transport failure settles unknown spend and is not automatically retryable', async () => {
  const recorded = budgetRecorder();
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'latest news', costBudget: recorded.adapter,
    fetchImpl: async () => { throw new TypeError('socket reset'); }
  }), error => error.code === 'XAI_NETWORK_ERROR' && error.retryable === false);
  assert.equal(recorded.reservations.length, 1);
  assert.equal(recorded.settlements.length, 1);
  assert.equal(recorded.settlements[0].outcome, 'unknown');
  assert.equal(recorded.settlements[0].costSource, 'conservative_estimate');
  assert.equal(recorded.settlements[0].actualMicroUsd, recorded.reservations[0].amountMicroUsd);
});

test('search refuses before xAI when Mission budget cannot reserve the request', async () => {
  const recorded = budgetRecorder({ reserved: false });
  let requests = 0;
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'xai-test-secret', query: 'latest news', costBudget: recorded.adapter,
    fetchImpl: async () => { requests++; return response({}); }
  }), error => error.code === 'COST_CEILING_EXCEEDED');
  assert.equal(requests, 0);
});

test('pre-cancelled search neither reserves nor dispatches paid work', async () => {
  const recorded = budgetRecorder();
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  let requests = 0;
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'test', query: 'robotics', signal: controller.signal, costBudget: recorded.adapter,
    fetchImpl: async () => { requests++; return response({}); }
  }), /cancelled/);
  assert.equal(requests, 0);
  assert.equal(recorded.reservations.length, 0);
});

test('cancellation during reservation releases undispatched spend', async () => {
  const recorded = budgetRecorder();
  const controller = new AbortController();
  const reserve = recorded.adapter.reserve;
  recorded.adapter.reserve = async input => {
    const result = await reserve(input);
    controller.abort(new Error('cancelled'));
    return result;
  };
  let requests = 0;
  await assert.rejects(runXaiSearchRequest({
    apiKey: 'test', query: 'robotics', signal: controller.signal, costBudget: recorded.adapter,
    fetchImpl: async () => { requests++; return response({}); }
  }), /cancelled/);
  assert.equal(requests, 0);
  assert.equal(recorded.reservations.length, 1);
  assert.equal(recorded.settlements.length, 1);
  assert.equal(recorded.settlements[0].actualMicroUsd, 0);
  assert.equal(recorded.settlements[0].reservationId, recorded.reservations[0].reservationId);
});
