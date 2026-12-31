import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentModelStream } from '../src/runner/agent-model-stream.mjs';
import { completeAgentModelTurn } from '../src/runner/agent-model-gateway-dispatch.mjs';

const input = {
  model: 'grok-4.1',
  messages: [{ role: 'user', content: 'Say hello' }],
  tools: []
};

test('AgentModelGateway stream and complete paths refuse paid dispatch without a Mission budget reservation', async () => {
  let fetches = 0;
  const fetchImpl = async () => { fetches++; return new Response('{}'); };
  await assert.rejects(
    createAgentModelStream(input, { apiKey: 'test-key', fetchImpl }),
    /MODEL_COST_BUDGET_REQUIRED/
  );
  await assert.rejects(
    completeAgentModelTurn(input, { apiKey: 'test-key', fetchImpl }),
    /MODEL_COST_BUDGET_REQUIRED/
  );
  assert.equal(fetches, 0);
});

test('AgentModelGateway reserves the existing Mission budget before a mocked provider call', async () => {
  const reservations = [];
  let fetches = 0;
  const costBudget = {
    async reserve(input) { reservations.push(input); return { reserved: true, duplicate: false }; },
    async settle() { return { settled: true }; }
  };
  const result = await completeAgentModelTurn(input, {
    apiKey: 'test-key',
    costBudget,
    fetchImpl: async () => {
      fetches++;
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(fetches, 1);
  assert.equal(reservations.length, 1);
  assert.equal(result.message.content, 'hi');
});
