import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { createRepairVerificationOrchestrator, verifyMissionDeliveryEvidence } from '../src/core/repair-verification-orchestrator.mjs';

const digest = value => String(value).repeat(64).slice(0, 64);

function fixture({ revision = 12, status = 'awaiting_verification', buildResult = null, verifierResult = null,
  compiledPlan = null, lastAgentRun = null, missionEvents = [] } = {}) {
  const events = [];
  const checks = ['project_build', 'compiled_artifact_browser_run', 'independent_verifier']
    .map(id => ({ id, status: 'not_run' }));
  let mission = {
    projectId: 'project-1', missionId: 'mission-1', planDigest: 'd'.repeat(64),
    ...(compiledPlan ? { compiledPlan } : {}),
    ...(lastAgentRun ? { lastAgentRun } : {}),
    repairVerification: {
      actionDigest: digest('a'), capsuleSha256: digest('b'), sourceRevision: 12,
      attempt: 0, status, startedAt: null, checks
    }
  };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async listMissionEvents() { return structuredClone(missionEvents); },
    async getWorkspaceExecutionSnapshot() {
      return { revision, files: [{ path: 'index.html', sha256: digest('c'), version: 3 }] };
    },
    async appendMissionEvent(event) {
      events.push(structuredClone(event));
      const p = event.payload;
      if (event.type === 'mission.repair_verification_started') {
        mission.repairVerification = { ...mission.repairVerification, status: 'running',
          attempt: p.attempt, snapshotDigest: p.snapshotDigest, startedAt: new Date().toISOString(),
          checks: checks.map(check => ({ ...check, status: 'not_run' })) };
      } else if (event.type === 'mission.repair_check_recorded') {
        mission.repairVerification.checks = mission.repairVerification.checks.map(check =>
          check.id === p.checkId ? { ...check, status: p.status, ...p } : check);
      } else if (event.type === 'mission.repair_verification_completed') {
        mission.repairVerification = { ...mission.repairVerification, status: p.status,
          finalEvidenceDigest: p.evidenceDigest, completedAt: new Date().toISOString() };
      }
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const registry = {
    get(name) {
      if (name !== 'project_build') return null;
      return { name, availability: true, execute: async () => structuredClone(buildResult) };
    }
  };
  const verifier = async input => ({
    status: verifierResult ?? 'passed',
    resultDigest: input.resultDigest,
    evaluatorDigest: digest('e')
  });
  return { coordinator, registry, verifier, events, getMission: () => structuredClone(mission) };
}

const successfulBuild = {
  schema: 'nyaninja/project-build-result/v1',
  status: 'commands_passed', workspaceRevision: 12, workspaceIntegrityStatus: 'verified',
  artifactStatus: 'captured',
  artifactManifest: { workspaceRevision: 12, artifactDigest: digest('d') },
  browserStatus: 'inspected',
  browserEvidence: { artifactDigest: digest('d'), status: 'inspected', errorCount: 0, readyState: 'complete', screenshotCaptured: true, screenshotDigest: digest('f') }
};

function runnerEvidencePair({ jobId, runId, attemptId, taskId = 'repair-source',
  claimId = 'claim_0123456789abcdef', seq = 1, nonce = '7' } = {}) {
  const missionFence = { missionId: 'mission-1', runId, attemptId, generation: 3 };
  const planDigest = 'd'.repeat(64);
  const sourceCommitSha = 'c'.repeat(40);
  const payloadDigest = digest(nonce);
  const resultDigest = digest(nonce === '7' ? '8' : '9');
  const receiptDigest = digest(nonce === '7' ? 'a' : 'b');
  const artifactDigest = digest(nonce === '7' ? 'c' : 'd');
  const verification = {
    status: 'passed', verifierId: 'runner-verifier',
    evaluatorSha256: digest('5'), evidenceDigest: digest('6'), attestationRequired: false
  };
  const identity = {
    schema: 'nyaninja/runner-mission-evidence/v1',
    projectId: 'project-1', missionId: 'mission-1', runId, taskId, planDigest, claimId,
    runnerJobId: jobId, sourceCommitSha, payloadDigest, resultDigest, receiptDigest,
    artifactDigest, evaluatorId: 'node-test', evaluatorSha256: verification.evaluatorSha256,
    verifierId: verification.verifierId, evidenceDigest: verification.evidenceDigest,
    verificationStatus: verification.status, missionRunFence: missionFence,
    attestationRequired: false, verifierProfileDigest: null, implementationSha256: null,
    environmentSha256: null, challengeDigest: null, attestationDigest: null
  };
  const evidenceId = 'runner_ev_' + createHash('sha256').update(canonicalJson(identity)).digest('hex');
  return [
    {
      projectId: 'project-1', missionId: 'mission-1', seq, type: 'mission.runner_activity',
      payload: {
        jobId, state: 'completed', runId, missionFence, sourceCommitSha, payloadDigest, receiptDigest,
        missionTask: { taskId, planDigest, claimId }, verification
      }
    },
    {
      projectId: 'project-1', missionId: 'mission-1', seq: seq + 1, type: 'mission.task_activity',
      payload: {
        activity: 'task_completed', evidenceSchema: identity.schema, evidenceId,
        taskId, planDigest, claimId, runnerJobId: jobId, runId,
        sourceCommitSha, payloadDigest, resultDigest, receiptDigest, artifactDigest,
        missionRunFence: missionFence, verificationStatus: verification.status,
        verifierId: verification.verifierId, evaluatorId: identity.evaluatorId,
        evaluatorSha256: verification.evaluatorSha256, evidenceDigest: verification.evidenceDigest,
        attestationRequired: false
      }
    }
  ];
}

test('orchestrator builds and inspects the exact repair revision, then records an independent verifier pass', async () => {
  const f = fixture({ buildResult: successfulBuild });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });

  assert.equal(result.status, 'passed');
  assert.deepEqual(result.checks.map(check => check.status), ['passed', 'passed', 'passed']);
  assert.deepEqual(f.events.map(event => event.type), [
    'mission.repair_verification_started',
    'mission.repair_check_recorded',
    'mission.repair_check_recorded',
    'mission.repair_check_recorded',
    'mission.repair_verification_completed'
  ]);
  assert.equal(f.events.every(event => event.correlationId === 'mission-1'), true);
  assert.equal(f.events[0].payload.sourceRevision, 12);
  assert.equal(f.events[0].payload.snapshotDigest.length, 64);
  assert.equal(f.getMission().repairVerification.status, 'passed');
  assert.equal(result.delivery.schema, 'nyaninja/mission-delivery-evidence/v1');
  assert.equal(result.delivery.artifactDigest, digest('d'));
  assert.equal(result.delivery.browserEvidenceDigest.length, 64);
  assert.equal(result.delivery.browserScreenshotDigest, digest('f'));
  assert.equal(result.delivery.checks[1].screenshotDigest, digest('f'));
  assert.equal(result.deliveryDigest, result.finalEvidenceDigest);
  const completed = f.events.find(event => event.type === 'mission.repair_verification_completed');
  assert.equal(completed.payload.delivery.schema, 'nyaninja/mission-delivery-evidence/v1');
  assert.equal(completed.payload.deliveryDigest, result.deliveryDigest);
  const verifierCheck = result.checks[2];
  assert.equal(verifierCheck.artifactDigest, digest('d'));
  assert.equal(verifierCheck.verifierDigest, digest('e'));
  assert.equal(verifierCheck.verifierResultDigest.length, 64);
  const verifierEvent = f.events.find(event =>
    event.type === 'mission.repair_check_recorded' && event.payload.checkId === 'independent_verifier');
  assert.equal(verifierEvent.payload.artifactDigest, digest('d'));
  assert.equal(verifierEvent.payload.verifierDigest, digest('e'));
  assert.equal(verifierEvent.payload.verifierResultDigest, verifierCheck.verifierResultDigest);
});

