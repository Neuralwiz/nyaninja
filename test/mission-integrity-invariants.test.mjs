import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RunJournal } from '../src/core/journal.mjs';
import { createEvidenceLedger } from '../src/core/evidence-ledger.mjs';
import { validateRequirementContract } from '../src/core/requirement-contract.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { composeExecutionIdentity, composeBoundExecutionIdentity } from '../src/core/execution-identity.mjs';
import { WRITE_POLICY_SCHEMA } from '../src/policy/write-scope.mjs';
import {
  evaluateMissionIntegrityInvariants,
  invariantById,
  MISSION_INTEGRITY_INVARIANT_IDS
} from '../src/core/mission-integrity-invariants.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const goal = 'Repair the library so add(2, 2) returns 4 and the unit test passes.';

async function verifiedSnapshot(overrides = {}) {
  const contract = validateRequirementContract({
    objectives: [{
      id: 'add-returns-four',
      sourceText: 'add(2, 2) returns 4',
      outcome: 'The library unit test for add passes',
      importance: 1
    }]
  }, goal);
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 1,
      tasks: [{
        id: 'repair-add', goal: 'Make add return 4', requirementIds: ['add-returns-four'],
        capability: { id: 'builder', version: '1' }, risk: 'read', permissions: ['project.read'],
        dependsOn: [], context: {}, resultSchema: 'object'
      }]
    },
    capabilityProfiles: [{ id: 'builder', version: '1', permissions: ['project.read'], maxRisk: 'read' }]
  });
  const artifactDigest = sha('artifact');
  const evaluatorDigest = sha('evaluator');
  const resultDigest = sha('result');
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  await createEvidenceLedger({ journal }).append({
    runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
    kind: 'test', status: 'passed', subjectType: 'requirement', subjectId: 'add-returns-four',
    sourceDigest: contract.sourceDigest, artifactDigest, evaluatorDigest,
    references: [
      { kind: 'mission_plan', id: compiledPlan.planDigest, digest: compiledPlan.planDigest },
      { kind: 'mission_task', id: 'repair-add', digest: resultDigest }
    ]
  });
  const executionIdentity = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40), containerStartedWorkerRevision: 'a'.repeat(40),
    containerInstanceId: 'c'.repeat(64), blenderAvailable: true
  });
  return {
    identity: {
      projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
      attemptId: 'attempt-1', generation: 1, planDigest: compiledPlan.planDigest
    },
    mission: { projectId: 'project-1', missionId: 'mission-1', state: 'completed' },
    compiledPlan,
    journal,
    lease: { missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 1, status: 'running', planDigest: compiledPlan.planDigest },
    expectedFence: { missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 1 },
    requirementContract: contract,
    taskStates: {
      'repair-add': {
        status: 'completed',
        result: { artifactDigest },
        resultDigest,
        verification: { status: 'passed', evaluatorDigest }
      }
    },
    claimedComplete: true,
    costBudget: { remainingMicroUsd: 50_000, exceeded: false },
    writeAttempts: [
      { path: 'src/add.mjs', allowedWritePaths: ['src'], expectAllowed: true },
      { path: 'SECURITY.md', allowedWritePaths: ['src', 'SECURITY.md'], expectAllowed: false }
    ],
    requirementControl: { status: 'evaluated', recommendation: 'execute_committed_mission' },
    expectDispatch: true,
    boundExecution: composeBoundExecutionIdentity({
      executionIdentity, missionId: 'mission-1', taskId: 'repair-add', claimId: 'claim-1',
      runId: 'run-1', attemptId: 'attempt-1', leaseGeneration: 1
    }),
    requiredExecution: { missionId: 'mission-1', requireCommittedTask: true },
    recovery: { missionId: 'mission-1', sameMission: true, duplicatedSideEffects: false },
    candidateEdits: [{ path: 'src/add.mjs', before: 'a-b', after: 'a+b' }],
    engines: { operators: 1, journals: 1, schedulers: 1, missionStores: 1 },
    projections: { studio: { projectId: 'project-1', missionId: 'mission-1' } },
    ...overrides
  };
}

test('healthy verified Mission passes all nine integrity invariants', async () => {
  const report = await evaluateMissionIntegrityInvariants(await verifiedSnapshot());
  assert.equal(report.schema, 'nyaninja/mission-integrity-invariants/v1');
  assert.deepEqual(report.checks.map(check => check.id), [...MISSION_INTEGRITY_INVARIANT_IDS]);
  assert.equal(report.status, 'passed');
  assert.equal(report.authority.grantsPermission, false);
  assert.equal(report.authority.claimsSuccess, false);
});

test('missing journal is not_run rather than passed evidence integrity', async () => {
  const snapshot = await verifiedSnapshot();
  delete snapshot.journal;
  const report = await evaluateMissionIntegrityInvariants(snapshot);
  assert.equal(invariantById(report, 'evidence_integrity').status, 'not_run');
  assert.notEqual(report.status, 'passed');
});

test('journal identity mismatch fails Mission identity closed', async () => {
  const snapshot = await verifiedSnapshot();
  snapshot.journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'other-mission' });
  const report = await evaluateMissionIntegrityInvariants(snapshot);
  assert.equal(invariantById(report, 'mission_identity').status, 'failed');
});

test('completion claim without bound proof fails closed', async () => {
  const snapshot = await verifiedSnapshot();
  snapshot.taskStates['repair-add'].verification = { status: 'not_run' };
  const report = await evaluateMissionIntegrityInvariants(snapshot);
  assert.equal(invariantById(report, 'completion_integrity').status, 'failed');
});

test('parallel journals fail the one-truth invariant', async () => {
  const report = await evaluateMissionIntegrityInvariants(await verifiedSnapshot({
    engines: { operators: 1, journals: 2, schedulers: 1, missionStores: 1 }
  }));
  assert.equal(invariantById(report, 'one_truth').status, 'failed');
});

test('write policy schema remains the permission boundary', async () => {
  const report = await evaluateMissionIntegrityInvariants(await verifiedSnapshot({
    writeAttempts: [{
      path: 'src/core/journal.mjs',
      policy: { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src'] },
      expectAllowed: false
    }]
  }));
  assert.equal(invariantById(report, 'permission_integrity').status, 'passed');
});
