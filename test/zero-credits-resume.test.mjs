import test from 'node:test';
import assert from 'node:assert/strict';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { resolveChatMissionRecovery } from '../src/core/chat-mission-recovery.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

function budget(remainingMicroUsd) {
  let remaining = remainingMicroUsd;
  const reservations = [];
  return {
    reservations,
    adapter: {
      async remaining() { return remaining; },
      async reserve({ reservationId, amountMicroUsd }) {
        if (remaining < amountMicroUsd) {
          return { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd: remaining } };
        }
        remaining -= amountMicroUsd;
        reservations.push({ reservationId, amountMicroUsd });
        return { reserved: true, reservationId, budget: { remainingMicroUsd: remaining } };
      },
      async settle({ reservationId, actualMicroUsd }) {
        const row = reservations.find(item => item.reservationId === reservationId);
        if (row) remaining += Math.max(0, row.amountMicroUsd - actualMicroUsd);
        return { settled: true };
      }
    },
    refill(next) { remaining = next; }
  };
}

test('zero remaining Mission budget pauses before any xAI request', async () => {
  const ledger = budget(0);
  let fetches = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: ledger.adapter,
    requireCostBudget: true,
    fetchImpl: async () => { fetches += 1; throw new Error('MODEL_MUST_NOT_RUN'); }
  });
  await assert.rejects(
    () => model.complete({ messages: [{ role: 'user', content: 'continue' }] }),
    error => error.code === 'COST_CEILING_EXCEEDED'
  );
  assert.equal(fetches, 0);
  assert.equal(ledger.reservations.length, 0);
});

test('known zero xAI credits pause as ZERO_CREDITS before reservation or provider I/O', async () => {
  const ledger = budget(2_000_000);
  let fetches = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: ledger.adapter,
    requireCostBudget: true,
    creditsAvailable: false,
    fetchImpl: async () => { fetches += 1; throw new Error('MODEL_MUST_NOT_RUN'); }
  });
  await assert.rejects(
    () => model.complete({ messages: [{ role: 'user', content: 'build a model' }] }),
    error => error.code === 'ZERO_CREDITS'
  );
  assert.equal(fetches, 0);
  assert.equal(ledger.reservations.length, 0);
});

test('HTTP 402 is classified as exhausted credits and is not retried', async () => {
  let fetches = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => {
      fetches += 1;
      return new Response(JSON.stringify({ error: 'payment required' }), { status: 402, headers: { 'content-type': 'application/json' } });
    }
  });
  await assert.rejects(
    () => model.complete({ messages: [{ role: 'user', content: 'hej' }] }),
    error => error.code === 'XAI_CREDITS_EXHAUSTED' && error.retryable === false
  );
  assert.equal(fetches, 1);
});

test('ZERO_CREDITS blocks the agent loop without a completed status', async () => {
  let calls = 0;
  const result = await runAgent({
    runId: 'run-zero-credits',
    goal: 'Continue the saved asset mission',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 3 }),
    model: {
      complete: async () => {
        calls += 1;
        const error = new Error('ZERO_CREDITS');
        error.code = 'ZERO_CREDITS';
        throw error;
      }
    }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'ZERO_CREDITS');
  assert.equal(calls, 1);
});

test('a tool cost ceiling stops further paid model calls', async () => {
  let modelCalls = 0;
  const registry = new ToolRegistry().register({
    name: 'search_web',
    description: 'Paid search',
    risk: 'read',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    execute: async () => {
      const error = new Error('COST_CEILING_EXCEEDED');
      error.code = 'COST_CEILING_EXCEEDED';
      throw error;
    }
  });
  const result = await runAgent({
    runId: 'run-tool-ceiling',
    goal: 'Search then continue',
    registry,
    authorizeTool: allow,
    answerPolicy,
    model: {
      complete: async () => {
        modelCalls += 1;
        if (modelCalls === 1) return { kind: 'tool_calls', calls: [{ id: 's1', name: 'search_web', arguments: { query: 'x' } }] };
        throw new Error('MODEL_MUST_NOT_RUN_AFTER_CEILING');
      }
    }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COST_CEILING_EXCEEDED');
  assert.equal(modelCalls, 1);
});

test('credit and ceiling pauses resume the same run after simulated refill', async () => {
  const paused = [
    { seq: 1, type: 'mission.accepted', payload: { goal: 'Build a model' } },
    { seq: 2, type: 'mission.agent_run_started', payload: { runId: 'run-stable' } },
    { seq: 3, type: 'mission.agent_run_completed', payload: { runId: 'run-stable', status: 'blocked', reason: 'ZERO_CREDITS' } },
    { seq: 4, type: 'mission.assistant_response', payload: { runId: 'run-stable', message: 'Paused', status: 'blocked', reason: 'ZERO_CREDITS' } }
  ];
  assert.deepEqual(resolveChatMissionRecovery(paused, 'Build a model'), { status: 'resume', runId: 'run-stable' });
  assert.deepEqual(resolveChatMissionRecovery(paused, 'fortsätt', { continuation: true }), { status: 'resume', runId: 'run-stable', continuation: true });
  assert.equal(resolveChatMissionRecovery(paused, 'A different task').status, 'fresh');
  assert.equal(resolveChatMissionRecovery(paused, 'A different task').runId, null);

  const ledger = budget(0);
  let fetches = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: ledger.adapter,
    requireCostBudget: true,
    creditsAvailable: true,
    fetchImpl: async () => {
      fetches += 1;
      return new Response('data: ' + JSON.stringify({
        type: 'response.completed',
        response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Resumed.' }] }] }
      }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
  });
  await assert.rejects(() => model.complete({ messages: [{ role: 'user', content: 'fortsätt' }] }), error => error.code === 'COST_CEILING_EXCEEDED');
  ledger.refill(2_000_000);
  const resumed = await model.complete({ messages: [{ role: 'user', content: 'fortsätt' }] });
  assert.equal(resumed.text, 'Resumed.');
  assert.equal(fetches, 1);
  assert.equal(ledger.reservations.length, 1);
});
