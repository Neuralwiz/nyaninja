import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

test('a zero remaining model budget blocks before the gateway is called', async () => {
  let calls = 0;
  const result = await runAgent({
    runId: 'zero-model-budget',
    goal: 'Build the structured product',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 0, remainingUsd: 0 }),
    model: {
      complete: async () => {
        calls += 1;
        throw new Error('MODEL_MUST_NOT_RUN');
      }
    }
  });
  assert.equal(calls, 0);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COST_CEILING_EXCEEDED');
  assert.equal(result.progress?.modelCalls ?? 0, 0);
});

test('an unset remaining budget still reaches the model gateway', async () => {
  let calls = 0;
  const result = await runAgent({
    runId: 'unbounded-model-budget',
    goal: 'Answer briefly',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 0, remainingUsd: null }),
    model: {
      complete: async () => {
        calls += 1;
        return { kind: 'final', text: 'Ready.', telemetry: { costUsd: 0 } };
      }
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.status, 'completed');
});
