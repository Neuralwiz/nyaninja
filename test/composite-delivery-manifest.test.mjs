import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import {
  composeCompositeDeliveryManifest,
  evaluateCompositeDeliveryManifest
} from '../src/core/composite-delivery-manifest.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { RunJournal } from '../src/core/journal.mjs';

const profiles = [
  { id: 'workspace.write', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write' }
];

function planFor(tasks) {
  return compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      projectId: 'project-composite',
      missionId: 'mission-composite',
      maxParallelism: 1,
      tasks
    },
    capabilityProfiles: profiles
  });
}

const twoTaskPlan = planFor([
  {
    id: 'write-api', goal: 'Write the API module',
    capability: { id: 'workspace.write', version: '1.0.0' }, risk: 'write',
    permissions: ['workspace.write'], dependsOn: [],
    context: { toolArguments: { path: 'api.mjs' } },
    resultSchema: 'nyaninja/mission-task-result/v1',
    requirementIds: ['api']
  },
  {
    id: 'write-ui', goal: 'Write the UI module',
    capability: { id: 'workspace.write', version: '1.0.0' }, risk: 'write',
    permissions: ['workspace.write'], dependsOn: ['write-api'],
    context: { toolArguments: { path: 'ui.mjs' } },
    resultSchema: 'nyaninja/mission-task-result/v1',
    requirementIds: ['ui']
  }
]);

const intent = 'Build a small product with an API and a UI.';
const contractBody = {
  schema: 'nyaninja/requirement-contract/v1',
  intent,
  objectives: [
    { id: 'api', sourceText: 'API', outcome: 'API module exists', importance: 1 },
    { id: 'ui', sourceText: 'UI', outcome: 'UI module exists', importance: 1 }
  ],
  sourceDigest: createHash('sha256').update(intent).digest('hex')
};
const requirementContract = {
  ...contractBody,
  digest: createHash('sha256').update(JSON.stringify(contractBody)).digest('hex')
};

function taskState(resultDigest, artifactDigest, evaluatorDigest, revision = 'workspace') {
  return {
    status: 'completed',
    revision,
    result: { artifactDigest, sha256: artifactDigest, ...(revision ? { commitSha: revision } : {}) },
    resultDigest,
    verification: { status: 'passed', evaluatorDigest }
  };
}

const taskStates = {
  'write-api': taskState('1'.repeat(64), 'a'.repeat(64), 'c'.repeat(64)),
  'write-ui': taskState('2'.repeat(64), 'b'.repeat(64), 'd'.repeat(64))
};

test('composite delivery binds distinct task results without collapsing them to one digest', () => {
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates, requirementContract
  });
  assert.equal(composed.ok, true);
  assert.equal(composed.manifest.tasks[0].resultDigest, '1'.repeat(64));
  assert.equal(composed.manifest.tasks[1].resultDigest, '2'.repeat(64));
  assert.notEqual(composed.manifest.digest, '1'.repeat(64));
  assert.notEqual(composed.manifest.finalArtifactDigest, composed.manifest.tasks[0].resultDigest);
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates, requirementContract, journalEntries: []
  });
  assert.equal(evaluated.status, 'not_run');
  assert.equal(evaluated.reason, 'COMPOSITE_DELIVERY_REQUIREMENT_EVIDENCE_MISSING');
});

const sharedArtifact = 'f'.repeat(64);
const integratedTaskStates = {
  'write-api': taskState('1'.repeat(64), sharedArtifact, 'c'.repeat(64)),
  'write-ui': taskState('2'.repeat(64), sharedArtifact, 'd'.repeat(64))
};

