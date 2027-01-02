import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSnapshotHandle, planSnapshotRestore, freezeMissionEnvironment, resumeMissionEnvironment
} from '../src/core/creative-snapshot-binding.mjs';
import { evaluateObservationAdmissionAuthority } from '../src/core/observation-admission-authority.mjs';

const projectId = 'project-a', jobId = 'job-a', imageIdentity = 'a'.repeat(64);
const now = Date.parse('2026-12-30T12:00:00Z');
const makeHandle = (args = {}) => createSnapshotHandle({
  snapshotId: 'snapshot-1234', kind: 'mission', projectId, jobId, imageIdentity, capturedAt: now - 60_000, ...args
});
const plan = (handle, opts = {}) => planSnapshotRestore({
  missionHandle: handle, projectId, jobId, imageIdentity, now, ...opts
});

test('same-project job and environment can plan a restore without claiming filesystem recovery', () => {
  const handle = makeHandle();
  const result = plan(handle);
  assert.equal(result.status, 'restore');
  const freeze = freezeMissionEnvironment({
    job: { projectId, jobId }, snapshotHandle: handle, missionState: { status: 'produced' }
  });
  const pending = resumeMissionEnvironment({ freeze, imageIdentity, now });
  assert.equal(pending.status, 'restore_planned');
  assert.equal(pending.filesystem, 'snapshot_pending');
  assert.equal(pending.processesPreserved, false);
});

test('snapshot digest alone never establishes tenant, job, or runtime identity', () => {
  const handle = makeHandle();
  for (const opts of [
    { projectId: 'another-project' }, { jobId: 'other-job' }, { projectId: null },
    { jobId: null }, { imageIdentity: null }, { imageIdentity: 'b'.repeat(64) }
  ]) {
    assert.equal(plan(handle, opts).status, 'cold_start', JSON.stringify(opts));
  }
});

test('snapshot handles with future timestamps are not restored', () => {
  assert.notEqual(plan(makeHandle({ capturedAt: now + 5_000 })).status, 'restore');
});

test('freeze cannot bind a snapshot from another job or project', () => {
  assert.throws(() => freezeMissionEnvironment({
    job: { projectId, jobId },
    snapshotHandle: makeHandle({ projectId: 'wrong-project' })
  }), /CREATIVE_SNAPSHOT_SCOPE_MISMATCH/);
  assert.throws(() => freezeMissionEnvironment({
    job: { projectId, jobId },
    snapshotHandle: makeHandle({ jobId: 'wrong-job' })
  }), /CREATIVE_SNAPSHOT_SCOPE_MISMATCH/);
});

const policy = { stage: 'engineering', admitMissions: true, allowMutations: false };
test('stewardship authority does not admit missions without a real budget check', () => {
  const missingBudget = evaluateObservationAdmissionAuthority({ policy, repository: 'Neuralwiz/nyaninja' });
  assert.equal(missingBudget.authorized, false);
  assert.equal(missingBudget.reason, 'BUDGET_RESERVATION_UNAVAILABLE');
  const observed = evaluateObservationAdmissionAuthority({
    policy, repository: 'Neuralwiz/nyaninja', budgetAvailable: true
  });
  assert.equal(observed.authorized, true);
  assert.equal(observed.mutationAuthorized, false);
});

test('mutation requires scoped repository identity and an observed problem', () => {
  const noBinding = evaluateObservationAdmissionAuthority({
    policy, repository: 'Neuralwiz/nyaninja', mutation: true, budgetAvailable: true
  });
  assert.equal(noBinding.authorized, false);
  assert.equal(noBinding.reason, 'REPOSITORY_SCOPE_UNVERIFIED');
  const noFinding = evaluateObservationAdmissionAuthority({
    policy, repository: 'Neuralwiz/nyaninja', boundRepository: 'Neuralwiz/nyaninja',
    mutation: true, budgetAvailable: true
  });
  assert.equal(noFinding.reason, 'OBSERVATION_EVIDENCE_REQUIRED');
});

test('observation admission cannot imply mutation policy', () => {
  const result = evaluateObservationAdmissionAuthority({
    policy, repository: 'Neuralwiz/nyaninja', boundRepository: 'Neuralwiz/nyaninja',
    mutation: true, budgetAvailable: true,
    finding: { kind: 'test' }, projection: { needsReconciliation: false }
  });
  assert.equal(result.authorized, false);
  // Missing-current-finding and disabled policy both fail closed.
  assert.notEqual(result.mutationAuthorized, true);
});
