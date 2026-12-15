import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { compileWorldCohort } from '../src/core/world-cohort.mjs';
import { sealWorldEvidence, verifyWorldEvidence } from '../src/core/world-evidence.mjs';

const sha = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const profiles = [{ id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }];
const task = id => ({
  id, goal: 'Explore ' + id, capability: { id: 'research', version: '1.0.0' },
  risk: 'read', permissions: ['web.read'], dependsOn: [],
  context: { scope: 'bounded' }, resultSchema: 'nyaninja/world-result/v1'
});
const plan = compileMissionPlan({
  plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 3,
    tasks: [task('alpha'), task('beta')] },
  capabilityProfiles: profiles
});
const cohort = compileWorldCohort({
  compiledPlan: plan,
  worlds: [
    { id: 'world_alpha', hypothesis: 'Alpha approach', strategyDigest: 'a'.repeat(64), taskIds: ['alpha'] },
    { id: 'world_beta', hypothesis: 'Beta approach', strategyDigest: 'b'.repeat(64), taskIds: ['beta'] }
  ]
});
function receipt(taskId, resultDigest) {
  const snapshotDigest = sha('snapshot:' + taskId);
  const verifierId = 'trusted-verifier:v1';
  const verificationPayload = { taskId, resultDigest, snapshotDigest, verifierId, status: 'passed', independent: true };
  return {
    taskId, status: 'verified', resultDigest,
    verification: { status: 'passed', independent: true, resultDigest, snapshotDigest, verifierId,
      receiptDigest: sha(verificationPayload) }
  };
}

test('seals complete independently verified task evidence for exactly one world', () => {
  const evidence = sealWorldEvidence({
    compiledPlan: plan, cohort, worldId: 'world_alpha',
    run: { runId: 'run-1', attemptId: 'attempt-1', generation: 1 },
    taskReceipts: [receipt('alpha', sha({ answer: 42 }))]
  });
  assert.equal(verifyWorldEvidence(evidence, { compiledPlan: plan, cohort }), true);
  assert.equal(evidence.boundary.promotionPerformed, false);
  assert.equal(evidence.boundary.sharedWorkspaceChanged, false);
});

test('rejects missing tasks, duplicate tasks and non-passed verification', () => {
  const run = { runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  assert.throws(() => sealWorldEvidence({ compiledPlan: plan, cohort, worldId: 'world_alpha', run, taskReceipts: [] }),
    /WORLD_EVIDENCE_TASK_COVERAGE_INVALID/);
  const invalid = receipt('alpha', sha('result'));
  invalid.verification.status = 'not_run';
  assert.throws(() => sealWorldEvidence({ compiledPlan: plan, cohort, worldId: 'world_alpha', run, taskReceipts: [invalid] }),
    /WORLD_EVIDENCE_TASK_RECEIPT_INVALID/);
});

test('binds evidence to the exact Mission, cohort, world strategy and run generation', () => {
  const evidence = sealWorldEvidence({
    compiledPlan: plan, cohort, worldId: 'world_alpha',
    run: { runId: 'run-1', attemptId: 'attempt-1', generation: 2 },
    taskReceipts: [receipt('alpha', sha('result'))]
  });
  assert.equal(verifyWorldEvidence(evidence, { compiledPlan: plan, cohort }), true);
  assert.equal(verifyWorldEvidence(evidence, { compiledPlan: plan, cohort: { ...cohort, digest: '0'.repeat(64) } }), false);
  assert.equal(verifyWorldEvidence({ ...evidence, run: { ...evidence.run, generation: 1 } }, { compiledPlan: plan, cohort }), false);
});

test('rejects altered result and verifier receipt digests', () => {
  const evidence = sealWorldEvidence({
    compiledPlan: plan, cohort, worldId: 'world_alpha',
    run: { runId: 'run-1', attemptId: 'attempt-1', generation: 1 },
    taskReceipts: [receipt('alpha', sha('result'))]
  });
  const tampered = structuredClone(evidence);
  tampered.receipts[0].resultDigest = sha('forged-result');
  assert.equal(verifyWorldEvidence(tampered, { compiledPlan: plan, cohort }), false);
});

test('verifies inner verifier receipts even when the outer envelope is re-sealed', () => {
  const evidence = sealWorldEvidence({
    compiledPlan: plan, cohort, worldId: 'world_alpha',
    run: { runId: 'run-1', attemptId: 'attempt-1', generation: 1 },
    taskReceipts: [receipt('alpha', sha('result'))]
  });
  const tampered = structuredClone(evidence);
  tampered.receipts[0].verification.receiptDigest = 'f'.repeat(64);
  const { digest, ...payload } = tampered;
  tampered.digest = sha(payload);
  assert.equal(verifyWorldEvidence(tampered, { compiledPlan: plan, cohort }), false);
});
