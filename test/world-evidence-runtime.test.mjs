import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { compileWorldCohort } from '../src/core/world-cohort.mjs';
import { sealWorldEvidence } from '../src/core/world-evidence.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const sha = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const plan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-world-runtime',
    projectId: 'project-world-runtime', maxParallelism: 2,
    tasks: ['alpha', 'beta'].map(id => ({
      id, goal: 'Read-only research ' + id,
      capability: { id: 'research', version: '1.0.0' },
      risk: 'read', permissions: ['web.read'], dependsOn: [],
      context: { scope: 'bounded' }, resultSchema: 'nyaninja/world-result/v1'
    }))
  },
  capabilityProfiles: [{ id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }]
});
const cohort = compileWorldCohort({
  compiledPlan: plan,
  worlds: [
    { id: 'world_alpha', hypothesis: 'Alpha', strategyDigest: 'a'.repeat(64), taskIds: ['alpha'] },
    { id: 'world_beta', hypothesis: 'Beta', strategyDigest: 'b'.repeat(64), taskIds: ['beta'] }
  ]
});
const resultDigest = sha({ answer: 'evidence' });
const snapshotDigest = sha('snapshot');
const verifierId = 'trusted-verifier:v1';
const verificationPayload = {
  taskId: 'alpha', resultDigest, snapshotDigest, verifierId,
  status: 'passed', independent: true
};
const evidence = sealWorldEvidence({
  compiledPlan: plan, cohort, worldId: 'world_alpha',
  run: { runId: 'run-world', attemptId: 'attempt-world', generation: 1 },
  taskReceipts: [{
    taskId: 'alpha', status: 'verified', resultDigest,
    verification: {
      status: 'passed', independent: true, resultDigest, snapshotDigest, verifierId,
      receiptDigest: sha(verificationPayload)
    }
  }]
});

test('records valid world evidence in the existing Mission journal without promotion', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'runtime-world-run', missionId: plan.missionId, projectId: plan.projectId
  });
  const result = await runtime.recordWorldEvidence({ compiledPlan: plan, cohort, evidence });
  assert.equal(result.status, 'recorded');
  assert.equal(result.promotionPerformed, false);
  assert.match(result.journalReceipt.hash, /^[a-f0-9]{64}$/);
  const entry = runtime.journal.entries.find(item => item.name === 'mission.world_evidence_recorded');
  assert.equal(entry.output.envelopeIntegrity, 'valid');
  assert.equal(entry.output.verifierAuthenticity, 'trusted_adapter_attestation_required');
  assert.equal(entry.output.sharedWorkspaceChanged, false);
});

test('rejects invalid evidence and cross-Mission runtime identity', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'runtime-world-run-2', missionId: 'different-mission', projectId: plan.projectId
  });
  await assert.rejects(() => runtime.recordWorldEvidence({ compiledPlan: plan, cohort, evidence }),
    /RUNTIME_WORLD_EVIDENCE_RUNTIME_IDENTITY_MISMATCH/);
  const validRuntime = createNyaNinjaRuntime({
    runId: 'runtime-world-run-3', missionId: plan.missionId, projectId: plan.projectId
  });
  await assert.rejects(() => validRuntime.recordWorldEvidence({
    compiledPlan: plan, cohort, evidence: { ...evidence, resultDigest: '0'.repeat(64) }
  }), /RUNTIME_WORLD_EVIDENCE_INVALID/);
});
