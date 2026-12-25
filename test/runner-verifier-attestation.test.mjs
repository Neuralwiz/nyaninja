import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { buildRunnerMissionTaskSettlementEvent, createRunnerBridge, memoryRunnerStore, projectRunnerJobToMissionTaskState } from '../src/runner/runner-bridge.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const signingKey = Buffer.alloc(32, 7);
const nowIso = '2026-12-15T13:05:00.000Z';
const missionTask = {
  taskId: 'repair-source', planDigest: digest('compiled-plan'),
  claimId: 'claim_0123456789abcdef'
};
const missionFence = { missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 3 };
const jobInput = {
  runId: 'run-1', projectId: 'a'.repeat(32), missionId: 'mission-1',
  idempotencyKey: 'runner-verifier-attestation-test',
  missionTask,
  source: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) },
  task: {
    kind: 'source-repair', instructions: 'Repair the bounded source defect.',
    allowedWritePaths: ['src/repair']
  },
  evaluator: {
    id: 'node-test-v1', sha256: digest('pinned-evaluator'),
    argv: ['node', '--test', 'test/repair.test.mjs']
  },
  workspaceSnapshot: {
    snapshotId: 'b'.repeat(32), revision: 3, manifestSha256: digest('workspace-snapshot')
  }
};

function setup() {
  const keys = generateKeyPairSync('ed25519');
  const publicKeySpkiBase64 = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const profile = {
    publicKeySpkiBase64,
    implementationSha256: digest('verifier-implementation-v1'),
    environmentSha256: digest('verifier-container-image-v1')
  };
  let clock = Date.parse(nowIso);
  const now = () => new Date(clock);
  const bridge = createRunnerBridge({
    store: memoryRunnerStore(), signingKey, now,
    requireVerifierExecutionAttestation: true,
    verifierExecutionProfiles: { 'verifier-prod-1': profile }
  });
  return { bridge, privateKey: keys.privateKey, profile, advance: ms => { clock += ms; } };
}

async function reachVerification(bridge) {
  const { job } = await bridge.enqueue(jobInput, missionFence);
  const claim = await bridge.claimNext({ runnerId: 'runner-1' });
  const result = {
    status: 'completed', executed: true,
    sourceCommitSha: job.source.commitSha,
    evaluatorSha256: job.evaluator.sha256,
    workspaceSnapshotDigest: job.workspaceSnapshot.manifestSha256,
    argv: [...job.evaluator.argv], exitCode: 0,
    startedAt: '2026-12-15T13:00:00.000Z', finishedAt: '2026-12-15T13:01:00.000Z',
    artifactDigest: digest('candidate-artifact'), logsDigest: digest('runner-logs')
  };
  await bridge.submitResult({
    jobId: job.jobId, runnerId: 'runner-1', leaseToken: claim.capability.token, result
  });
  const verifying = await bridge.beginVerification({ jobId: job.jobId, verifierId: 'verifier-prod-1' });
  return { job, verifying, artifactDigest: result.artifactDigest };
}

function makeAttestation({ job, verifying, artifactDigest, evidenceDigest, profile, privateKey, overrides = {} }) {
  const payload = {
    schema: 'nyaninja/verifier-execution-attestation/v1',
    verifierId: 'verifier-prod-1',
    challenge: verifying.verification.challenge,
    jobId: job.jobId,
    projectId: job.projectId,
    missionId: job.missionId,
    runId: job.runId,
    attemptId: job.missionFence.attemptId,
    generation: job.missionFence.generation,
    taskId: job.missionTask.taskId,
    planDigest: job.missionTask.planDigest,
    claimId: job.missionTask.claimId,
    artifactDigest,
    resultDigest: job.runnerReceipt?.resultDigest ?? verifying.runnerReceipt?.resultDigest,
    evaluatorSha256: job.evaluator.sha256,
    evidenceDigest,
    implementationSha256: profile.implementationSha256,
    environmentSha256: profile.environmentSha256,
    issuedAt: nowIso,
    ...overrides
  };
  const signature = sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('base64url');
  return { ...payload, signature };
}

