import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { composeCompositeDeliveryManifest } from '../src/core/composite-delivery-manifest.mjs';
import { composeMissionDeliveryStatus, composeMissionOutcomeVerification, missionPlanLineage } from '../src/core/mission-outcome-verification.mjs';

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

const extendProfiles = [
  { id: 'workspace.write', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write' }
];

function extendPlan(tasks) {
  return compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      projectId: 'project-extend',
      missionId: 'mission-extend',
      maxParallelism: 1,
      tasks
    },
    capabilityProfiles: extendProfiles
  });
}

const firstWave = extendPlan([{
  id: 'write-api', goal: 'Write the API module',
  capability: { id: 'workspace.write', version: '1.0.0' }, risk: 'write',
  permissions: ['workspace.write'], dependsOn: [],
  context: { toolArguments: { path: 'api.mjs' } },
  resultSchema: 'nyaninja/mission-task-result/v1'
}]);

const extendedWave = extendPlan([
  {
    id: 'write-api', goal: 'Write the API module',
    capability: { id: 'workspace.write', version: '1.0.0' }, risk: 'write',
    permissions: ['workspace.write'], dependsOn: [],
    context: { toolArguments: { path: 'api.mjs' } },
    resultSchema: 'nyaninja/mission-task-result/v1'
  },
  {
    id: 'write-ui', goal: 'Write the UI module',
    capability: { id: 'workspace.write', version: '1.0.0' }, risk: 'write',
    permissions: ['workspace.write'], dependsOn: ['write-api'],
    context: { toolArguments: { path: 'ui.mjs' } },
    resultSchema: 'nyaninja/mission-task-result/v1'
  }
]);

function completedState(resultDigest, artifactDigest = resultDigest) {
  return {
    status: 'completed',
    result: { sha256: artifactDigest, artifactDigest },
    resultDigest,
    verification: { status: 'passed', evaluatorDigest: 'e'.repeat(64) }
  };
}

test('plan extension keeps required-task receipts from the previous plan digest', () => {
  const apiDigest = 'a'.repeat(64);
  const uiDigest = 'b'.repeat(64);
  const sharedArtifact = 'f'.repeat(64);
  const previous = composeCompositeDeliveryManifest({
    compiledPlan: firstWave,
    taskStates: { 'write-api': completedState(apiDigest, sharedArtifact) }
  });
  const current = composeCompositeDeliveryManifest({
    compiledPlan: extendedWave,
    taskStates: {
      'write-api': completedState(apiDigest, sharedArtifact),
      'write-ui': completedState(uiDigest, sharedArtifact)
    }
  });
  assert.equal(previous.ok, true);
  assert.equal(current.ok, true);
  const receipts = [
    {
      kind: 'mission', name: 'mission.task_completed', status: 'completed',
      projectId: 'project-extend', missionId: 'mission-extend',
      input: { taskId: 'write-api', planDigest: firstWave.planDigest },
      output: { verification: 'passed', resultDigest: apiDigest }
    },
    {
      kind: 'verification', name: 'independent.composite_delivery', status: 'passed',
      projectId: 'project-extend', missionId: 'mission-extend',
      input: { planDigest: firstWave.planDigest, requiredTaskIds: previous.manifest.requiredTaskIds },
      output: {
        status: 'passed', resultDigest: previous.manifest.digest,
        deliveryDigest: previous.manifest.finalArtifactDigest, manifest: previous.manifest
      }
    },
    {
      kind: 'mission', name: 'mission.task_completed', status: 'completed',
      projectId: 'project-extend', missionId: 'mission-extend',
      input: { taskId: 'write-ui', planDigest: extendedWave.planDigest },
      output: { verification: 'passed', resultDigest: uiDigest }
    },
    {
      kind: 'tool', name: 'project_build', status: 'ok',
      output: { status: 'passed', artifactDigest: sharedArtifact, deliveryDigest: sharedArtifact }
    },
    {
      kind: 'verification', name: 'independent.composite_delivery', status: 'passed',
      projectId: 'project-extend', missionId: 'mission-extend',
      input: { planDigest: extendedWave.planDigest, requiredTaskIds: current.manifest.requiredTaskIds },
      output: {
        status: 'passed', resultDigest: current.manifest.digest,
        deliveryDigest: current.manifest.finalArtifactDigest, manifest: current.manifest
      }
    }
  ];
  const outcome = composeMissionOutcomeVerification({
    receipts, executionStatus: 'completed', goal: 'Extend the committed plan',
    chainIntegrity: 'verified', projectId: 'project-extend', missionId: 'mission-extend',
    planDigest: extendedWave.planDigest, requiredTaskIds: current.manifest.requiredTaskIds,
    committedDelivery: true,
    planLineage: missionPlanLineage([{ type: 'mission.plan_extended',
      payload: { planDigest: extendedWave.planDigest, previousPlanDigest: firstWave.planDigest } }], extendedWave.planDigest)
  });
  const unproven = composeMissionOutcomeVerification({
    receipts, executionStatus: 'completed', goal: 'Extend the committed plan',
    chainIntegrity: 'verified', projectId: 'project-extend', missionId: 'mission-extend',
    planDigest: extendedWave.planDigest, requiredTaskIds: current.manifest.requiredTaskIds,
    committedDelivery: true
  });
  assert.equal(unproven.outcomeVerification, 'not_run');
  assert.ok(unproven.scopeConflicts.includes('plan'));
  assert.equal(outcome.scopeConflicts.includes('plan'), false);
  assert.equal(outcome.compositeDelivery, true);
  assert.equal(outcome.outcomeVerification, 'passed');
  assert.equal(outcome.resultDigest, sharedArtifact);
  assert.notEqual(outcome.resultDigest, current.manifest.digest);
});