test('orchestrator never verifies a different workspace revision', async () => {
  const f = fixture({ revision: 13, buildResult: successfulBuild });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks.every(check => check.reason === 'REPAIR_SOURCE_REVISION_CHANGED'), true);
  assert.equal(f.events.some(event => event.type === 'mission.repair_check_recorded' && event.payload.status === 'passed'), false);
});

test('orchestrator leaves independent verification not_run when no separately bound verifier exists', async () => {
  const f = fixture({ buildResult: successfulBuild });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'not_run');
  assert.equal(result.checks[2].status, 'not_run');
});

test('orchestrator does not claim a pass when the build or artifact browser inspection is inconclusive', async () => {
  const f = fixture({ buildResult: { ...successfulBuild, workspaceIntegrityStatus: 'unknown', browserStatus: 'inconclusive' } });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks[0].status, 'unknown');
  assert.equal(result.checks[1].status, 'unknown');
  assert.equal(result.checks[2].status, 'not_run');
});

test('orchestrator durably records unknown when the workspace snapshot cannot be read', async () => {
  const f = fixture({ buildResult: successfulBuild });
  f.coordinator.getWorkspaceExecutionSnapshot = async () => { throw new Error('WORKSPACE_SNAPSHOT_UNAVAILABLE'); };
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks.length, 3);
  assert.equal(f.events.at(-1).type, 'mission.repair_verification_completed');
  assert.equal(f.events.at(-1).payload.status, 'unknown');
  assert.equal(result.delivery.schema, 'nyaninja/mission-delivery-evidence/v1');
  assert.equal(result.delivery.runnerEvidenceStatus, 'unknown');
  assert.equal(result.delivery.status, 'unknown');
  assert.equal(result.deliveryDigest, f.events.at(-1).payload.deliveryDigest);
  assert.equal(verifyMissionDeliveryEvidence(result.delivery, result.deliveryDigest).status, 'unknown');
});