async function appendRunnableAndDelivery(journal, artifactDigest) {
  await journal.append({
    kind: 'evidence',
    name: 'runnable',
    status: 'passed',
    input: {
      evidence: {
        schema: 'nyaninja/evidence/v1',
        evidenceId: 'ev_runnable_final',
        runId: 'run-composite',
        projectId: 'project-composite',
        missionId: 'mission-composite',
        status: 'passed',
        kind: 'runtime',
        subject: { type: 'artifact', id: 'final-product' },
        digests: { artifact: artifactDigest, evaluator: 'e'.repeat(64), source: requirementContract.sourceDigest }
      }
    },
    output: { status: 'passed', artifactDigest, revision: 'workspace' }
  });
  await journal.append({
    kind: 'verification',
    name: 'independent.artifact',
    status: 'passed',
    input: { artifactDigest, revision: 'workspace' },
    output: { status: 'passed', resultDigest: artifactDigest, artifactDigest, revision: 'workspace' }
  });
  await journal.append({
    kind: 'tool',
    name: 'project_build',
    status: 'ok',
    output: { status: 'passed', artifactDigest, revision: 'workspace' }
  });
  await journal.append({
    kind: 'mission',
    name: 'studio.artifact_presented',
    status: 'completed',
    output: {
      status: 'presented', artifactDigest, deliveryDigest: artifactDigest,
      revision: 'workspace', launch: true
    }
  });
}

test('requirement evidence and independent composite verification allow whole-delivery pass', async () => {
  const journal = new RunJournal({
    runId: 'run-composite', projectId: 'project-composite', missionId: 'mission-composite'
  });
  for (const [taskId, requirementId, artifact, evaluator, resultDigest] of [
    ['write-api', 'api', sharedArtifact, 'c'.repeat(64), '1'.repeat(64)],
    ['write-ui', 'ui', sharedArtifact, 'd'.repeat(64), '2'.repeat(64)]
  ]) {
    await journal.append({
      kind: 'evidence',
      name: 'requirement',
      status: 'passed',
      input: {
        evidence: {
          schema: 'nyaninja/evidence/v1',
          evidenceId: 'ev_' + taskId,
          runId: 'run-composite',
          projectId: 'project-composite',
          missionId: 'mission-composite',
          status: 'passed',
          kind: 'test',
          subject: { type: 'requirement', id: requirementId },
          digests: {
            source: requirementContract.sourceDigest,
            artifact,
            evaluator
          },
          references: [
            { kind: 'mission_plan', id: twoTaskPlan.planDigest, digest: twoTaskPlan.planDigest },
            { kind: 'mission_task', id: taskId, digest: resultDigest }
          ]
        }
      },
      output: { status: 'passed' }
    });
  }
  await appendRunnableAndDelivery(journal, sharedArtifact);
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revision: 'workspace'
  });
  assert.equal(evaluated.status, 'passed');
  assert.equal(evaluated.stages.executed, 'passed');
  assert.equal(evaluated.stages.independentVerification, 'passed');
  assert.equal(composed.manifest.finalArtifactDigest, sharedArtifact);
  assert.notEqual(composed.manifest.finalArtifactDigest, composed.manifest.digest);

  await journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'write-api', planDigest: twoTaskPlan.planDigest },
    output: { verification: 'passed', resultDigest: '1'.repeat(64) }
  });
  await journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'write-ui', planDigest: twoTaskPlan.planDigest },
    output: { verification: 'passed', resultDigest: '2'.repeat(64) }
  });
  await journal.append({
    kind: 'verification',
    name: 'independent.composite_delivery',
    status: 'passed',
    input: { planDigest: twoTaskPlan.planDigest, requiredTaskIds: composed.manifest.requiredTaskIds },
    output: {
      status: 'passed',
      resultDigest: composed.manifest.digest,
      deliveryDigest: composed.manifest.finalArtifactDigest,
      finalArtifactDigest: composed.manifest.finalArtifactDigest,
      manifest: composed.manifest
    }
  });

  const outcome = composeMissionOutcomeVerification({
    receipts: journal.entries,
    executionStatus: 'completed',
    goal: intent,
    chainIntegrity: 'verified',
    projectId: 'project-composite',
    missionId: 'mission-composite',
    planDigest: twoTaskPlan.planDigest,
    requiredTaskIds: composed.manifest.requiredTaskIds,
    committedDelivery: true
  });
  assert.equal(outcome.taskVerification, 'passed');
  assert.equal(outcome.compositeDelivery, true);
  assert.equal(outcome.outcomeVerification, 'passed');
  assert.equal(outcome.resultDigest, sharedArtifact);
  assert.notEqual(outcome.resultDigest, composed.manifest.digest);
});