test('missing revision identity cannot pass committed delivery when revision is required', () => {
  const digest = 'a'.repeat(64);
  const outcome = composeMissionOutcomeVerification({
    receipts: [
      {
        kind: 'mission', name: 'mission.task_completed', status: 'completed',
        projectId: 'project-repair', missionId: 'mission-repair',
        input: { taskId: 'write-api', planDigest: 'c'.repeat(64) },
        output: { verification: 'passed', resultDigest: digest }
      },
      {
        kind: 'tool', name: 'project_build', status: 'ok',
        output: { status: 'passed', artifactDigest: digest, deliveryDigest: digest }
      }
    ],
    executionStatus: 'completed',
    committedDelivery: true,
    chainIntegrity: 'verified',
    projectId: 'project-repair',
    missionId: 'mission-repair',
    planDigest: 'c'.repeat(64),
    requiredTaskIds: ['write-api'],
    revision: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    resultDigest: digest
  });
  assert.notEqual(outcome.outcomeVerification, 'passed');
  assert.ok(outcome.missingScopeIdentities.includes('revision'));
});

test('an integer workspace revision is required identity, not a silent match', () => {
  const digest = 'a'.repeat(64);
  const outcome = composeMissionOutcomeVerification({
    receipts: [
      {
        kind: 'mission', name: 'mission.task_completed', status: 'completed',
        projectId: 'project-repair', missionId: 'mission-repair',
        input: { taskId: 'write-api', planDigest: 'c'.repeat(64) },
        output: { verification: 'passed', resultDigest: digest }
      }
    ],
    executionStatus: 'completed',
    committedDelivery: true,
    chainIntegrity: 'verified',
    projectId: 'project-repair',
    missionId: 'mission-repair',
    planDigest: 'c'.repeat(64),
    requiredTaskIds: ['write-api'],
    revision: 7,
    resultDigest: digest
  });
  assert.equal(outcome.scope.revision, '7');
  assert.notEqual(outcome.outcomeVerification, 'passed');
  assert.ok(outcome.missingScopeIdentities.includes('revision'));
});

test('one passing patch check cannot hide another mandatory failed check', () => {
  const patch = 'b'.repeat(64);
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    receipts: [
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok', output: { status: 'saved', sha256: patch } },
      { kind: 'tool', name: 'mission_laboratory_verify', status: 'ok',
        output: { verification: 'failed', patchSha256: patch } },
      { kind: 'verification', name: 'independent.patch', status: 'passed',
        output: { status: 'passed', resultDigest: patch, patchSha256: patch } }
    ]
  });
  assert.equal(outcome.independentVerification, 'failed');
  assert.notEqual(outcome.outcomeVerification, 'passed');
});

test('an old verifier receipt cannot verify a changed saved patch', () => {
  const oldPatch = 'a'.repeat(64);
  const newPatch = 'b'.repeat(64);
  const outcome = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    receipts: [
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok', output: { status: 'saved', sha256: oldPatch } },
      { kind: 'tool', name: 'mission_laboratory_verify', status: 'ok',
        output: { verification: 'passed', patchSha256: oldPatch } },
      { kind: 'tool', name: 'product_source_save_patch', status: 'ok', output: { status: 'saved', sha256: newPatch } }
    ]
  });
  assert.equal(outcome.independentVerification, 'not_run');
  assert.equal(outcome.resultDigest, null);
});

test('a superseded plan cannot verify the current committed plan', () => {
  const apiDigest = 'a'.repeat(64);
  const previous = composeCompositeDeliveryManifest({
    compiledPlan: firstWave,
    taskStates: { 'write-api': completedState(apiDigest) }
  });
  const outcome = composeMissionOutcomeVerification({
    receipts: [
      {
        kind: 'mission', name: 'mission.task_completed', status: 'completed',
        projectId: 'project-extend', missionId: 'mission-extend',
        input: { taskId: 'write-api', planDigest: firstWave.planDigest },
        output: { verification: 'passed', resultDigest: apiDigest }
      },
      {
        kind: 'verification', name: 'independent.composite_delivery', status: 'passed',
        input: { planDigest: firstWave.planDigest },
        output: {
          status: 'passed', resultDigest: previous.manifest.digest,
          deliveryDigest: previous.manifest.digest, manifest: previous.manifest
        }
      }
    ],
    executionStatus: 'completed',
    chainIntegrity: 'verified',
    projectId: 'project-extend',
    missionId: 'mission-extend',
    planDigest: extendedWave.planDigest,
    requiredTaskIds: ['write-api', 'write-ui'],
    committedDelivery: true,
    planLineage: [firstWave.planDigest]
  });
  assert.equal(outcome.outcomeVerification, 'not_run');
  assert.notEqual(outcome.compositeDelivery, true);
});
