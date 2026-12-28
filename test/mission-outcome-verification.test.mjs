import test from 'node:test';
import assert from 'node:assert/strict';
import { composeMissionDeliveryStatus, composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';

test('completed execution without independent verification is not a verified outcome', () => {
  const result = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Find GET /health',
    chainIntegrity: 'verified',
    receipts: [
      { kind: 'tool', name: 'terminal_exec', status: 'ok' },
      { kind: 'model', name: 'complete', status: 'ok' }
    ]
  });
  assert.equal(result.executionCompleted, true);
  assert.equal(result.outcomeVerification, 'not_run');
  assert.equal(result.independentVerification, 'not_run');
  assert.equal(result.recoveryNeeded, true);
  assert.equal(result.modelCompletionIsNotOutcomeVerification, true);
  assert.equal(result.replayIntegrityIsNotOutcomeVerification, true);
});

test('digest-bound independent verification can pass the outcome', () => {
  const digest = 'a'.repeat(64);
  const result = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Repair the route',
    resultDigest: digest,
    receipts: [
      { kind: 'tool', name: 'workspace_write_file', status: 'ok' },
      { kind: 'verification', name: 'independent.route_segment', status: 'passed', output: { status: 'passed', resultDigest: digest } }
    ]
  });
  assert.equal(result.outcomeVerification, 'passed');
  assert.equal(result.resultDigest, digest);
  assert.equal(result.recoveryNeeded, false);
});

test('a missing delivered digest is not substituted with the verifier digest', () => {
  const digest = 'a'.repeat(64);
  const result = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Repair the route',
    receipts: [
      { kind: 'verification', name: 'independent.route_segment', status: 'passed', output: { status: 'passed', resultDigest: digest } }
    ]
  });
  assert.equal(result.outcomeVerification, 'not_run');
  assert.equal(result.resultDigest, null);
  assert.equal(result.verifierResultDigest, digest);
});

test('a later failed reverification overrides an earlier pass', () => {
  const result = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    receipts: [
      { kind: 'mission', name: 'mission.task_completed', input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: 'b'.repeat(64) } },
      { kind: 'mission', name: 'mission.task_reverified', input: { taskId: 'repair' }, output: { verification: 'failed', resultDigest: 'c'.repeat(64) } }
    ]
  });
  assert.equal(result.outcomeVerification, 'failed');
  assert.equal(result.recoveryNeeded, true);
});

test('distinct task result digests stay unverified without a composite delivery manifest', () => {
  const result = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Build a two-part product',
    receipts: [
      { kind: 'mission', name: 'mission.task_completed', status: 'completed', input: { taskId: 'api' }, output: { verification: 'passed', resultDigest: 'a'.repeat(64) } },
      { kind: 'mission', name: 'mission.task_completed', status: 'completed', input: { taskId: 'ui' }, output: { verification: 'passed', resultDigest: 'b'.repeat(64) } }
    ]
  });
  assert.equal(result.taskVerification, 'passed');
  assert.equal(result.outcomeVerification, 'not_run');
  assert.equal(result.taskVerificationIsNotDeliveryVerification, true);
});

test('substantial engineering without passed verification is completed_unverified', () => {
  assert.equal(composeMissionDeliveryStatus({
    executionStatus: 'completed', outcomeVerification: 'not_run', substantialEngineering: true
  }), 'completed_unverified');
  assert.equal(composeMissionDeliveryStatus({
    executionStatus: 'completed', outcomeVerification: 'passed', substantialEngineering: true
  }), 'verified');
  assert.equal(composeMissionDeliveryStatus({
    executionStatus: 'completed', outcomeVerification: 'not_run', substantialEngineering: false
  }), 'completed');
  assert.equal(composeMissionDeliveryStatus({
    executionStatus: 'awaiting_approval', outcomeVerification: 'not_run'
  }), 'awaiting_approval');
  assert.equal(composeMissionDeliveryStatus({
    executionStatus: 'completed', outcomeVerification: 'not_run', constructionIncomplete: true
  }), 'blocked');
});