test('missing scope, chain, required tasks, stale revision and requirement evidence stay closed', () => {
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates, requirementContract
  });
  const receipts = [
    {
      kind: 'mission', name: 'mission.task_completed', status: 'completed',
      projectId: 'project-composite', missionId: 'mission-composite',
      input: { taskId: 'write-api', planDigest: twoTaskPlan.planDigest },
      output: { verification: 'passed', resultDigest: '1'.repeat(64) }
    },
    {
      kind: 'mission', name: 'mission.task_completed', status: 'completed',
      projectId: 'project-composite', missionId: 'mission-composite',
      input: { taskId: 'write-ui', planDigest: twoTaskPlan.planDigest },
      output: { verification: 'passed', resultDigest: '2'.repeat(64) }
    },
    {
      kind: 'verification', name: 'independent.composite_delivery', status: 'passed',
      output: { status: 'passed', resultDigest: composed.manifest.digest, manifest: composed.manifest }
    }
  ];
  const base = {
    receipts, executionStatus: 'completed', goal: intent, committedDelivery: true,
    projectId: 'project-composite', missionId: 'mission-composite',
    planDigest: twoTaskPlan.planDigest, chainIntegrity: 'verified',
    requiredTaskIds: composed.manifest.requiredTaskIds
  };
  assert.equal(composeMissionOutcomeVerification({ ...base, chainIntegrity: null }).outcomeVerification, 'not_run');
  assert.equal(composeMissionOutcomeVerification({ ...base, projectId: null }).outcomeVerification, 'not_run');
  assert.equal(composeMissionOutcomeVerification({
    ...base, requiredTaskIds: ['write-api', 'write-ui', 'write-tests']
  }).outcomeVerification, 'not_run');
  assert.equal(composeMissionOutcomeVerification({
    ...base,
    receipts: receipts.map(row => row.output?.commitSha ? row : row),
    revision: 'deadbeef'
  }).outcomeVerification, 'not_run');
  const stale = composeMissionOutcomeVerification({
    ...base,
    revision: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    receipts: receipts.map(row => row.kind === 'mission'
      ? { ...row, output: { ...row.output, commitSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }
      : row)
  });
  assert.equal(stale.outcomeVerification, 'not_run');
  assert.ok(stale.scopeConflicts.includes('revision'));
});

test('incomplete required task set cannot pass composite evaluation', () => {
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan,
    taskStates: { 'write-api': taskStates['write-api'] },
    requirementContract
  });
  assert.equal(composed.ok, false);
  assert.equal(composed.reason, 'COMPOSITE_DELIVERY_REQUIRED_TASK_INCOMPLETE');
});

