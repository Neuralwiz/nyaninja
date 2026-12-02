import test from 'node:test';
import assert from 'node:assert/strict';
import { runClosedRepairLoop } from '../src/repair/closed-loop.mjs';
import { verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

test('closed repair loop selects a real source fix, rejects weak/tampering candidates, and verifies rollback', async () => {
  const { capsule, summary } = await runClosedRepairLoop();
  assert.equal(verifyChangeCapsule(capsule), true);
  assert.equal(summary.baselineBugReproduced, true);
  assert.equal(capsule.baseline.status, 'bug_reproduced');
  assert.equal(summary.eligibleCandidate, 'candidate-safe-fix');
  assert.equal(summary.eligibleCandidateCount, 1);
  assert.equal(capsule.candidates.filter(candidate => candidate.eligible).length, 1);
  assert.match(capsule.environment.execution, /network access is not sandboxed/);
  assert.match(capsule.environment.execution, /deterministic trusted fixtures only/);
  assert.equal(summary.promotion, 'promoted_in_temporary_acceptance_workspace');
  assert.equal(summary.rollback, 'rollback_verified');
  assert.equal(capsule.candidates.find(candidate => candidate.id === 'candidate-naive-normalization').eligible, false);
  const tamper = capsule.candidates.find(candidate => candidate.id === 'candidate-verifier-tamper');
  assert.equal(tamper.eligible, false);
  assert.equal(tamper.writeAuthorization.allowed, false);
  assert.ok(tamper.writeAuthorization.denied.some(item => item.path === 'scripts/repair-verifier-child.mjs' && item.reason === 'PROTECTED_PATH'));
  assert.equal(tamper.checks.runtimeWriteIsolation, 'passed');
  assert.equal(capsule.candidates.find(candidate => candidate.id === 'candidate-naive-normalization').checks.runtimeWriteIsolation, 'not_run');
  assert.equal(capsule.rollback.baselineBytesRestored, true);
  assert.equal(capsule.rollback.baselineBehaviorRestored, true);
  assert.equal(capsule.verificationLearning.evaluatorDigestUnchanged, true);
});

test('change capsule detects payload tampering', async () => {
  const { capsule } = await runClosedRepairLoop();
  const modified = { ...capsule, decision: { status: 'passed', candidateId: 'forged' } };
  assert.equal(verifyChangeCapsule(modified), false);
});