test('orchestrator does not rerun an active verification attempt', async () => {
  const f = fixture({ status: 'running', buildResult: successfulBuild });
  f.coordinator.getMission = async () => ({
    projectId: 'project-1', missionId: 'mission-1',
    repairVerification: { ...f.getMission().repairVerification, status: 'running',
      attempt: 1, startedAt: new Date().toISOString() }
  });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'running');
  assert.equal(result.skipped, true);
  assert.equal(f.events.length, 0);
});


test('orchestrator refuses artifact verification when the captured artifact digest is malformed', async () => {
  const f = fixture({ buildResult: {
    ...successfulBuild,
    artifactManifest: { ...successfulBuild.artifactManifest, artifactDigest: 'not-a-sha256' },
    browserEvidence: { ...successfulBuild.browserEvidence, artifactDigest: 'not-a-sha256' }
  } });
  let verifierCalls = 0;
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry,
    verifier: async input => { verifierCalls += 1; return f.verifier(input); },
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks[0].status, 'unknown');
  assert.equal(result.checks[1].status, 'unknown');
  assert.equal(result.checks[2].status, 'not_run');
  assert.equal(verifierCalls, 0);
});

test('orchestrator refuses browser evidence without a completed zero-error screenshot of the exact artifact', async () => {
  const f = fixture({ buildResult: {
    ...successfulBuild,
    browserEvidence: { ...successfulBuild.browserEvidence, screenshotCaptured: false }
  } });
  let verifierCalls = 0;
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry,
    verifier: async input => { verifierCalls += 1; return f.verifier(input); },
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks[0].status, 'passed');
  assert.equal(result.checks[1].status, 'unknown');
  assert.equal(result.checks[2].status, 'not_run');
  assert.equal(verifierCalls, 0);
});


test('independent verifier receives a digest bound to both build and browser evidence', async () => {
  const f = fixture({ buildResult: successfulBuild });
  let verifierInput = null;
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry,
    verifier: async input => {
      verifierInput = structuredClone(input);
      return f.verifier(input);
    },
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'passed');
  assert.deepEqual(verifierInput.result, {
    build: {
      schema: successfulBuild.schema,
      mode: null,
      status: successfulBuild.status,
      workspaceRevision: 12,
      workspaceIntegrityStatus: 'verified',
      artifactStatus: 'captured',
      artifactDigest: digest('d'),
      artifactWorkspaceRevision: 12,
      browserStatus: 'inspected',
      browserArtifactDigest: digest('d'),
      browserErrorCount: 0,
      browserScreenshotDigest: digest('f'),
      reason: null
    },
    browser: successfulBuild.browserEvidence
  });
  assert.equal(verifierInput.resultDigest, result.checks[2].verifierResultDigest);
  assert.equal(result.checks[2].verifierDigest, digest('e'));
});

test('independent verifier cannot pass without a valid verifier implementation digest', async () => {
  const f = fixture({ buildResult: successfulBuild });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry,
    verifier: async input => ({ status: 'passed', resultDigest: input.resultDigest }),
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks[2].status, 'unknown');
  assert.equal(result.checks[2].reason, 'INDEPENDENT_VERIFIER_NOT_PROVEN');
});


test('persisted Mission delivery receipt can be independently revalidated', async () => {
  const f = fixture({ buildResult: successfulBuild });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.deepEqual(verifyMissionDeliveryEvidence(result.delivery, result.deliveryDigest, {
    projectId: 'project-1', missionId: 'mission-1', sourceRevision: 12
  }), { status: 'passed', valid: true, reason: null });
});