test('verified subtasks alone are not a working final product or its physical identity', async () => {
  const journal = new RunJournal({
    runId: 'run-composite-gap', projectId: 'project-composite', missionId: 'mission-composite'
  });
  for (const [taskId, requirementId, artifact, evaluator, resultDigest] of [
    ['write-api', 'api', 'a'.repeat(64), 'c'.repeat(64), '1'.repeat(64)],
    ['write-ui', 'ui', 'b'.repeat(64), 'd'.repeat(64), '2'.repeat(64)]
  ]) {
    await journal.append({
      kind: 'evidence',
      name: 'requirement',
      status: 'passed',
      input: {
        evidence: {
          schema: 'nyaninja/evidence/v1',
          evidenceId: 'ev_gap_' + taskId,
          runId: 'run-composite-gap',
          projectId: 'project-composite',
          missionId: 'mission-composite',
          status: 'passed',
          kind: 'test',
          subject: { type: 'requirement', id: requirementId },
          digests: {
            source: requirementContract.sourceDigest,
            artifact,
            evaluator
          },
          references: [
            { kind: 'mission_plan', id: twoTaskPlan.planDigest, digest: twoTaskPlan.planDigest },
            { kind: 'mission_task', id: taskId, digest: resultDigest }
          ]
        }
      },
      output: { status: 'passed' }
    });
  }
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates, requirementContract
  });
  assert.equal(composed.ok, true);
  assert.notEqual(composed.manifest.finalArtifactDigest, composed.manifest.digest);
  assert.equal(
    ['a'.repeat(64), 'b'.repeat(64)].includes(composed.manifest.finalArtifactDigest),
    false,
    'distinct subtask artifacts must not be replaced by an aggregated hash posing as the final product'
  );
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates, requirementContract, journalEntries: journal.entries
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.match(String(evaluated.reason ?? ''), /COMPOSITE_DELIVERY_(FINAL_ARTIFACT|INTEGRATION|RUNNABLE|DELIVERY)/);

  await journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'write-api', planDigest: twoTaskPlan.planDigest },
    output: { verification: 'passed', resultDigest: '1'.repeat(64) }
  });
  await journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'write-ui', planDigest: twoTaskPlan.planDigest },
    output: { verification: 'passed', resultDigest: '2'.repeat(64) }
  });
  await journal.append({
    kind: 'verification',
    name: 'independent.composite_delivery',
    status: 'passed',
    input: { planDigest: twoTaskPlan.planDigest, requiredTaskIds: composed.manifest.requiredTaskIds },
    output: {
      status: 'passed',
      resultDigest: composed.manifest.digest,
      deliveryDigest: composed.manifest.digest,
      manifest: composed.manifest
    }
  });
  const outcome = composeMissionOutcomeVerification({
    receipts: journal.entries,
    executionStatus: 'completed',
    goal: intent,
    chainIntegrity: 'verified',
    projectId: 'project-composite',
    missionId: 'mission-composite',
    planDigest: twoTaskPlan.planDigest,
    requiredTaskIds: composed.manifest.requiredTaskIds,
    committedDelivery: true
  });
  assert.notEqual(outcome.outcomeVerification, 'passed');
  assert.notEqual(outcome.resultDigest, composed.manifest.digest);
});

test('a verified Laboratory checkout alone is not Studio delivery', () => {
  const snapshot = 'e'.repeat(64);
  const checkoutPlan = planFor([
    {
      id: 'laboratory-checkout-1', goal: 'Check out product source',
      capability: { id: 'workspace.write', version: '1.0.0' }, risk: 'write',
      permissions: ['workspace.write'], dependsOn: [],
      context: { toolArguments: { path: 'checkout' } },
      resultSchema: 'nyaninja/mission-task-result/v1'
    }
  ]);
  const checkoutStates = {
    'laboratory-checkout-1': taskState('1'.repeat(64), snapshot, 'c'.repeat(64))
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: checkoutPlan, taskStates: checkoutStates, finalArtifactDigest: snapshot
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: checkoutPlan, taskStates: checkoutStates,
    journalEntries: [
      { kind: 'tool', name: 'mission_laboratory_checkout', status: 'ok',
        output: { status: 'checked_out', manifestSha256: snapshot } }
    ],
    currentSnapshotDigest: snapshot
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.equal(evaluated.stages.subtasks, 'passed');
  assert.notEqual(evaluated.stages.delivery, 'passed');
});

test('a matching workspace snapshot with an empty journal is not runnable proof, verification, or delivery', () => {
  const snapshot = 'e'.repeat(64);
  const snapshotStates = {
    'write-api': taskState('1'.repeat(64), snapshot, 'c'.repeat(64)),
    'write-ui': taskState('2'.repeat(64), snapshot, 'd'.repeat(64))
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: snapshotStates, finalArtifactDigest: snapshot
  });
  assert.equal(composed.ok, true);
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: snapshotStates,
    journalEntries: [], currentSnapshotDigest: snapshot
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.equal(evaluated.stages.executed, 'passed');
  assert.equal(evaluated.stages.subtasks, 'passed');
  assert.notEqual(evaluated.stages.runnable, 'passed');
  assert.notEqual(evaluated.stages.independentVerification, 'passed');
  assert.notEqual(evaluated.stages.delivery, 'passed');
});

