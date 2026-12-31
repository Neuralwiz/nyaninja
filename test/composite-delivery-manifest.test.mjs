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

function taskState(resultDigest, artifactDigest, evaluatorDigest) {
  return {
    status: 'completed',
    result: { artifactDigest, sha256: artifactDigest },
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
    output: { status: 'passed', artifactDigest }
  });
  await journal.append({
    kind: 'tool',
    name: 'project_build',
    status: 'ok',
    output: { status: 'passed', artifactDigest, deliveryDigest: artifactDigest }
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
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract, journalEntries: journal.entries
  });
  assert.equal(evaluated.status, 'passed');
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

test('missing revision identity cannot pass composite delivery when revision is required', async () => {
  const journal = new RunJournal({
    runId: 'run-composite-revision', projectId: 'project-composite', missionId: 'mission-composite'
  });
  for (const [taskId, requirementId, evaluator, resultDigest] of [
    ['write-api', 'api', 'c'.repeat(64), '1'.repeat(64)],
    ['write-ui', 'ui', 'd'.repeat(64), '2'.repeat(64)]
  ]) {
    await journal.append({
      kind: 'evidence', name: 'requirement', status: 'passed',
      input: {
        evidence: {
          schema: 'nyaninja/evidence/v1', evidenceId: 'ev_rev_' + taskId,
          runId: 'run-composite-revision', projectId: 'project-composite', missionId: 'mission-composite',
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
  const composed = composeCompositeDeliveryManifest({
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract
  });
  const evaluated = evaluateCompositeDeliveryManifest(composed.manifest, {
    compiledPlan: twoTaskPlan, taskStates: integratedTaskStates, requirementContract,
    journalEntries: journal.entries, revision: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
  });
  assert.notEqual(evaluated.status, 'passed');
  assert.equal(evaluated.reason, 'COMPOSITE_DELIVERY_REVISION_IDENTITY_MISSING');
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