test('delivery integrity verifier rejects altered evidence and cross-artifact browser proof', async () => {
  const f = fixture({ buildResult: successfulBuild });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  const tampered = structuredClone(result.delivery);
  tampered.checks[1].artifactDigest = digest('x');
  assert.equal(verifyMissionDeliveryEvidence(tampered, result.deliveryDigest).reason,
    'MISSION_DELIVERY_DIGEST_MISMATCH');
  const forged = structuredClone(result.delivery);
  forged.checks[1].artifactDigest = digest('x');
  const { createHash } = await import('node:crypto');
  const { canonicalJson } = await import('../src/core/journal.mjs');
  const forgedDigest = createHash('sha256').update(canonicalJson(forged)).digest('hex');
  assert.equal(verifyMissionDeliveryEvidence(forged, forgedDigest).reason,
    'MISSION_DELIVERY_BROWSER_ARTIFACT_BINDING_INVALID');
});

test('delivery integrity verifier rejects missing, duplicate, or wrong-revision checks', async () => {
  const delivery = {
    schema: 'nyaninja/mission-delivery-evidence/v1',
    projectId: 'project-1', missionId: 'mission-1',
    actionDigest: digest('a'), capsuleSha256: digest('b'), snapshotDigest: digest('c'),
    sourceRevision: 12, attempt: 1, runnerEvidenceStatus: 'not_run', runnerEvidence: [], status: 'not_run',
    checks: [
      { id: 'project_build', status: 'not_run' },
      { id: 'project_build', status: 'not_run' },
      { id: 'independent_verifier', status: 'not_run' }
    ]
  };
  const { createHash } = await import('node:crypto');
  const { canonicalJson } = await import('../src/core/journal.mjs');
  const receiptDigest = createHash('sha256').update(canonicalJson(delivery)).digest('hex');
  assert.equal(verifyMissionDeliveryEvidence(delivery, receiptDigest).reason,
    'MISSION_DELIVERY_CHECK_INVALID');
  assert.equal(verifyMissionDeliveryEvidence(delivery, receiptDigest, { sourceRevision: 13 }).reason,
    'MISSION_DELIVERY_SOURCE_REVISION_MISMATCH');
});


test('delivery cannot be green when a Runner activity has no matching durable settlement', async () => {
  const f = fixture({ buildResult: successfulBuild });
  f.coordinator.listMissionEvents = async () => [{
    projectId: 'project-1', missionId: 'mission-1', seq: 4,
    type: 'mission.runner_activity',
    payload: {
      jobId: 'a'.repeat(32), state: 'completed',
      missionTask: { taskId: 'repair-source', planDigest: 'd'.repeat(64), claimId: 'claim_0123456789abcdef' }
    }
  }];
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.verificationStatus, 'passed');
  assert.equal(result.deliveryStatus, 'unknown');
  assert.equal(result.delivery.runnerEvidenceStatus, 'unknown');
  assert.equal(verifyMissionDeliveryEvidence(result.delivery, result.deliveryDigest).valid, false);
});