test('Mission verification requires a configured execution profile and a signed challenge-bound attestation', async () => {
  const { bridge, privateKey, profile } = setup();
  const { job, verifying, artifactDigest } = await reachVerification(bridge);
  const retry = await bridge.beginVerification({ jobId: job.jobId, verifierId: 'verifier-prod-1' });
  assert.equal(retry.verification.challenge, verifying.verification.challenge);
  const evidenceDigest = digest('independent-verification-evidence');
  const attestation = makeAttestation({
    job, verifying, artifactDigest, evidenceDigest, profile, privateKey
  });
  const completed = await bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest, attestation
  });
  assert.equal(completed.state, 'completed');
  assert.equal(completed.verification.implementationSha256, profile.implementationSha256);
  assert.equal(completed.verification.environmentSha256, profile.environmentSha256);
  assert.match(completed.verification.verifierProfileDigest, /^[a-f0-9]{64}$/);
  assert.match(completed.verification.attestationDigest, /^[a-f0-9]{64}$/);
  assert.match(completed.verification.challengeDigest, /^[a-f0-9]{64}$/);
  const projectionJob = {
    ...completed,
    resultDigest: completed.runnerReceipt.resultDigest,
    receiptDigest: digest(canonicalJson(completed.runnerReceipt)),
    artifactDigest: completed.runnerResult.artifactDigest
  };
  const projected = projectRunnerJobToMissionTaskState(projectionJob);
  assert.equal(projected.verification.status, 'not_run');
  assert.equal(projected.verification.reason, 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION');
  assert.equal(projected.verification.attestationRequired, true);
  assert.equal(projected.verification.attestationDigest, completed.verification.attestationDigest);
  const { verifierProfileDigest, ...partialVerification } = completed.verification;
  assert.equal(projectRunnerJobToMissionTaskState({
    ...projectionJob, verification: { ...partialVerification, verifierProfileDigest: undefined }
  }).status, 'unknown');
  const settlement = buildRunnerMissionTaskSettlementEvent({
    job: projectionJob, link: missionTask, state: projected,
    taskState: { ...projected, claimId: missionTask.claimId }
  });
  assert.equal(settlement.payload.attestationRequired, true);
  assert.equal(settlement.payload.attestationDigest, completed.verification.attestationDigest);
  assert.equal(settlement.payload.environmentSha256, profile.environmentSha256);
});

test('Mission verification rejects a forged environment digest and a replayed challenge', async () => {
  const { bridge, privateKey, profile } = setup();
  const { job, verifying, artifactDigest } = await reachVerification(bridge);
  const evidenceDigest = digest('independent-verification-evidence');
  const forged = makeAttestation({
    job, verifying, artifactDigest, evidenceDigest, profile, privateKey,
    overrides: { environmentSha256: digest('untrusted-runtime') }
  });
  await assert.rejects(() => bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest, attestation: forged
  }), /RUNNER_VERIFIER_ATTESTATION_BINDING_INVALID/);
  const valid = makeAttestation({
    job, verifying, artifactDigest, evidenceDigest, profile, privateKey
  });
  const done = await bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest, attestation: valid
  });
  assert.equal(done.state, 'completed');
  await assert.rejects(() => bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest, attestation: valid
  }), /RUNNER_VERIFIER_DENIED/);
});

test('Mission verification fails closed without an execution profile or valid signature', async () => {
  const keys = generateKeyPairSync('ed25519');
  const profile = {
    publicKeySpkiBase64: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    implementationSha256: digest('verifier-implementation'),
    environmentSha256: digest('verifier-environment')
  };
  const bridge = createRunnerBridge({
    store: memoryRunnerStore(), signingKey, now: () => new Date(nowIso),
    requireVerifierExecutionAttestation: true,
    verifierExecutionProfiles: { 'verifier-prod-1': profile }
  });
  const { job, verifying, artifactDigest } = await reachVerification(bridge);
  const evidenceDigest = digest('independent-evidence');
  const wrongKey = generateKeyPairSync('ed25519');
  const forged = makeAttestation({
    job, verifying, artifactDigest, evidenceDigest, profile, privateKey: wrongKey.privateKey
  });
  await assert.rejects(() => bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest, attestation: forged
  }), /RUNNER_VERIFIER_ATTESTATION_SIGNATURE_INVALID/);
  assert.throws(() => createRunnerBridge({
    store: memoryRunnerStore(), signingKey,
    requireVerifierExecutionAttestation: true
  }), /RUNNER_VERIFIER_EXECUTION_PROFILES_REQUIRED/);
});

