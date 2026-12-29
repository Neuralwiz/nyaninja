import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeMissionOutcomeVerification,
  latestIndependentVerification
} from '../src/core/mission-outcome-verification.mjs';

const resultDigest = 'a'.repeat(64);
const scope = { projectId: 'project-repair', missionId: 'mission-repair' };

function verification(id, name, status, digest = resultDigest) {
  return {
    id, kind: 'verification', name, status, ...scope,
    output: { status, resultDigest: digest }
  };
}

test('repeating the same independent verifier after repair can close the same artifact', () => {
  const receipts = [
    verification('verify-before-fix', 'independent.regression', 'failed'),
    verification('verify-after-fix', 'independent.regression', 'passed')
  ];
  const latest = latestIndependentVerification(receipts);
  assert.equal(latest.status, 'passed');
  assert.equal(latest.receiptId, 'verify-after-fix');
  const outcome = composeMissionOutcomeVerification({
    receipts, executionStatus: 'completed', resultDigest,
    goal: 'Repair the failing regression'
  });
  assert.equal(outcome.outcomeVerification, 'passed');
});

test('a later failed retry of the same verifier overrides an earlier pass', () => {
  const latest = latestIndependentVerification([
    verification('verify-first', 'independent.regression', 'passed'),
    verification('verify-last', 'independent.regression', 'failed')
  ]);
  assert.equal(latest.status, 'failed');
  assert.equal(latest.receiptId, 'verify-last');
});

test('another independent failing check cannot be cleared by a passing unrelated verifier', () => {
  const receipts = [
    verification('security-failed', 'independent.security', 'failed'),
    verification('regression-passed', 'independent.regression', 'passed')
  ];
  const outcome = composeMissionOutcomeVerification({
    receipts, executionStatus: 'completed', resultDigest,
    goal: 'Repair and validate the application'
  });
  assert.equal(outcome.outcomeVerification, 'failed');
});

test('different result digests are never collapsed into the same verifier retry', () => {
  const oldDigest = 'b'.repeat(64);
  const receipts = [
    verification('old-failed', 'independent.regression', 'failed', oldDigest),
    verification('new-passed', 'independent.regression', 'passed', resultDigest)
  ];
  assert.equal(latestIndependentVerification(receipts).status, 'failed',
    'different artifacts require an explicit scope transition, not implicit replacement');
});