test('synthesized snapshot-reread receipts are not runnable proof, independent verification, or delivery', () => {
  const snapshot = 'e'.repeat(64);
  const snapshotStates = {
    'write-api': taskState('1'.repeat(64), snapshot, 'c'.repeat(64)),
    'write-ui': taskState('2'.repeat(64), snapshot, 'd'.repeat(64))
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: snapshotStates, finalArtifactDigest: snapshot
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: snapshotStates,
    currentSnapshotDigest: snapshot,
    journalEntries: [
      {
        kind: 'evidence', name: 'runnable', status: 'passed',
        input: {
          evidence: {
            status: 'passed', kind: 'runtime',
            subject: { type: 'artifact', id: 'workspace-snapshot' },
            digests: { artifact: snapshot }
          }
        },
        output: { status: 'passed', artifactDigest: snapshot, revision: '1' }
      },
      {
        kind: 'verification', name: 'independent.artifact', status: 'passed',
        output: {
          status: 'passed', resultDigest: snapshot, artifactDigest: snapshot,
          revision: '1', verifier: 'workspace_snapshot_reread'
        }
      },
      {
        kind: 'mission', name: 'mission.artifact_delivered', status: 'completed',
        output: { status: 'delivered', deliveryDigest: snapshot, artifactDigest: snapshot, revision: '1' }
      }
    ]
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.notEqual(evaluated.stages.runnable, 'passed');
  assert.notEqual(evaluated.stages.independentVerification, 'passed');
  assert.notEqual(evaluated.stages.delivery, 'passed');
});

test('Studio save plus independent laboratory_verify binds the verified patch digest', () => {
  const patch = 'b'.repeat(64);
  const labStates = {
    'write-api': taskState('1'.repeat(64), patch, 'c'.repeat(64), 'abc123'),
    'write-ui': taskState('2'.repeat(64), patch, 'd'.repeat(64), 'abc123')
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: labStates, finalArtifactDigest: patch
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: labStates, revision: 'abc123',
    journalEntries: [
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: patch, artifactDigest: patch, commitSha: 'abc123' } },
      { kind: 'tool', name: 'laboratory_verify', status: 'ok',
        output: {
          status: 'ok', artifactDigest: patch, patchSha256: patch, commitSha: 'abc123',
          verification: { status: 'accepted', independent: true, patchSha256: patch, commitSha: 'abc123' }
        } }
    ]
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.equal(evaluated.reason, 'COMPOSITE_DELIVERY_RUNNABLE_ARTIFACT_UNVERIFIED');
  assert.equal(composed.manifest.finalArtifactDigest, patch);
});

test('saved patch without independent verification is not the delivered result', () => {
  const patch = 'b'.repeat(64);
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed_with_caveat',
    receipts: [
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: patch } }
    ]
  });
  assert.equal(outcome.independentVerification, 'not_run');
  assert.equal(outcome.resultDigest, null);
  assert.equal(outcome.deliveredResultDigest, null);
});

