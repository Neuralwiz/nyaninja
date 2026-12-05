import test from 'node:test';
import assert from 'node:assert/strict';
import { createStableRepairExecutor } from '../src/repair/stability-gate.mjs';

const passing = overrides => ({
  status: 'completed',
  exitCode: 0,
  testsPassed: true,
  evaluatorSha256: 'a'.repeat(64),
  artifactDigest: 'b'.repeat(64),
  logsDigest: 'volatile-log-digest',
  sandbox: {
    boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true },
    holdoutPassed: 2,
    holdoutTotal: 2,
    holdoutFailures: [],
    testSuite: { passed: true, exitCode: 0, errorCode: null, files: ['regression.test.mjs'], stdout: 'duration 1ms' }
  },
  ...overrides
});

test('stable gate requires two identical semantic receipts but ignores volatile logs', async () => {
  let calls = 0;
  const executor = createStableRepairExecutor({
    id: 'deterministic-test-executor',
    evaluate: async () => {
      calls++;
      return passing({ logsDigest: 'run-' + calls, sandbox: {
        ...passing().sandbox,
        testSuite: { ...passing().sandbox.testSuite, stdout: 'duration ' + calls + 'ms' }
      } });
    }
  });

  const result = await executor.evaluate({});
  assert.equal(calls, 2);
  assert.equal(result.status, 'completed');
  assert.equal(result.testsPassed, true);
  assert.equal(result.sandbox.stability.status, 'passed');
  assert.equal(result.sandbox.stability.requiredRuns, 2);
  assert.equal(result.sandbox.stability.semanticDigests[0], result.sandbox.stability.semanticDigests[1]);
});

test('stable gate rejects semantic drift between independent executions', async () => {
  let calls = 0;
  const executor = createStableRepairExecutor({
    id: 'flaky-test-executor',
    evaluate: async () => passing({ sandbox: {
      ...passing().sandbox,
      holdoutPassed: ++calls === 1 ? 2 : 1
    } })
  });

  const result = await executor.evaluate({});
  assert.equal(calls, 2);
  assert.equal(result.status, 'failed');
  assert.equal(result.testsPassed, false);
  assert.equal(result.errorCode, 'REPAIR_SANDBOX_NONDETERMINISTIC');
  assert.equal(result.sandbox.stability.status, 'failed');
});

test('stable gate never retries a failed verification into a false green', async () => {
  let calls = 0;
  const executor = createStableRepairExecutor({
    id: 'failing-test-executor',
    evaluate: async () => {
      calls++;
      return { ...passing(), status: 'failed', exitCode: 1, testsPassed: false };
    }
  });

  const result = await executor.evaluate({});
  assert.equal(calls, 1);
  assert.equal(result.status, 'failed');
  assert.equal(result.sandbox.stability.status, 'not_passed');
  assert.equal(result.sandbox.stability.completedRuns, 1);
});

test('stable gate fails closed when a repeat execution throws', async () => {
  let calls = 0;
  const executor = createStableRepairExecutor({
    id: 'crashing-test-executor',
    evaluate: async () => {
      if (++calls === 1) return passing();
      throw new Error('runner vanished');
    }
  });

  const result = await executor.evaluate({});
  assert.equal(calls, 2);
  assert.equal(result.status, 'failed');
  assert.equal(result.testsPassed, false);
  assert.equal(result.errorCode, 'REPAIR_STABILITY_EXECUTION_ERROR');
  assert.equal(result.sandbox.stability.status, 'failed');
});

test('stable gate rejects invalid adapters and run counts', () => {
  assert.throws(() => createStableRepairExecutor(null), /REPAIR_STABILITY_EXECUTOR_INVALID/);
  assert.throws(() => createStableRepairExecutor({ evaluate() {} }, { runs: 1 }), /REPAIR_STABILITY_EXECUTOR_INVALID/);
});
