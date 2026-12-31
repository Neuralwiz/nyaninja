import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeMissionOutcomeVerification,
  latestIndependentVerification
} from '../src/core/mission-outcome-verification.mjs';

const resultDigest = 'a'.repeat(64);
const scope = { projectId: 'project-repair', missionId: 'mission-repair' };
const planDigest = 'c'.repeat(64);
const revision = 'd'.repeat(40);

function verification(id, name, status, digest = resultDigest) {
  return {
    id, kind: 'verification', name, status, ...scope,
    input: { planDigest },
    output: { status, resultDigest: digest, commitSha: revision }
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

test('a later passing patch check cannot hide an earlier mandatory failed check', () => {
  const patch = 'b'.repeat(64);
  const latest = latestIndependentVerification([
    { id: 'save', kind: 'tool', name: 'product_source_save_patch', status: 'ok',
      output: { status: 'saved', sha256: patch } },
    { id: 'security-failed', kind: 'verification', name: 'independent.security', status: 'failed',
      output: { status: 'failed', patchSha256: patch, resultDigest: patch } },
    { id: 'lab-passed', kind: 'tool', name: 'mission_laboratory_verify', status: 'ok',
      output: { verification: 'passed', patchSha256: patch } }
  ]);
  assert.equal(latest.status, 'failed');
  assert.equal(latest.receiptId, 'security-failed');
});

test('unbound historical checks cannot be consolidated merely because the verifier and digest match', () => {
  const first = verification('first', 'independent.regression', 'failed');
  const second = verification('second', 'independent.regression', 'passed');
  delete first.input.planDigest;
  delete second.input.planDigest;
  assert.equal(latestIndependentVerification([first, second]).status, 'failed',
    'missing plan scope must remain unknown rather than equivalent');
});