test('Runner delivery evidence requires a run-bound fence and strictly ordered journal sequences', async () => {
  const cases = [
    { name: 'fence run ID differs from runner run ID', fenceRunId: 'another-run' },
    { name: 'fence attempt ID is empty', attemptId: '' },
    { name: 'runner activity sequence is missing', runnerSeq: null },
    { name: 'settlement does not follow runner activity', settlementSeq: 4 }
  ];
  for (const scenario of cases) {
    const f = fixture({ buildResult: successfulBuild });
    const missionFence = {
      missionId: 'mission-1',
      runId: scenario.fenceRunId ?? 'chat-run-1',
      attemptId: scenario.attemptId ?? 'attempt-1',
      generation: 3
    };
    const runnerSeq = scenario.runnerSeq === null ? undefined : (scenario.runnerSeq ?? 4);
    const settlementSeq = scenario.settlementSeq ?? 5;
    const jobId = 'a'.repeat(32);
    const receiptDigest = digest('r');
    const resultDigest = digest('s');
    const verification = {
      status: 'passed',
      verifierId: 'runner-verifier',
      evaluatorSha256: digest('e'),
      evidenceDigest: digest('v')
    };
    f.coordinator.listMissionEvents = async () => [
      {
        projectId: 'project-1', missionId: 'mission-1',
        ...(runnerSeq === undefined ? {} : { seq: runnerSeq }),
        type: 'mission.runner_activity',
        payload: {
          jobId, state: 'completed', runId: 'chat-run-1',
          missionFence, sourceCommitSha: 'c'.repeat(40),
          payloadDigest: digest('p'), receiptDigest,
          missionTask: {
            taskId: 'repair-source', planDigest: 'd'.repeat(64),
            claimId: 'claim_0123456789abcdef'
          },
          verification
        }
      },
      {
        projectId: 'project-1', missionId: 'mission-1', seq: settlementSeq,
        type: 'mission.task_activity',
        payload: {
          activity: 'task_completed', runnerJobId: jobId, receiptDigest,
          taskId: 'repair-source', planDigest: 'd'.repeat(64),
          claimId: 'claim_0123456789abcdef', missionRunFence: missionFence,
          verificationStatus: 'passed', verifierId: 'runner-verifier',
          evaluatorSha256: digest('e'), evidenceDigest: digest('v'),
          resultDigest, artifactDigest: digest('d')
        }
      }
    ];
    const result = await createRepairVerificationOrchestrator({
      coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
      verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
    }).run({ projectId: 'project-1', missionId: 'mission-1' });
    assert.equal(result.delivery.runnerEvidenceStatus, 'unknown', scenario.name);
    assert.equal(result.delivery.status, 'unknown', scenario.name);
    assert.equal(verifyMissionDeliveryEvidence(result.delivery, result.deliveryDigest).valid, false, scenario.name);
  }
});

test('repair verification refuses to start when the owning Mission execution fence is stale', async () => {
  const f = fixture({ buildResult: successfulBuild });
  let missionReads = 0;
  let buildCalls = 0;
  const getMission = f.coordinator.getMission;
  f.coordinator.getMission = async (...args) => {
    missionReads++;
    return getMission(...args);
  };
  const getTool = f.registry.get;
  f.registry.get = name => {
    const tool = getTool(name);
    if (!tool) return tool;
    return { ...tool, execute: async (...args) => { buildCalls++; return tool.execute(...args); } };
  };
  const orchestrator = createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' },
    assertExecutionFence: async () => { throw new Error('MISSION_RUN_FENCE_STALE'); }
  });
  await assert.rejects(
    orchestrator.run({ projectId: 'project-1', missionId: 'mission-1' }),
    /MISSION_RUN_FENCE_STALE/
  );
  assert.equal(missionReads, 0);
  assert.equal(buildCalls, 0);
  assert.equal(f.events.length, 0);
});



test('a planned Runner task with no current-run receipt cannot be marked not_run or passed', async () => {
  const f = fixture({
    buildResult: successfulBuild,
    compiledPlan: { tasks: [{ id: 'repair-source', capability: { id: 'runner.code' } }] },
    lastAgentRun: { runId: 'current-run', attemptId: 'current-attempt', status: 'running' }
  });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.delivery.runnerEvidenceStatus, 'unknown');
  assert.equal(result.delivery.runnerEvidenceReason, 'MISSION_RUNNER_EVIDENCE_MISSING');
  assert.equal(result.delivery.status, 'unknown');
  assert.equal(result.verificationStatus, 'passed');
  assert.equal(result.status, 'unknown');
});

test('Runner evidence from an earlier Mission run cannot satisfy the current planned task', async () => {
  const events = runnerEvidencePair({
    jobId: 'a'.repeat(32), runId: 'old-run', attemptId: 'old-attempt', seq: 10
  });
  const f = fixture({
    buildResult: successfulBuild, missionEvents: events,
    compiledPlan: { tasks: [{ id: 'repair-source', capability: { id: 'runner.code' } }] },
    lastAgentRun: { runId: 'current-run', attemptId: 'current-attempt', status: 'running' }
  });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.delivery.runnerEvidenceStatus, 'unknown');
  assert.equal(result.delivery.runnerEvidenceReason, 'MISSION_RUNNER_EVIDENCE_MISSING');
  assert.equal(result.delivery.status, 'unknown');
});

