import test from 'node:test';
import assert from 'node:assert/strict';
import { projectNegativeKnowledge, strategyApplicability, strategyBlockedByNegativeKnowledge } from '../src/core/negative-knowledge.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const allow = async () => ({ allowed: true });
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };

test('a disproven strategy still blocks when neither side has a workspace revision', () => {
  const knowledge = projectNegativeKnowledge({
    receipts: [{
      id: 'r1', kind: 'tool', name: 'lint', status: 'failed',
      input: {}, output: { status: 'failed', reason: 'ASSERTION' }
    }]
  });
  const applicability = strategyApplicability(knowledge, { tool: 'lint', input: {} });
  assert.equal(applicability.state, 'same');
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, { tool: 'lint', input: {} }), true);
});

test('failed checks trigger advice and freeze inside a batch without inventing progress', async () => {
  const registry = new ToolRegistry();
  let runs = 0;
  for (const name of ['lint', 'inspect']) registry.register({
    name, description: name, risk: 'read', capabilities: ['project.read'], idempotency: 'per_call',
    execute: async () => { runs++; return { exitCode: 1 }; }
  });
  const result = await runAgent({
    runId: 'batch-feedback-unbound', goal: 'Check the project', registry, authorizeTool: allow, answerPolicy,
    now: () => 1000, policy: runPolicy({ maxSteps: 1, maxCallsPerStep: 5 }),
    model: { complete: async () => ({ kind: 'tool_calls', calls: Array.from({ length: 5 }, () => ({ name: 'lint', arguments: {} })) }) }
  });
  assert.equal(runs, 1);
  const checks = result.receipts.filter(receipt => receipt.name === 'lint');
  assert.deepEqual(checks.slice(1).map(receipt => receipt.output.reason), Array(4).fill('NEGATIVE_STRATEGY_DISPROVEN'));
});