test('empty or conflicting revision identity cannot pass a fully evidenced journal', async () => {
  const journal = new RunJournal({
    runId: 'run-revision-contract', projectId: 'project-composite', missionId: 'mission-composite'
  });
  for (const [taskId, requirementId, evaluator, resultDigest] of [
    ['write-api', 'api', 'c'.repeat(64), '1'.repeat(64)],
    ['write-ui', 'ui', 'd'.repeat(64), '2'.repeat(64)]
  ]) {
    await journal.append({
      kind: 'evidence', name: 'requirement', status: 'passed',
      input: {
        evidence: {
          schema: 'nyaninja/evidence/v1', evidenceId: 'ev_revreq_' + taskId,
          runId: 'run-revision-contract', projectId: 'project-composite', missionId: 'mission-composite',
          status: 'passed', kind: 'test', subject: { type: 'requirement', id: requirementId },
          digests: { source: requirementContract.sourceDigest, artifact: sharedArtifact, evaluator },
          references: [
            { kind: 'mission_plan', id: twoTaskPlan.planDigest, digest: twoTaskPlan.planDigest },
            { kind: 'mission_task', id: taskId, digest: resultDigest }
          ]
        }
      },
      output: { status: 'passed' }
    });
  }
  await appendRunnableAndDelivery(journal, sharedArtifact);
  const boundStates = {
    'write-api': { ...integratedTaskStates['write-api'], revision: 'rev-a', result: { ...integratedTaskStates['write-api'].result, commitSha: 'rev-a' } },
    'write-ui': { ...integratedTaskStates['write-ui'], revision: 'rev-b', result: { ...integratedTaskStates['write-ui'].result, commitSha: 'rev-b' } }
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract
  });
  const emptyRevision = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revision: ''
  });
  assert.notEqual(emptyRevision.status, 'passed');
  assert.equal(emptyRevision.reason, 'COMPOSITE_DELIVERY_REVISION_CONFLICT');
  const unboundStates = {
    'write-api': taskState('1'.repeat(64), sharedArtifact, 'c'.repeat(64), null),
    'write-ui': taskState('2'.repeat(64), sharedArtifact, 'd'.repeat(64), null)
  };
  const unbound = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: unboundStates, requirementContract
  });
  const missingRevision = evaluateCompositeDeliveryManifest(unbound.manifest, {
    compiledPlan: twoTaskPlan, taskStates: unboundStates, requirementContract,
    journalEntries: journal.entries, revision: null
  });
  assert.notEqual(missingRevision.status, 'passed');
  assert.equal(missingRevision.reason, 'COMPOSITE_DELIVERY_REVISION_IDENTITY_MISSING');
  const conflicted = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: boundStates, requirementContract
  });
  const conflictEval = evaluateCompositeDeliveryManifest(conflicted.manifest, {
    compiledPlan: twoTaskPlan, taskStates: boundStates, requirementContract,
    journalEntries: journal.entries
  });
  assert.notEqual(conflictEval.status, 'passed');
  assert.equal(conflictEval.reason, 'COMPOSITE_DELIVERY_REVISION_CONFLICT');
  const skipped = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revisionApplicability: 'not_applicable'
  });
  assert.equal(skipped.status, 'passed');
});

test('a verified saved patch is not Studio delivery', () => {
  const patch = 'b'.repeat(64);
  const labStates = {
    'write-api': taskState('1'.repeat(64), patch, 'c'.repeat(64), 'abc123'),
    'write-ui': taskState('2'.repeat(64), patch, 'd'.repeat(64), 'abc123')
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: labStates, finalArtifactDigest: patch
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: labStates, revision: 'abc123',
    journalEntries: [
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: patch, artifactDigest: patch, deliveryDigest: patch, commitSha: 'abc123' } },
      { kind: 'tool', name: 'laboratory_verify', status: 'ok',
        output: {
          status: 'ok', artifactDigest: patch, patchSha256: patch, commitSha: 'abc123',
          verification: { status: 'accepted', independent: true, patchSha256: patch, commitSha: 'abc123' }
        } }
    ]
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.notEqual(evaluated.stages.delivery, 'passed');
  assert.notEqual(evaluated.stages.runnable, 'passed');
  const presented = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: labStates, revision: 'abc123',
    journalEntries: [
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok',
        output: { status: 'saved', sha256: patch, artifactDigest: patch, commitSha: 'abc123' } },
      { kind: 'tool', name: 'laboratory_verify', status: 'ok',
        output: {
          status: 'ok', artifactDigest: patch, patchSha256: patch, commitSha: 'abc123',
          verification: { status: 'accepted', independent: true, patchSha256: patch, commitSha: 'abc123' }
        } },
      { kind: 'tool', name: 'mission_laboratory_export', status: 'ok',
        output: { status: 'exported', sha256: patch, artifactDigest: patch, commitSha: 'abc123', revision: 'abc123' } },
      { kind: 'mission', name: 'studio.artifact_presented', status: 'completed',
        output: { status: 'presented', artifactDigest: patch, deliveryDigest: patch, revision: 'abc123', launch: true } }
    ]
  });
  assert.equal(presented.status, 'passed');
  assert.equal(presented.stages.delivery, 'passed');
});

