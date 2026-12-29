import test from 'node:test';
import assert from 'node:assert/strict';
import { projectNegativeKnowledge, strategyApplicability, strategyBlockedByNegativeKnowledge } from '../src/core/negative-knowledge.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const allow = async () => ({ allowed: true });
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };

test('shared absence of workspaceRevision stays unknown without other bound identity', () => {
  const knowledge = projectNegativeKnowledge({
    receipts: [{
      id: 'r1', kind: 'tool', name: 'lint', status: 'failed',
      input: {}, output: { status: 'failed', reason: 'ASSERTION' }
    }]
  });
  const applicability = strategyApplicability(knowledge, { tool: 'lint', input: {} });
  assert.equal(applicability.state, 'unknown');
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, { tool: 'lint', input: {} }), false);
});

test('unversioned negative knowledge may block only in the same run with no intervening mutation', () => {
  const receipts = [{
    id: 'r1', runId: 'run-batch', seq: 1, kind: 'tool', name: 'lint', status: 'failed',
    input: {}, output: { status: 'failed', reason: 'ASSERTION' }
  }];
  const knowledge = projectNegativeKnowledge({ receipts });
  const applicability = strategyApplicability(knowledge, {
    tool: 'lint', input: {}, runId: 'run-batch', receipts
  });
  assert.equal(applicability.state, 'same');
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, {
    tool: 'lint', input: {}, runId: 'run-batch', receipts
  }), true);
});

test('unversioned negative knowledge is not reused after an intervening mutation', () => {
  const receipts = [
    {
      id: 'r1', runId: 'run-batch', seq: 1, kind: 'tool', name: 'lint', status: 'failed',
      input: {}, output: { status: 'failed', reason: 'ASSERTION' }
    },
    {
      id: 'r2', runId: 'run-batch', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: { path: 'src/a.mjs', content: 'export const n = 1;' },
      output: { path: 'src/a.mjs' }
    }
  ];
  const knowledge = projectNegativeKnowledge({ receipts });
  const applicability = strategyApplicability(knowledge, {
    tool: 'lint', input: {}, runId: 'run-batch', receipts
  });
  assert.notEqual(applicability.state, 'same');
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, {
    tool: 'lint', input: {}, runId: 'run-batch', receipts
  }), false);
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

test('an unversioned failed check is retried after a later workspace mutation', async () => {
  const registry = new ToolRegistry();
  let lintRuns = 0;
  registry.register({
    name: 'lint', description: 'lint', risk: 'read', capabilities: ['project.read'], idempotency: 'per_call',
    execute: async () => { lintRuns++; return { exitCode: 1 }; }
  });
  registry.register({
    name: 'workspace_write_file', description: 'write', risk: 'write', capabilities: ['workspace.write'],
    execute: async () => ({ path: 'src/a.mjs', sha256: 'a'.repeat(64) })
  });
  let calls = 0;
  const result = await runAgent({
    runId: 'unversioned-mutation-reopens', goal: 'Check then edit', registry, authorizeTool: allow, answerPolicy,
    toolCapabilities: ['project.read', 'workspace.write'],
    policy: runPolicy({ maxSteps: 3 }),
    model: {
      complete: async () => {
        calls += 1;
        if (calls === 1) return { kind: 'tool_calls', calls: [{ id: 'lint-1', name: 'lint', arguments: {} }] };
        if (calls === 2) return { kind: 'tool_calls', calls: [{ id: 'write-1', name: 'workspace_write_file', arguments: { path: 'src/a.mjs', content: 'export const n = 1;' } }] };
        if (calls === 3) return { kind: 'tool_calls', calls: [{ id: 'lint-2', name: 'lint', arguments: {} }] };
        return { kind: 'final', text: 'The check was retried after the edit.' };
      }
    }
  });
  assert.equal(lintRuns, 2);
  assert.equal(result.receipts.some(receipt => receipt.output?.reason === 'NEGATIVE_STRATEGY_DISPROVEN'), false);
});