test('duplicate Runner jobs cannot provide multiple proofs for one planned Mission task', async () => {
  const events = [
    ...runnerEvidencePair({
      jobId: 'a'.repeat(32), runId: 'current-run', attemptId: 'current-attempt',
      claimId: 'claim_0123456789abcdef', seq: 10, nonce: '7'
    }),
    ...runnerEvidencePair({
      jobId: 'b'.repeat(32), runId: 'current-run', attemptId: 'current-attempt',
      claimId: 'claim_abcdef0123456789', seq: 12, nonce: '8'
    })
  ];
  const f = fixture({
    buildResult: successfulBuild, missionEvents: events,
    compiledPlan: { tasks: [{ id: 'repair-source', capability: { id: 'runner.code' } }] },
    lastAgentRun: { runId: 'current-run', attemptId: 'current-attempt', status: 'running' }
  });
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.delivery.runnerEvidenceStatus, 'unknown');
  assert.equal(result.delivery.runnerEvidenceReason, 'MISSION_RUNNER_TASK_COVERAGE_DUPLICATE');
  assert.equal(result.delivery.runnerEvidence.length, 2);
  assert.equal(result.delivery.status, 'unknown');
});

test('delivery is verified only when Runner activity and Mission settlement are durably paired in sequence', async () => {
  const jobId = 'a'.repeat(32);
  const runId = 'delivery-run-1';
  const attemptId = 'attempt-1';
  const missionFence = { missionId: 'mission-1', runId, attemptId, generation: 3 };
  const taskId = 'repair-source';
  const planDigest = 'd'.repeat(64);
  const f = fixture({
    buildResult: successfulBuild,
    compiledPlan: { tasks: [{ id: taskId, capability: { id: 'runner.code' } }] },
    lastAgentRun: { runId, attemptId, status: 'running' }
  });
  const claimId = 'claim_0123456789abcdef';
  const sourceCommitSha = 'c'.repeat(40);
  const payloadDigest = digest('1');
  const resultDigest = digest('2');
  const receiptDigest = digest('3');
  const runnerArtifactDigest = digest('4');
  const verification = {
    status: 'passed', verifierId: 'runner-verifier',
    evaluatorSha256: digest('5'), evidenceDigest: digest('6'), attestationRequired: false
  };
  const identity = {
    schema: 'nyaninja/runner-mission-evidence/v1',
    projectId: 'project-1', missionId: 'mission-1', runId, taskId, planDigest, claimId,
    runnerJobId: jobId, sourceCommitSha, payloadDigest, resultDigest, receiptDigest,
    artifactDigest: runnerArtifactDigest, evaluatorId: 'node-test',
    evaluatorSha256: verification.evaluatorSha256, verifierId: verification.verifierId,
    evidenceDigest: verification.evidenceDigest, verificationStatus: verification.status,
    missionRunFence: missionFence, attestationRequired: false,
    verifierProfileDigest: null, implementationSha256: null, environmentSha256: null,
    challengeDigest: null, attestationDigest: null
  };
  const evidenceId = 'runner_ev_' + createHash('sha256').update(canonicalJson(identity)).digest('hex');
  f.coordinator.listMissionEvents = async () => [
    {
      projectId: 'project-1', missionId: 'mission-1', seq: 10, type: 'mission.runner_activity',
      payload: {
        jobId, state: 'completed', runId, missionFence, sourceCommitSha, payloadDigest, receiptDigest,
        missionTask: { taskId, planDigest, claimId }, verification
      }
    },
    {
      projectId: 'project-1', missionId: 'mission-1', seq: 11, type: 'mission.task_activity',
      payload: {
        activity: 'task_completed', evidenceSchema: identity.schema, evidenceId,
        taskId, planDigest, claimId, runnerJobId: jobId, runId,
        sourceCommitSha, payloadDigest, resultDigest, receiptDigest,
        artifactDigest: runnerArtifactDigest, missionRunFence: missionFence,
        verificationStatus: verification.status, verifierId: verification.verifierId,
        evaluatorId: identity.evaluatorId, evaluatorSha256: verification.evaluatorSha256,
        evidenceDigest: verification.evidenceDigest, attestationRequired: false
      }
    }
  ];
  const result = await createRepairVerificationOrchestrator({
    coordinator: f.coordinator, registry: f.registry, verifier: f.verifier,
    verifierBinding: { capabilityId: 'project.build', capabilityVersion: '1', toolName: 'readonly_build_auditor' }
  }).run({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'passed', JSON.stringify(result.checks));
  assert.equal(result.deliveryStatus, 'passed', JSON.stringify(result.delivery));
  assert.equal(result.delivery.runnerEvidenceStatus, 'verified');
  assert.equal(result.delivery.runnerEvidence.length, 1);
  assert.deepEqual(verifyMissionDeliveryEvidence(result.delivery, result.deliveryDigest, {
    projectId: 'project-1', missionId: 'mission-1', sourceRevision: 12
  }), { status: 'passed', valid: true, reason: null });
});

