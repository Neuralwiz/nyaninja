import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

test('chat execution policy can complete a 50-action mission without silently truncating it', async () => {
  const executions = [];
  const registry = new ToolRegistry().register({
    name: 'advance_mission',
    description: 'Complete one independently verifiable mission action.',
    risk: 'read',
    execute: async ({ index }) => {
      executions.push(index);
      return { index, verified: true };
    }
  });
  let modelCalls = 0;
  const model = {
    complete: async () => {
      modelCalls += 1;
      if (modelCalls <= 50) {
        return {
          kind: 'tool_calls',
          calls: [{ id: 'mission-action-' + modelCalls, name: 'advance_mission', arguments: { index: modelCalls } }]
        };
      }
      return { kind: 'final', text: 'All 50 mission actions completed and verified.' };
    }
  };

  const result = await runAgent({
    runId: 'mission-50-step-capability',
    goal: 'Execute a 50-action mission in order and verify each action.',
    model,
    registry,
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({
      maxSteps: 60,
      maxToolCalls: 120,
      maxCallsPerStep: 6,
      maxRunMs: 10_000,
      modelTimeoutMs: 1_000,
      toolTimeoutMs: 1_000
    })
  });

  assert.equal(result.status, 'completed');
  assert.equal(executions.length, 50);
  assert.deepEqual(executions, Array.from({ length: 50 }, (_, index) => index + 1));
  assert.equal(result.receipts.filter(receipt => receipt.kind === 'tool' && receipt.status === 'ok').length, 50);
  assert.equal(modelCalls, 51);
});