test('laboratory verify and Studio export bind the same physical patch digest', async () => {
  const patch = 'b'.repeat(64);
  const journal = new RunJournal({
    runId: 'run-lab-delivery', projectId: 'project-composite', missionId: 'mission-composite'
  });
  for (const [taskId, requirementId, evaluator, resultDigest] of [
    ['write-api', 'api', 'c'.repeat(64), '1'.repeat(64)],
    ['write-ui', 'ui', 'd'.repeat(64), '2'.repeat(64)]
  ]) {
    await journal.append({
      kind: 'evidence', name: 'requirement', status: 'passed',
      input: {
        evidence: {
          schema: 'nyaninja/evidence/v1', evidenceId: 'ev_lab_' + taskId,
          runId: 'run-lab-delivery', projectId: 'project-composite', missionId: 'mission-composite',
          status: 'passed', kind: 'test', subject: { type: 'requirement', id: requirementId },
          digests: { source: requirementContract.sourceDigest, artifact: patch, evaluator },
          references: [
            { kind: 'mission_plan', id: twoTaskPlan.planDigest, digest: twoTaskPlan.planDigest },
            { kind: 'mission_task', id: taskId, digest: resultDigest }
          ]
        }
      },
      output: { status: 'passed' }
    });
  }
  const labStates = {
    'write-api': taskState('1'.repeat(64), patch, 'c'.repeat(64), 'abc123'),
    'write-ui': taskState('2'.repeat(64), patch, 'd'.repeat(64), 'abc123')
  };
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: labStates, requirementContract, finalArtifactDigest: patch
  });
  const unverified = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: labStates, requirementContract,
    journalEntries: journal.entries, currentSnapshotDigest: 'e'.repeat(64), revision: 'abc123'
  });
  assert.notEqual(unverified.status, 'passed');
  assert.equal(unverified.stages.executed, 'passed');
  assert.equal(unverified.stages.subtasks, 'passed');

  await journal.append({
    kind: 'tool', name: 'mission_laboratory_verify', status: 'ok',
    output: { verification: 'passed', patchSha256: patch, commitSha: 'abc123', revision: 'abc123' }
  });
  const verifiedOnly = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: labStates, requirementContract,
    journalEntries: journal.entries, currentSnapshotDigest: 'e'.repeat(64), revision: 'abc123'
  });
  assert.equal(verifiedOnly.status, 'not_run');
  assert.equal(verifiedOnly.reason, 'COMPOSITE_DELIVERY_RUNNABLE_ARTIFACT_UNVERIFIED');
  assert.equal(verifiedOnly.stages.independentVerification, 'not_run');
  assert.equal(verifiedOnly.stages.runnable, 'not_run');
  assert.equal(verifiedOnly.stages.delivery, 'not_run');

  await journal.append({
    kind: 'tool', name: 'mission_laboratory_export', status: 'ok',
    output: { status: 'exported', sha256: patch, commitSha: 'abc123', revision: 'abc123' }
  });
  const delivered = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: labStates, requirementContract,
    journalEntries: journal.entries, currentSnapshotDigest: 'e'.repeat(64), revision: 'abc123'
  });
  assert.equal(delivered.status, 'passed');
  assert.equal(delivered.finalArtifactDigest, patch);
  assert.deepEqual(delivered.stages, {
    executed: 'passed', subtasks: 'passed', integration: 'passed',
    runnable: 'passed', independentVerification: 'passed', delivery: 'passed'
  });
});