test('non-Mission Runner jobs retain their legacy verifier contract until the attestation rollout is enabled for them', async () => {
  const verifierKeys = generateKeyPairSync('ed25519');
  const bridge = createRunnerBridge({
    store: memoryRunnerStore(), signingKey, now: () => new Date(nowIso),
    requireVerifierExecutionAttestation: true,
    verifierExecutionProfiles: {
      'verifier-prod-1': {
        publicKeySpkiBase64: verifierKeys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        implementationSha256: digest('verifier-implementation'),
        environmentSha256: digest('verifier-environment')
      }
    }
  });
  const input = { ...jobInput, missionTask: undefined };
  const { job } = await bridge.enqueue(input);
  const claim = await bridge.claimNext({ runnerId: 'runner-1' });
  await bridge.submitResult({
    jobId: job.jobId, runnerId: 'runner-1', leaseToken: claim.capability.token,
    result: {
      status: 'completed', executed: true, sourceCommitSha: job.source.commitSha,
      evaluatorSha256: job.evaluator.sha256, workspaceSnapshotDigest: job.workspaceSnapshot.manifestSha256,
      argv: [...job.evaluator.argv], exitCode: 0, startedAt: nowIso, finishedAt: nowIso,
      artifactDigest: digest('artifact'), logsDigest: digest('logs')
    }
  });
  await bridge.beginVerification({ jobId: job.jobId, verifierId: 'legacy-verifier' });
  const done = await bridge.completeVerification({
    jobId: job.jobId, verifierId: 'legacy-verifier', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest: digest('legacy-evidence')
  });
  assert.equal(done.state, 'completed');
});


test('Mission verification refuses an identity without an operator-pinned execution profile', async () => {
  const { bridge } = setup();
  const { job } = await bridge.enqueue(jobInput, missionFence);
  const claim = await bridge.claimNext({ runnerId: 'runner-1' });
  await bridge.submitResult({
    jobId: job.jobId, runnerId: 'runner-1', leaseToken: claim.capability.token,
    result: {
      status: 'completed', executed: true, sourceCommitSha: job.source.commitSha,
      evaluatorSha256: job.evaluator.sha256, workspaceSnapshotDigest: job.workspaceSnapshot.manifestSha256,
      argv: [...job.evaluator.argv], exitCode: 0,
      startedAt: '2026-12-15T13:00:00.000Z', finishedAt: '2026-12-15T13:01:00.000Z',
      artifactDigest: digest('candidate'), logsDigest: digest('logs')
    }
  });
  await assert.rejects(() => bridge.beginVerification({
    jobId: job.jobId, verifierId: 'unconfigured-verifier'
  }), /RUNNER_VERIFIER_EXECUTION_PROFILE_NOT_CONFIGURED/);
});


test('verifier challenge expires even when the verifier signs a fresh timestamp later', async () => {
  const { bridge, privateKey, profile, advance } = setup();
  const { job, verifying, artifactDigest } = await reachVerification(bridge);
  advance(11 * 60_000);
  const evidenceDigest = digest('late-verification');
  const lateIssuedAt = new Date(Date.parse(nowIso) + 11 * 60_000).toISOString();
  const expiredAttestation = makeAttestation({
    job, verifying, artifactDigest, evidenceDigest, profile, privateKey,
    overrides: { issuedAt: lateIssuedAt }
  });
  await assert.rejects(() => bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest,
    attestation: expiredAttestation
  }), /RUNNER_VERIFIER_ATTESTATION_BINDING_INVALID/);
  const refreshed = await bridge.beginVerification({ jobId: job.jobId, verifierId: 'verifier-prod-1' });
  assert.notEqual(refreshed.verification.challenge, verifying.verification.challenge);
  const freshAttestation = makeAttestation({
    job, verifying: refreshed, artifactDigest, evidenceDigest, profile, privateKey,
    overrides: { issuedAt: lateIssuedAt }
  });
  const completed = await bridge.completeVerification({
    jobId: job.jobId, verifierId: 'verifier-prod-1', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest, artifactDigest,
    attestation: freshAttestation
  });
  assert.equal(completed.state, 'completed');
});