test('each delivery stage stays closed when its own receipt is absent', async () => {
  const journal = new RunJournal({
    runId: 'run-stage-absent', projectId: 'project-composite', missionId: 'mission-composite'
  });
  for (const [taskId, requirementId, evaluator, resultDigest] of [
    ['write-api', 'api', 'c'.repeat(64), '1'.repeat(64)],
    ['write-ui', 'ui', 'd'.repeat(64), '2'.repeat(64)]
  ]) {
    await journal.append({
      kind: 'evidence', name: 'requirement', status: 'passed',
      input: {
        evidence: {
          schema: 'nyaninja/evidence/v1', evidenceId: 'ev_absent_' + taskId,
          runId: 'run-stage-absent', projectId: 'project-composite', missionId: 'mission-composite',
          status: 'passed', kind: 'test', subject: { type: 'requirement', id: requirementId },
          digests: { source: requirementContract.sourceDigest, artifact: sharedArtifact, evaluator },
          references: [
            { kind: 'mission_plan', id: twoTaskPlan.planDigest, digest: twoTaskPlan.planDigest },
            { kind: 'mission_task', id: taskId, digest: resultDigest }
          ]
        }
      },
      output: { status: 'passed' }
    });
  }
  await journal.append({
    kind: 'tool', name: 'workspace_read_file', status: 'ok',
    output: { sha256: sharedArtifact, artifactDigest: sharedArtifact, revision: 'workspace' }
  });
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract
  });
  const missingRunnable = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revision: 'workspace'
  });
  assert.notEqual(missingRunnable.status, 'passed');
  assert.equal(missingRunnable.stages.runnable, 'not_run');

  await journal.append({
    kind: 'evidence', name: 'runnable', status: 'passed',
    input: { evidence: { status: 'passed', kind: 'build', subject: { type: 'artifact', id: sharedArtifact }, digests: { artifact: sharedArtifact }, revision: 'workspace' } },
    output: { status: 'passed', artifactDigest: sharedArtifact, revision: 'workspace' }
  });
  const missingIndependent = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revision: 'workspace'
  });
  assert.notEqual(missingIndependent.status, 'passed');
  assert.equal(missingIndependent.stages.independentVerification, 'not_run');

  await journal.append({
    kind: 'verification', name: 'independent.artifact', status: 'passed',
    output: { status: 'passed', artifactDigest: sharedArtifact, resultDigest: sharedArtifact, revision: 'workspace' }
  });
  const missingDelivery = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revision: 'workspace'
  });
  assert.notEqual(missingDelivery.status, 'passed');
  assert.equal(missingDelivery.stages.delivery, 'not_run');
});

test('receipts synthesized from task verification state do not pass delivery stages', () => {
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    revision: 'workspace',
    journalEntries: [
      { kind: 'tool', name: 'workspace_read_file', status: 'ok',
        output: { sha256: sharedArtifact, artifactDigest: sharedArtifact, revision: 'workspace' } },
      { kind: 'evidence', name: 'runnable', status: 'passed',
        input: { evidence: { status: 'passed', kind: 'runtime', synthesizedFromTaskState: true, subject: { type: 'artifact', id: sharedArtifact }, digests: { artifact: sharedArtifact } } },
        output: { status: 'passed', artifactDigest: sharedArtifact, revision: 'workspace', synthesizedFromTaskState: true } },
      { kind: 'verification', name: 'independent.artifact', status: 'passed',
        output: { status: 'passed', artifactDigest: sharedArtifact, resultDigest: sharedArtifact, revision: 'workspace', synthesizedFromTaskState: true } },
      { kind: 'mission', name: 'studio.artifact_presented', status: 'completed',
        output: { status: 'presented', artifactDigest: sharedArtifact, deliveryDigest: sharedArtifact, revision: 'workspace', inferredByChat: true } }
    ]
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.notEqual(evaluated.stages?.runnable, 'passed');
  assert.notEqual(evaluated.stages?.independentVerification, 'passed');
  assert.notEqual(evaluated.stages?.delivery, 'passed');
});
