import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { WRITE_POLICY_SCHEMA, authorizeWrite } from '../policy/write-scope.mjs';

export const RUNNER_JOB_SCHEMA = 'nyaninja/runner-job/v1';
export const RUNNER_RECEIPT_SCHEMA = 'nyaninja/runner-receipt/v1';
export const RUNNER_STATES = Object.freeze([
  'queued', 'running', 'result_submitted', 'verifying',
  'completed', 'failed', 'needs_reconciliation', 'cancelled'
]);
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40,64}$/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest('hex');
const clone = value => structuredClone(value);
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

function normalizeVerifierExecutionProfiles(input) {
  if (input == null) return new Map();
  if (!isRecord(input) || Object.keys(input).length > 32) fail('RUNNER_VERIFIER_EXECUTION_PROFILES_INVALID');
  const profiles = new Map();
  for (const [verifierId, profile] of Object.entries(input)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(verifierId) ||
        !isRecord(profile) ||
        typeof profile.publicKeySpkiBase64 !== 'string' ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(profile.publicKeySpkiBase64) ||
        typeof profile.implementationSha256 !== 'string' || !DIGEST.test(profile.implementationSha256) ||
        typeof profile.environmentSha256 !== 'string' || !DIGEST.test(profile.environmentSha256)) {
      fail('RUNNER_VERIFIER_EXECUTION_PROFILE_INVALID');
    }
    const keyBytes = Buffer.from(profile.publicKeySpkiBase64, 'base64');
    if (!keyBytes.length || keyBytes.toString('base64') !== profile.publicKeySpkiBase64) {
      fail('RUNNER_VERIFIER_EXECUTION_PROFILE_KEY_INVALID');
    }
    let publicKey;
    try { publicKey = createPublicKey({ key: keyBytes, format: 'der', type: 'spki' }); }
    catch { fail('RUNNER_VERIFIER_EXECUTION_PROFILE_KEY_INVALID'); }
    if (publicKey.asymmetricKeyType !== 'ed25519') fail('RUNNER_VERIFIER_EXECUTION_PROFILE_KEY_TYPE_INVALID');
    const normalized = {
      publicKey,
      implementationSha256: profile.implementationSha256,
      environmentSha256: profile.environmentSha256
    };
    normalized.profileDigest = sha256(canonicalJson({
      verifierId, publicKeySpkiBase64: profile.publicKeySpkiBase64,
      implementationSha256: normalized.implementationSha256,
      environmentSha256: normalized.environmentSha256
    }));
    profiles.set(verifierId, Object.freeze(normalized));
  }
  return profiles;
}


/**
 * Project a terminal Runner record into a Mission task settlement.
 * Only matching terminal state/verifier pairs are definitive; every mismatch
 * remains unknown so a corrupt or partial record can never unlock dependents.
 */
export function projectRunnerJobToMissionTaskState(job) {
  const verification = job?.verification;
  const identity = {
    runnerJobId: typeof job?.jobId === 'string' ? job.jobId : null,
    resultDigest: typeof job?.resultDigest === 'string' ? job.resultDigest : null,
    receiptDigest: typeof job?.receiptDigest === 'string' ? job.receiptDigest : null
  };
  const signedResultBound = typeof identity.runnerJobId === 'string' &&
    DIGEST.test(identity.resultDigest ?? '') && DIGEST.test(identity.receiptDigest ?? '') &&
    validTime(job?.updatedAt);
  const missionArtifactDigest = job?.missionTask ? job.artifactDigest : null;
  const missionClaimId = typeof job?.missionTask?.claimId === 'string' ? job.missionTask.claimId : null;
  const projectedResult = {
    ...identity,
    ...(missionArtifactDigest ? { artifactDigest: missionArtifactDigest } : {}),
    ...(missionClaimId ? { claimId: missionClaimId } : {})
  };
  // Bind the durable task projection itself, separately from the signed Runner result digest.
  const projectedResultDigest = sha256(canonicalJson(projectedResult));
  const artifactBound = !job?.missionTask ||
    (DIGEST.test(missionArtifactDigest ?? '') && verification?.artifactDigest === missionArtifactDigest);
  const proofFields = ['verifierProfileDigest', 'implementationSha256', 'environmentSha256', 'challengeDigest', 'attestationDigest'];
  const hasExecutionProof = proofFields.some(field => verification?.[field] != null);
  const executionProofBound = verification?.attestationRequired === true
    ? proofFields.every(field => DIGEST.test(verification?.[field] ?? ''))
    : !hasExecutionProof || proofFields.every(field => DIGEST.test(verification?.[field] ?? ''));
  if (signedResultBound && artifactBound && executionProofBound && job?.state === 'completed' && verification?.status === 'passed' &&
      typeof verification.verifierId === 'string' &&
      typeof verification.evaluatorSha256 === 'string' &&
      typeof verification.evidenceDigest === 'string') {
    return {
      status: 'completed',
      result: projectedResult,
      resultDigest: projectedResultDigest,
      verification: {
        // Runner verification proves the isolated evaluator accepted the candidate.
        // Mission acceptance still requires the committed-task verifier.
        status: job?.missionTask ? 'not_run' : 'passed',
        resultDigest: projectedResultDigest, verifierId: verification.verifierId,
        ...(job?.missionTask ? { reason: 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION' } : {}),
        ...(verification.attestationRequired === true ? { attestationRequired: true } : {}),
        evaluatorSha256: verification.evaluatorSha256,
        evidenceDigest: verification.evidenceDigest,
        ...(missionArtifactDigest ? { artifactDigest: missionArtifactDigest } : {}),
        ...(verification.verifierProfileDigest ? {
          verifierProfileDigest: verification.verifierProfileDigest,
          implementationSha256: verification.implementationSha256,
          environmentSha256: verification.environmentSha256,
          challengeDigest: verification.challengeDigest,
          attestationDigest: verification.attestationDigest
        } : {})
      },
      completedAt: job.updatedAt
    };
  }
  if (signedResultBound && artifactBound && executionProofBound && job?.state === 'failed' && verification?.status === 'failed' &&
      typeof verification.verifierId === 'string' &&
      typeof verification.evaluatorSha256 === 'string' &&
      typeof verification.evidenceDigest === 'string') {
    return {
      status: 'completed',
      result: projectedResult,
      resultDigest: projectedResultDigest,
      verification: {
        status: 'failed', resultDigest: projectedResultDigest, verifierId: verification.verifierId,
        ...(verification.attestationRequired === true ? { attestationRequired: true } : {}),
        evaluatorSha256: verification.evaluatorSha256,
        evidenceDigest: verification.evidenceDigest,
        ...(missionArtifactDigest ? { artifactDigest: missionArtifactDigest } : {}),
        ...(verification.verifierProfileDigest ? {
          verifierProfileDigest: verification.verifierProfileDigest,
          implementationSha256: verification.implementationSha256,
          environmentSha256: verification.environmentSha256,
          challengeDigest: verification.challengeDigest,
          attestationDigest: verification.attestationDigest
        } : {})
      },
      completedAt: job.updatedAt
    };
  }
  const reason = verification?.status === 'needs_human'
    ? 'RUNNER_VERIFICATION_NEEDS_HUMAN'
    : job?.state === 'needs_reconciliation'
      ? 'RUNNER_OUTCOME_REQUIRES_RECONCILIATION'
      : 'RUNNER_TERMINAL_EVIDENCE_INCONSISTENT';
  return { status: 'unknown', reason };
}

export const RUNNER_MISSION_EVIDENCE_SCHEMA = 'nyaninja/runner-mission-evidence/v1';

export function buildRunnerMissionTaskSettlementEvent({ job, link, state, taskState } = {}) {
  if (taskState?.status === 'unknown' && job && link &&
      job.missionTask?.taskId === link.taskId &&
      job.missionTask?.planDigest === link.planDigest &&
      job.missionTask?.claimId === link.claimId &&
      taskState.claimId === link.claimId) {
    return {
      type: 'mission.task_activity',
      idempotencyKey: 'mission-runner-settlement:v1:' + sha256(canonicalJson({
        projectId: job.projectId, missionId: job.missionId,
        planDigest: link.planDigest, taskId: link.taskId, claimId: link.claimId
      })),
      payload: {
        activity: 'task_unknown',
        taskId: link.taskId,
        planDigest: link.planDigest,
        claimId: link.claimId,
        runnerJobId: job.jobId,
        reason: typeof taskState.reason === 'string' ? taskState.reason.slice(0, 240) : 'RUNNER_OUTCOME_REQUIRES_RECONCILIATION',
        taskState: 'unknown'
      }
    };
  }
  const verification = state?.verification;
  if (!job || !link || !verification ||
      !taskState || taskState.status !== 'completed' ||
      !job.missionTask || job.missionTask.taskId !== link.taskId ||
      job.missionTask.planDigest !== link.planDigest || job.missionTask.claimId !== link.claimId ||
      taskState.claimId !== link.claimId ||
      taskState.result?.runnerJobId !== job.jobId ||
      taskState.result?.resultDigest !== job.resultDigest ||
      taskState.result?.receiptDigest !== job.receiptDigest ||
      !DIGEST.test(job.artifactDigest ?? '') ||
      taskState.result?.artifactDigest !== job.artifactDigest ||
      taskState.result?.claimId !== link.claimId ||
      verification.artifactDigest !== job.artifactDigest ||
      (verification.status === 'not_run' && verification.reason !== 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION') ||
      (verification.status !== 'not_run' && verification.status !== 'passed' && verification.status !== 'failed') ||
      !['passed', 'failed'].includes(job.verification?.status) ||
      (verification.status === 'not_run' && job.verification.status !== 'passed') ||
      (verification.status === 'failed' && job.verification.status !== 'failed') ||
      (taskState.verification?.status === 'not_run' && (
        taskState.verification?.reason !== verification.reason ||
        taskState.verification?.artifactDigest !== job.artifactDigest ||
        taskState.verification?.verifierId !== verification.verifierId ||
        taskState.verification?.evaluatorSha256 !== verification.evaluatorSha256 ||
        taskState.verification?.evidenceDigest !== verification.evidenceDigest ||
        taskState.verification?.attestationRequired !== verification.attestationRequired
      )) ||
      (taskState.verification?.status === 'passed' && taskState.verification?.resultDigest !== taskState.resultDigest) ||
      !['not_run', 'passed', 'failed'].includes(taskState.verification?.status) ||
      (verification.attestationRequired === true && taskState.verification?.status === 'not_run' &&
        taskState.verification?.attestationRequired !== true) ||
      (verification.verifierProfileDigest && (
        !DIGEST.test(verification.verifierProfileDigest) ||
        !DIGEST.test(verification.implementationSha256 ?? '') ||
        !DIGEST.test(verification.environmentSha256 ?? '') ||
        !DIGEST.test(verification.challengeDigest ?? '') ||
        !DIGEST.test(verification.attestationDigest ?? '')
      )) ||
      typeof job.projectId !== 'string' || typeof job.missionId !== 'string' ||
      typeof job.runId !== 'string' || !job.runId.trim() ||
      !job.missionFence || job.missionFence.missionId !== job.missionId ||
      job.missionFence.runId !== job.runId ||
      typeof job.missionFence.attemptId !== 'string' || !job.missionFence.attemptId.trim() ||
      !Number.isSafeInteger(job.missionFence.generation) || job.missionFence.generation < 1 ||
      typeof job.source?.commitSha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(job.source.commitSha) ||
      !DIGEST.test(job.payloadDigest ?? '') ||
      !/^[a-f0-9]{32}$/.test(job.jobId ?? '') ||
      typeof link.taskId !== 'string' || typeof link.planDigest !== 'string' ||
      typeof link.claimId !== 'string' || !DIGEST.test(link.planDigest) ||
      !DIGEST.test(job.resultDigest ?? '') || !DIGEST.test(job.receiptDigest ?? '') ||
      !DIGEST.test(verification.evaluatorSha256 ?? '') ||
      verification.evaluatorSha256 !== job.evaluator?.sha256 ||
      typeof job.evaluator?.id !== 'string' || !job.evaluator.id.trim() ||
      !DIGEST.test(verification.evidenceDigest ?? '') ||
      typeof verification.verifierId !== 'string' || !verification.verifierId.trim()) return null;

  const evidenceIdentity = {
    schema: RUNNER_MISSION_EVIDENCE_SCHEMA,
    projectId: job.projectId,
    missionId: job.missionId,
    runId: job.runId,
    taskId: link.taskId,
    planDigest: link.planDigest,
    claimId: link.claimId,
    runnerJobId: job.jobId,
    sourceCommitSha: job.source.commitSha,
    payloadDigest: job.payloadDigest,
    resultDigest: job.resultDigest,
    receiptDigest: job.receiptDigest,
    artifactDigest: job.artifactDigest,
    evaluatorId: job.evaluator.id,
    evaluatorSha256: verification.evaluatorSha256,
    verifierId: verification.verifierId,
    evidenceDigest: verification.evidenceDigest,
    // Runner settlement evidence records the independent Runner verdict.
    // Mission acceptance remains a later committed-task verification.
    verificationStatus: job.verification?.status ?? verification.status,
    missionRunFence: clone(job.missionFence),
    attestationRequired: verification.attestationRequired === true,
    verifierProfileDigest: verification.verifierProfileDigest ?? null,
    implementationSha256: verification.implementationSha256 ?? null,
    environmentSha256: verification.environmentSha256 ?? null,
    challengeDigest: verification.challengeDigest ?? null,
    attestationDigest: verification.attestationDigest ?? null
  };
  const evidenceId = 'runner_ev_' + sha256(canonicalJson(evidenceIdentity));
  const idempotencyKey = 'mission-runner-settlement:v1:' + sha256(canonicalJson({
    projectId: job.projectId, missionId: job.missionId,
    planDigest: link.planDigest, taskId: link.taskId, claimId: link.claimId
  }));
  return {
    type: 'mission.task_activity',
    idempotencyKey,
    payload: {
      activity: 'task_completed',
      evidenceSchema: RUNNER_MISSION_EVIDENCE_SCHEMA,
      evidenceId,
      taskId: link.taskId,
      planDigest: link.planDigest,
      claimId: link.claimId,
      runnerJobId: job.jobId,
      runId: job.runId,
      sourceCommitSha: job.source.commitSha,
      payloadDigest: job.payloadDigest,
      resultDigest: job.resultDigest,
      receiptDigest: job.receiptDigest,
      artifactDigest: evidenceIdentity.artifactDigest,
      missionRunFence: evidenceIdentity.missionRunFence,
      verificationStatus: evidenceIdentity.verificationStatus,
      verifierId: verification.verifierId,
      evaluatorId: job.evaluator.id,
      evaluatorSha256: verification.evaluatorSha256,
      evidenceDigest: verification.evidenceDigest,
      attestationRequired: evidenceIdentity.attestationRequired,
      verifierProfileDigest: evidenceIdentity.verifierProfileDigest,
      implementationSha256: evidenceIdentity.implementationSha256,
      environmentSha256: evidenceIdentity.environmentSha256,
      challengeDigest: evidenceIdentity.challengeDigest,
      attestationDigest: evidenceIdentity.attestationDigest
    }
  };
}

function assertDigest(value, code) {
  if (typeof value !== 'string' || !DIGEST.test(value)) fail(code);
}
function assertId(value, code, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(code);
}
function receiptBytes(receipt) {
  const { signature, ...payload } = receipt;
  return RUNNER_RECEIPT_SCHEMA + '\n' + canonicalJson(payload);
}

/**
 * Reference store for deterministic tests and local development only.
 * A production adapter must implement atomic putIfAbsent and versioned compareAndSwap.
 */
export function memoryRunnerStore() {
  const rows = new Map();
  let tail = Promise.resolve();
  const serialize = operation => {
    const pending = tail.then(operation);
    tail = pending.catch(() => {});
    return pending;
  };
  return Object.freeze({
    async get(key) {
      const value = rows.get(key);
      return value ? clone(value) : null;
    },
    async list(prefix) {
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, value]) => clone(value));
    },
    async putIfAbsent(key, value) {
      return serialize(() => {
        if (rows.has(key)) return { created: false, value: clone(rows.get(key)) };
        rows.set(key, clone(value));
        return { created: true, value: clone(value) };
      });
    },
    async compareAndSwap(key, expectedVersion, value) {
      return serialize(() => {
        const current = rows.get(key);
        if (!current || current.version !== expectedVersion) return false;
        rows.set(key, clone(value));
        return true;
      });
    },
    async deleteIfVersion(key, expectedVersion) {
      return serialize(() => {
        const current = rows.get(key);
        if (!current || current.version !== expectedVersion) return false;
        rows.delete(key);
        return true;
      });
    }
  });
}

function validateStore(store) {
  for (const method of ['get', 'list', 'putIfAbsent', 'compareAndSwap', 'deleteIfVersion']) {
    if (typeof store?.[method] !== 'function') fail('RUNNER_STORE_ADAPTER_INVALID');
  }
}
function validateJobInput(input) {
  if (!isRecord(input)) fail('RUNNER_JOB_INPUT_INVALID');
  assertId(input.runId, 'RUNNER_RUN_ID_REQUIRED');
  assertId(input.projectId, 'RUNNER_PROJECT_ID_REQUIRED');
  assertId(input.idempotencyKey, 'RUNNER_IDEMPOTENCY_KEY_REQUIRED', 240);
  if (!isRecord(input.source) || typeof input.source.repository !== 'string' ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.source.repository) ||
      !COMMIT.test(input.source.commitSha ?? '')) fail('RUNNER_SOURCE_INVALID');
  if (!isRecord(input.task) || typeof input.task.kind !== 'string' ||
      !/^[a-z][a-z0-9-]{0,39}$/.test(input.task.kind) ||
      typeof input.task.instructions !== 'string' || !input.task.instructions.trim() ||
      input.task.instructions.length > 8000) fail('RUNNER_TASK_INVALID');
  if (!Array.isArray(input.task.allowedWritePaths) || !input.task.allowedWritePaths.length ||
      input.task.allowedWritePaths.length > 32) fail('RUNNER_WRITE_SCOPE_INVALID');
  const policy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: input.task.allowedWritePaths };
  for (const path of input.task.allowedWritePaths) {
    const decision = authorizeWrite(path, policy);
    if (!decision.allowed) fail('RUNNER_WRITE_SCOPE_DENIED:' + decision.reason);
  }
  if (!isRecord(input.evaluator)) fail('RUNNER_EVALUATOR_INVALID');
  assertId(input.evaluator.id, 'RUNNER_EVALUATOR_ID_REQUIRED', 120);
  assertDigest(input.evaluator.sha256, 'RUNNER_EVALUATOR_DIGEST_INVALID');
  if (!Array.isArray(input.evaluator.argv) || !input.evaluator.argv.length ||
      input.evaluator.argv.length > 24 ||
      !input.evaluator.argv.every(arg => typeof arg === 'string' && arg.length <= 500)) {
    fail('RUNNER_EVALUATOR_ARGV_INVALID');
  }
  assertId(input.missionId, 'RUNNER_MISSION_ID_REQUIRED');
  if (input.missionTask != null) {
    const link = input.missionTask;
    if (!isRecord(link) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(link.taskId ?? '') ||
        !DIGEST.test(link.planDigest ?? '') ||
        typeof link.claimId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(link.claimId)) {
      fail('RUNNER_MISSION_TASK_LINK_INVALID');
    }
  }
  if (input.workspaceSnapshot != null && (!isRecord(input.workspaceSnapshot) ||
      !/^[a-f0-9]{32}$/.test(input.workspaceSnapshot.snapshotId ?? '') ||
      !Number.isSafeInteger(input.workspaceSnapshot.revision) || input.workspaceSnapshot.revision < 0 ||
      !DIGEST.test(input.workspaceSnapshot.manifestSha256 ?? ''))) fail('RUNNER_WORKSPACE_SNAPSHOT_INVALID');
}

function safeResult(input, job) {
  if (!isRecord(input) || !['completed', 'failed', 'unknown'].includes(input.status)) fail('RUNNER_RESULT_STATUS_INVALID');
  if (input.executed !== true) fail('RUNNER_RESULT_NOT_EXECUTED');
  if (input.sourceCommitSha !== job.source.commitSha) fail('RUNNER_RESULT_SOURCE_MISMATCH');
  if (input.evaluatorSha256 !== job.evaluator.sha256) fail('RUNNER_RESULT_EVALUATOR_MISMATCH');
  if ((input.workspaceSnapshotDigest ?? null) !== (job.workspaceSnapshot?.manifestSha256 ?? null)) fail('RUNNER_RESULT_WORKSPACE_SNAPSHOT_MISMATCH');
  if (input.exitCode != null && !Number.isInteger(input.exitCode)) fail('RUNNER_RESULT_EXIT_CODE_INVALID');
  if (!Array.isArray(input.argv) || !input.argv.length || input.argv.length > 24 ||
      !input.argv.every(arg => typeof arg === 'string' && arg.length <= 500)) fail('RUNNER_RESULT_ARGV_INVALID');
  if (JSON.stringify(input.argv) !== JSON.stringify(job.evaluator.argv)) fail('RUNNER_RESULT_ARGV_MISMATCH');
  if (input.status === 'completed' && input.exitCode !== 0) fail('RUNNER_COMPLETED_WITH_NONZERO_EXIT');
  if (input.status === 'failed' && (!Number.isInteger(input.exitCode) || input.exitCode === 0)) fail('RUNNER_FAILED_EXIT_CODE_INVALID');
  if (!validTime(input.startedAt) || !validTime(input.finishedAt) ||
      Date.parse(input.finishedAt) < Date.parse(input.startedAt)) fail('RUNNER_RESULT_TIME_INVALID');
  if (input.artifactDigest != null) assertDigest(input.artifactDigest, 'RUNNER_ARTIFACT_DIGEST_INVALID');
  if (input.logsDigest != null) assertDigest(input.logsDigest, 'RUNNER_LOGS_DIGEST_INVALID');
  return Object.freeze({
    status: input.status,
    executed: true,
    sourceCommitSha: input.sourceCommitSha,
    evaluatorSha256: input.evaluatorSha256,
    workspaceSnapshotDigest: input.workspaceSnapshotDigest ?? null,
    argv: [...input.argv],
    exitCode: input.exitCode ?? null,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    artifactDigest: input.artifactDigest ?? null,
    logsDigest: input.logsDigest ?? null
  });
}

/**
 * Provider-neutral job bridge. The store is authoritative; runner leases are
 * job-scoped bearer capabilities and only their hashes are persisted.
 * This module schedules work; it does not execute or sandbox candidate code.
 */
export function createRunnerBridge({
  store = memoryRunnerStore(),
  signingKey,
  keyId = 'runner-bridge-v1',
  now = () => new Date(),
  leaseMs = 60_000,
  maxAttempts = 2,
  maxCasRetries = 12,
  requireMissionFence = false,
  verifierExecutionProfiles = null,
  requireVerifierExecutionAttestation = false
} = {}) {
  validateStore(store);
  if (!Buffer.isBuffer(signingKey) || signingKey.length < 32) fail('RUNNER_SIGNING_KEY_REQUIRED');
  assertId(keyId, 'RUNNER_SIGNING_KEY_ID_REQUIRED', 80);
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 15 * 60_000) fail('RUNNER_LEASE_DURATION_INVALID');
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) fail('RUNNER_MAX_ATTEMPTS_INVALID');
  if (typeof requireVerifierExecutionAttestation !== 'boolean') fail('RUNNER_VERIFIER_ATTESTATION_POLICY_INVALID');
  const trustedVerifierProfiles = normalizeVerifierExecutionProfiles(verifierExecutionProfiles);
  if (requireVerifierExecutionAttestation && trustedVerifierProfiles.size === 0) fail('RUNNER_VERIFIER_EXECUTION_PROFILES_REQUIRED');

  const time = () => now().toISOString();
  const jobKey = id => 'runner-job:' + id;
  const read = id => store.get(jobKey(id));
  async function countPending() {
    const jobs = await store.list('runner-job:');
    return jobs.reduce((sum, job) => sum + (job.missionOutbox ?? []).filter(entry => !entry.deliveredAt).length, 0);
  }
  async function mutate(id, update, { enforceMissionFence = true } = {}) {
    for (let attempt = 0; attempt < maxCasRetries; attempt++) {
      const current = await read(id);
      if (!current) fail('RUNNER_JOB_NOT_FOUND');
      if (requireMissionFence && enforceMissionFence && !current.missionFence) fail('RUNNER_MISSION_FENCE_REJECTED');
      const next = update(clone(current));
      if (!next) return current;
      if ((next.state !== current.state || next.attempt !== current.attempt || next.heartbeatSeq !== current.heartbeatSeq) && next.missionId) {
        const sequence = (next.missionOutbox?.length ?? 0) + 1;
        next.missionOutbox = [...(next.missionOutbox ?? []), {
          sequence,
          type: 'mission.runner_activity',
          idempotencyKey: 'runner:' + next.jobId + ':' + sequence,
          projectId: next.projectId,
          missionId: next.missionId,
          runId: next.runId,
          correlationId: next.missionId,
          causationId: next.runId,
          payload: {
            runId: next.runId, jobId: next.jobId, state: next.state, attempt: next.attempt,
            missionFence: next.missionFence ? clone(next.missionFence) : null,
            payloadDigest: next.payloadDigest,
            sourceCommitSha: next.source.commitSha,
            evaluatorSha256: next.evaluator.sha256,
            missionTask: next.missionTask ? clone(next.missionTask) : null,
            runnerId: next.lease?.runnerId ?? next.runnerReceipt?.runnerId ?? null,
            leaseExpiresAt: next.lease?.expiresAt ?? null,
            receiptDigest: next.runnerReceipt ? sha256(canonicalJson(next.runnerReceipt)) : null,
            verification: next.verification ? clone(next.verification) : null
          },
          createdAt: time(),
          deliveredAt: null,
          journalSeq: null
        }];
      }
      next.version = current.version + 1;
      next.updatedAt = time();
      if (await store.compareAndSwap(jobKey(id), current.version, next, enforceMissionFence ? (current.missionFence ?? null) : null)) return next;
    }
    fail('RUNNER_CAS_RETRY_EXHAUSTED');
  }
  function verifyLease(job, runnerId, token) {
    assertId(runnerId, 'RUNNER_ID_REQUIRED', 120);
    if (typeof token !== 'string' || token.length < 40) fail('RUNNER_LEASE_TOKEN_INVALID');
    const actual = Buffer.from(sha256(token), 'hex');
    const expected = Buffer.from(job.lease?.tokenDigest ?? '', 'hex');
    if (job.state !== 'running' || job.lease?.runnerId !== runnerId ||
        expected.length !== actual.length || !timingSafeEqual(actual, expected)) fail('RUNNER_LEASE_DENIED');
    if (Date.parse(job.lease.expiresAt) <= Date.parse(time())) fail('RUNNER_LEASE_EXPIRED');
  }

  return Object.freeze({
    async enqueue(input, missionFence = null) {
      validateJobInput(input);
      if (missionFence && (missionFence.missionId !== input.missionId || missionFence.runId !== input.runId ||
          typeof missionFence.attemptId !== 'string' || !Number.isSafeInteger(missionFence.generation) || missionFence.generation < 1)) {
        fail('RUNNER_MISSION_FENCE_INVALID');
      }
      const payload = {
        schema: RUNNER_JOB_SCHEMA,
        runId: input.runId,
        projectId: input.projectId,
        missionId: input.missionId ?? null,
        ...(missionFence ? { missionFence: { missionId: missionFence.missionId, runId: missionFence.runId, attemptId: missionFence.attemptId, generation: missionFence.generation } } : {}),
        missionTask: input.missionTask ? {
          taskId: input.missionTask.taskId,
          planDigest: input.missionTask.planDigest,
          claimId: input.missionTask.claimId
        } : null,
        workspaceSnapshot: input.workspaceSnapshot ? { snapshotId: input.workspaceSnapshot.snapshotId, revision: input.workspaceSnapshot.revision, manifestSha256: input.workspaceSnapshot.manifestSha256 } : null,
        source: { repository: input.source.repository, commitSha: input.source.commitSha.toLowerCase() },
        task: {
          kind: input.task.kind,
          instructions: input.task.instructions,
          allowedWritePaths: [...input.task.allowedWritePaths]
        },
        evaluator: { id: input.evaluator.id, sha256: input.evaluator.sha256, argv: [...input.evaluator.argv] },
        idempotencyKey: input.idempotencyKey
      };
      const payloadDigest = sha256(canonicalJson(payload));
      const id = sha256('nyaninja:runner-idempotency:v2:' + input.projectId + ':' + input.missionId + ':' + input.idempotencyKey).slice(0, 32);
      const createdAt = time();
      const record = {
        ...payload, jobId: id, payloadDigest, state: 'queued', version: 1,
        attempt: 0, createdAt, updatedAt: createdAt, lease: null,
        runnerResult: null, runnerReceipt: null, verification: null,
        missionOutbox: [{
          sequence: 1, type: 'mission.runner_activity',
          idempotencyKey: 'runner:' + id + ':1',
          projectId: payload.projectId, missionId: payload.missionId, runId: payload.runId,
          correlationId: payload.missionId, causationId: payload.runId,
          payload: { runId: payload.runId, jobId: id, state: 'queued', attempt: 0, payloadDigest, missionFence: payload.missionFence ? clone(payload.missionFence) : null,
            sourceCommitSha: payload.source.commitSha, evaluatorSha256: payload.evaluator.sha256,
            missionTask: payload.missionTask ? clone(payload.missionTask) : null,
            runnerId: null, leaseExpiresAt: null, receiptDigest: null, verification: null },
          createdAt, deliveredAt: null, journalSeq: null
        }]
      };
      const stored = await store.putIfAbsent(jobKey(id), record, missionFence);
      if (stored.value.payloadDigest !== payloadDigest) fail('RUNNER_IDEMPOTENCY_CONFLICT');
      return Object.freeze({ job: stored.value, created: stored.created });
    },

    async claimNext({ runnerId, supportedKinds = [] } = {}) {
      assertId(runnerId, 'RUNNER_ID_REQUIRED', 120);
      if (!Array.isArray(supportedKinds) || supportedKinds.some(kind => typeof kind !== 'string')) fail('RUNNER_CAPABILITIES_INVALID');
      const jobs = await store.list('runner-job:');
      for (const candidate of jobs) {
        const expired = candidate.state === 'running' &&
          (!validTime(candidate.lease?.expiresAt) || Date.parse(candidate.lease.expiresAt) <= Date.parse(time()));
        if (requireMissionFence && expired) {
          try {
            await mutate(candidate.jobId, current => current.state === 'running' &&
              Date.parse(current.lease?.expiresAt ?? '') <= Date.parse(time())
              ? { ...current, state: 'needs_reconciliation', lease: null,
                  quarantineReason: 'RUNNER_LEASE_EXPIRED_OUTCOME_UNKNOWN' }
              : null);
          } catch (error) {
            if (error?.message !== 'RUNNER_MISSION_FENCE_REJECTED') throw error;
            await mutate(candidate.jobId, current => current.state === 'running' &&
              Date.parse(current.lease?.expiresAt ?? '') <= Date.parse(time())
              ? { ...current, state: 'needs_reconciliation', lease: null,
                  quarantineReason: 'RUNNER_MISSION_GENERATION_STALE' }
              : null, { enforceMissionFence: false });
          }
          continue;
        }
        if (expired && candidate.attempt >= maxAttempts) {
          try {
            await mutate(candidate.jobId, current => {
              const stillExpired = current.state === 'running' &&
                Date.parse(current.lease?.expiresAt ?? '') <= Date.parse(time());
              if (!stillExpired || current.attempt < maxAttempts) return null;
              return { ...current, state: 'needs_reconciliation', lease: null };
            });
          } catch (error) {
            if (error?.message !== 'RUNNER_MISSION_FENCE_REJECTED') throw error;
            await mutate(candidate.jobId, current => current.state === 'running' &&
              Date.parse(current.lease?.expiresAt ?? '') <= Date.parse(time())
              ? { ...current, state: 'needs_reconciliation', lease: null, quarantineReason: 'RUNNER_MISSION_GENERATION_STALE' }
              : null, { enforceMissionFence: false });
          }
          continue;
        }
        const eligible = candidate.state === 'queued' || (expired && candidate.attempt < maxAttempts);
        if (!eligible || (supportedKinds.length && !supportedKinds.includes(candidate.task.kind))) continue;
        if (requireMissionFence && !candidate.missionFence) {
          await mutate(candidate.jobId, current => ['queued', 'running'].includes(current.state)
            ? { ...current, state: 'needs_reconciliation', lease: null, quarantineReason: 'RUNNER_MISSION_FENCE_MISSING' }
            : null, { enforceMissionFence: false });
          continue;
        }
        if (candidate.missionFence && (!candidate.missionFence.missionId || !Number.isSafeInteger(candidate.missionFence.generation))) continue;
        const token = randomBytes(32).toString('base64url');
        let claimed;
        try {
          claimed = await mutate(candidate.jobId, current => {
            const leaseExpired = current.state === 'running' &&
              Date.parse(current.lease?.expiresAt ?? '') <= Date.parse(time());
            if (current.state !== 'queued' && !(leaseExpired && current.attempt < maxAttempts)) return null;
            return {
              ...current, state: 'running', attempt: current.attempt + 1,
              lease: {
                runnerId, tokenDigest: sha256(token),
                issuedAt: time(), expiresAt: new Date(Date.parse(time()) + leaseMs).toISOString()
              }
            };
          });
        } catch (error) {
          if (error?.message === 'RUNNER_CAS_RETRY_EXHAUSTED') continue;
          if (error?.message === 'RUNNER_MISSION_FENCE_REJECTED') {
            await mutate(candidate.jobId, current => current.state === 'queued' ||
              (current.state === 'running' && Date.parse(current.lease?.expiresAt ?? '') <= Date.parse(time()))
              ? { ...current, state: 'needs_reconciliation', lease: null, quarantineReason: 'RUNNER_MISSION_GENERATION_STALE' }
              : null, { enforceMissionFence: false });
            continue;
          }
          throw error;
        }
        if (claimed.state === 'running' && claimed.lease?.runnerId === runnerId &&
            claimed.lease.tokenDigest === sha256(token)) {
          return Object.freeze({
            job: claimed,
            capability: Object.freeze({
              token, jobId: claimed.jobId, runnerId,
              expiresAt: claimed.lease.expiresAt,
              scope: Object.freeze({
                sourceCommitSha: claimed.source.commitSha,
                allowedWritePaths: [...claimed.task.allowedWritePaths],
                evaluatorSha256: claimed.evaluator.sha256,
                workspaceSnapshot: claimed.workspaceSnapshot ? clone(claimed.workspaceSnapshot) : null
              })
            })
          });
        }
      }
      return null;
    },

    async heartbeat({ jobId, runnerId, leaseToken } = {}) {
      return mutate(jobId, current => {
        verifyLease(current, runnerId, leaseToken);
        return {
          ...current,
          lease: { ...current.lease, expiresAt: new Date(Date.parse(time()) + leaseMs).toISOString() },
          heartbeatSeq: (current.heartbeatSeq ?? 0) + 1,
          lastHeartbeatAt: time()
        };
      });
    },

    async submitResult({ jobId, runnerId, leaseToken, result } = {}) {
      const job = await read(jobId);
      if (!job) fail('RUNNER_JOB_NOT_FOUND');
      verifyLease(job, runnerId, leaseToken);
      const normalized = safeResult(result, job);
      const resultDigest = sha256(canonicalJson(normalized));
      const receiptPayload = {
        schema: RUNNER_RECEIPT_SCHEMA,
        keyId,
        jobId: job.jobId,
        payloadDigest: job.payloadDigest,
        runId: job.runId,
        projectId: job.projectId,
        missionId: job.missionId,
        missionFence: job.missionFence ? clone(job.missionFence) : null,
        runnerId,
        attempt: job.attempt,
        sourceCommitSha: job.source.commitSha,
        evaluatorSha256: job.evaluator.sha256,
        workspaceSnapshotDigest: job.workspaceSnapshot?.manifestSha256 ?? null,
        resultDigest,
        result: normalized,
        acceptedAt: time()
      };
      const receipt = Object.freeze({
        ...receiptPayload,
        signature: hmac(signingKey, receiptBytes(receiptPayload))
      });
      return mutate(jobId, current => {
        verifyLease(current, runnerId, leaseToken);
        if (current.state !== 'running') fail('RUNNER_RESULT_STATE_CONFLICT');
        return { ...current, state: 'result_submitted', runnerResult: normalized, runnerReceipt: receipt, lease: null };
      });
    },

    async beginVerification({ jobId, verifierId } = {}) {
      assertId(verifierId, 'RUNNER_VERIFIER_ID_REQUIRED', 120);
      return mutate(jobId, current => {
        if (!['result_submitted', 'verifying'].includes(current.state)) fail('RUNNER_VERIFICATION_STATE_CONFLICT');
        if (verifierId === current.runnerReceipt?.runnerId) fail('RUNNER_VERIFIER_NOT_INDEPENDENT');
        if (requireVerifierExecutionAttestation && current.missionTask &&
            !trustedVerifierProfiles.has(verifierId)) fail('RUNNER_VERIFIER_EXECUTION_PROFILE_NOT_CONFIGURED');
        if (current.state === 'verifying') {
          if (current.verification?.verifierId !== verifierId) fail('RUNNER_VERIFIER_DENIED');
          const challengeFresh = typeof current.verification?.challenge === 'string' &&
            validTime(current.verification.startedAt) &&
            Date.parse(time()) - Date.parse(current.verification.startedAt) <= 10 * 60_000;
          if (challengeFresh) return null;
        }
        return {
          ...current, state: 'verifying',
          verification: {
            verifierId, startedAt: time(), status: 'not_run',
            challenge: randomBytes(32).toString('base64url'),
            ...(requireVerifierExecutionAttestation && current.missionTask ? { attestationRequired: true } : {})
          }
        };
      });
    },

    async completeVerification({ jobId, verifierId, status, evaluatorSha256, evidenceDigest, artifactDigest = null, attestation = null } = {}) {
      assertId(verifierId, 'RUNNER_VERIFIER_ID_REQUIRED', 120);
      if (!['passed', 'failed', 'needs_human'].includes(status)) fail('RUNNER_VERIFICATION_STATUS_INVALID');
      assertDigest(evaluatorSha256, 'RUNNER_VERIFICATION_EVALUATOR_INVALID');
      assertDigest(evidenceDigest, 'RUNNER_VERIFICATION_EVIDENCE_INVALID');
      if (artifactDigest !== null) assertDigest(artifactDigest, 'RUNNER_VERIFICATION_ARTIFACT_INVALID');
      return mutate(jobId, current => {
        if (current.state !== 'verifying' || current.verification?.verifierId !== verifierId) fail('RUNNER_VERIFIER_DENIED');
        if (evaluatorSha256 !== current.evaluator.sha256) fail('RUNNER_VERIFIER_EVALUATOR_MISMATCH');
        if (artifactDigest !== null && artifactDigest !== current.runnerResult?.artifactDigest) fail('RUNNER_VERIFIER_ARTIFACT_MISMATCH');
        if (status === 'passed' && (current.runnerResult?.status !== 'completed' ||
            current.runnerResult?.exitCode !== 0 || !current.runnerResult?.artifactDigest)) {
          fail('RUNNER_PASS_WITHOUT_ARTIFACT');
        }
        let executionProof = null;
        if (requireVerifierExecutionAttestation && current.missionTask) {
          const profile = trustedVerifierProfiles.get(verifierId);
          if (!profile) fail('RUNNER_VERIFIER_EXECUTION_PROFILE_NOT_CONFIGURED');
          if (!isRecord(current.missionFence) ||
              current.missionFence.missionId !== current.missionId ||
              current.missionFence.runId !== current.runId ||
              typeof current.missionFence.attemptId !== 'string' ||
              !Number.isSafeInteger(current.missionFence.generation) || current.missionFence.generation < 1 ||
              !isRecord(attestation) ||
              attestation.schema !== 'nyaninja/verifier-execution-attestation/v1' ||
              attestation.verifierId !== verifierId ||
              attestation.challenge !== current.verification.challenge ||
              attestation.jobId !== current.jobId || attestation.projectId !== current.projectId ||
              attestation.missionId !== current.missionId || attestation.runId !== current.runId ||
              attestation.attemptId !== current.missionFence?.attemptId ||
              attestation.generation !== current.missionFence?.generation ||
              attestation.taskId !== current.missionTask.taskId ||
              attestation.planDigest !== current.missionTask.planDigest ||
              attestation.claimId !== current.missionTask.claimId ||
              attestation.artifactDigest !== current.runnerResult?.artifactDigest ||
              attestation.resultDigest !== current.runnerReceipt?.resultDigest ||
              attestation.evaluatorSha256 !== current.evaluator.sha256 ||
              attestation.evidenceDigest !== evidenceDigest ||
              attestation.implementationSha256 !== profile.implementationSha256 ||
              attestation.environmentSha256 !== profile.environmentSha256 ||
              !validTime(attestation.issuedAt) || !validTime(current.verification.startedAt) ||
              Date.parse(attestation.issuedAt) < Date.parse(current.verification.startedAt) - 30_000 ||
              Date.parse(attestation.issuedAt) > Date.parse(time()) + 30_000 ||
              Date.parse(time()) - Date.parse(attestation.issuedAt) > 10 * 60_000 ||
              Date.parse(time()) - Date.parse(current.verification.startedAt) > 10 * 60_000 ||
              typeof attestation.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(attestation.signature)) {
            fail('RUNNER_VERIFIER_ATTESTATION_BINDING_INVALID');
          }
          const signedPayload = {
            schema: attestation.schema, verifierId, challenge: attestation.challenge,
            jobId: current.jobId, projectId: current.projectId, missionId: current.missionId,
            runId: current.runId, attemptId: current.missionFence.attemptId,
            generation: current.missionFence.generation,
            taskId: current.missionTask.taskId, planDigest: current.missionTask.planDigest,
            claimId: current.missionTask.claimId,
            artifactDigest: current.runnerResult.artifactDigest,
            resultDigest: current.runnerReceipt.resultDigest,
            evaluatorSha256: current.evaluator.sha256, evidenceDigest,
            implementationSha256: profile.implementationSha256,
            environmentSha256: profile.environmentSha256,
            issuedAt: attestation.issuedAt
          };
          const signatureBytes = Buffer.from(attestation.signature, 'base64url');
          if (signatureBytes.length !== 64 ||
              !verifySignature(null, Buffer.from(canonicalJson(signedPayload)), profile.publicKey, signatureBytes)) {
            fail('RUNNER_VERIFIER_ATTESTATION_SIGNATURE_INVALID');
          }
          executionProof = {
            verifierProfileDigest: profile.profileDigest,
            implementationSha256: profile.implementationSha256,
            environmentSha256: profile.environmentSha256,
            challengeDigest: sha256(current.verification.challenge),
            attestationDigest: sha256(canonicalJson({ ...signedPayload, signature: attestation.signature }))
          };
        }
        return {
          ...current,
          state: status === 'passed' ? 'completed' : status === 'failed' ? 'failed' : 'needs_reconciliation',
          verification: {
            verifierId, startedAt: current.verification.startedAt, finishedAt: time(),
            status, evaluatorSha256, evidenceDigest,
            ...(current.verification.attestationRequired === true ? { attestationRequired: true } : {}),
            ...(artifactDigest ? { artifactDigest } : {}),
            ...(executionProof ?? {})
          }
        };
      });
    },

    async reconcileExpiredLeases() {
      const jobs = await store.list('runner-job:');
      let requeued = 0;
      let needsReconciliation = 0;
      let nextLeaseExpiresAt = null;
      for (const candidate of jobs) {
        if (requireMissionFence && candidate.missionFence &&
            ['queued', 'running', 'result_submitted', 'verifying'].includes(candidate.state) &&
            typeof store.assertMissionFence === 'function') {
          try {
            await store.assertMissionFence(candidate.missionFence);
          } catch (error) {
            if (!['RUNNER_MISSION_FENCE_REJECTED', 'RUNNER_MISSION_FENCE_INVALID'].includes(error?.message)) throw error;
            const quarantined = await mutate(candidate.jobId, current =>
              ['queued', 'running', 'result_submitted', 'verifying'].includes(current.state)
                ? { ...current, state: 'needs_reconciliation', lease: null,
                    quarantineReason: 'RUNNER_MISSION_GENERATION_STALE' }
                : null, { enforceMissionFence: false });
            if (quarantined.state === 'needs_reconciliation' && quarantined.version > candidate.version) needsReconciliation++;
            continue;
          }
        }
        if (requireMissionFence && !candidate.missionFence && ['queued', 'running', 'result_submitted', 'verifying'].includes(candidate.state)) {
          const quarantined = await mutate(candidate.jobId, current => ['queued', 'running', 'result_submitted', 'verifying'].includes(current.state)
            ? { ...current, state: 'needs_reconciliation', lease: null, quarantineReason: 'RUNNER_MISSION_FENCE_MISSING' }
            : null, { enforceMissionFence: false });
          if (quarantined.state === 'needs_reconciliation') needsReconciliation++;
          continue;
        }
        if (candidate.state !== 'running') continue;
        const expiresAt = Date.parse(candidate.lease?.expiresAt ?? '');
        if (validTime(candidate.lease?.expiresAt) && expiresAt > Date.parse(time())) {
          if (nextLeaseExpiresAt === null || expiresAt < Date.parse(nextLeaseExpiresAt)) {
            nextLeaseExpiresAt = new Date(expiresAt).toISOString();
          }
          continue;
        }
        let updated;
        try {
          if (requireMissionFence && !candidate.missionFence) throw new Error('RUNNER_MISSION_FENCE_REJECTED');
          updated = await mutate(candidate.jobId, current => {
          if (current.state !== 'running' || (validTime(current.lease?.expiresAt) &&
              Date.parse(current.lease.expiresAt) > Date.parse(time()))) return null;
          return {
            ...current,
            state: requireMissionFence || current.attempt >= maxAttempts ? 'needs_reconciliation' : 'queued',
            lease: null,
            ...(requireMissionFence ? { quarantineReason: 'RUNNER_LEASE_EXPIRED_OUTCOME_UNKNOWN' } : {}),
            lastLeaseExpiredAt: time()
          };
        }); } catch (error) {
          if (error?.message !== 'RUNNER_MISSION_FENCE_REJECTED') throw error;
          // Stale generations are quarantined, never requeued. The external outcome stays unknown.
          updated = await mutate(candidate.jobId, current => {
            if (current.state !== 'running' || (validTime(current.lease?.expiresAt) &&
                Date.parse(current.lease.expiresAt) > Date.parse(time()))) return null;
            return { ...current, state: 'needs_reconciliation', lease: null, lastLeaseExpiredAt: time(),
              quarantineReason: 'RUNNER_MISSION_GENERATION_STALE' };
          }, { enforceMissionFence: false });
        }
        if (updated.version > candidate.version) {
          if (updated.state === 'queued') requeued += 1;
          else if (updated.state === 'needs_reconciliation') needsReconciliation += 1;
        }
      }
      return {
        requeued, needsReconciliation, nextLeaseExpiresAt,
        pendingOutbox: await countPending()
      };
    },

    /**
     * Build a trusted, generation-scoped settlement summary from durable Runner
     * records. Callers never get to assert that a run had no Runner work or
     * supply a made-up receipt digest.
     */
    async getMissionRunSettlementEvidence({ projectId, missionId, planDigest, runId, attemptId, generation } = {}) {
      if (typeof projectId !== 'string' || !projectId.trim() ||
          typeof missionId !== 'string' || !missionId.trim() ||
          !DIGEST.test(planDigest ?? '') ||
          typeof runId !== 'string' || !runId.trim() ||
          typeof attemptId !== 'string' || !attemptId.trim() ||
          !Number.isSafeInteger(generation) || generation < 1) {
        fail('RUNNER_MISSION_SETTLEMENT_EVIDENCE_INPUT_INVALID');
      }
      const jobs = (await store.list('runner-job:')).filter(job =>
        job.projectId === projectId && job.missionId === missionId && job.runId === runId
      );
      if (jobs.length === 0) {
        return { status: 'none', projectId, missionId, planDigest, runId, attemptId, generation };
      }
      const rows = [];
      for (const job of jobs) {
        const receipt = job.runnerReceipt;
        const verification = job.verification;
        const exactFence = isRecord(job.missionFence) &&
          job.missionFence.missionId === missionId &&
          job.missionFence.runId === runId &&
          job.missionFence.attemptId === attemptId &&
          job.missionFence.generation === generation;
        const signatureValid = isRecord(receipt) && typeof receipt.signature === 'string' &&
          DIGEST.test(receipt.signature) && (() => {
            const expected = Buffer.from(hmac(signingKey, receiptBytes(receipt)), 'hex');
            const actual = Buffer.from(receipt.signature, 'hex');
            return expected.length === actual.length && timingSafeEqual(expected, actual);
          })();
        const resultBound = signatureValid &&
          receipt.schema === RUNNER_RECEIPT_SCHEMA &&
          receipt.jobId === job.jobId &&
          receipt.projectId === projectId && receipt.missionId === missionId &&
          receipt.runId === runId && receipt.payloadDigest === job.payloadDigest &&
          receipt.resultDigest === job.runnerReceipt?.resultDigest &&
          receipt.resultDigest === sha256(canonicalJson(job.runnerResult)) &&
          receipt.runnerId === job.runnerReceipt?.runnerId &&
          receipt.attempt === job.attempt &&
          receipt.sourceCommitSha === job.source.commitSha &&
          receipt.evaluatorSha256 === job.evaluator.sha256 &&
          receipt.workspaceSnapshotDigest === (job.workspaceSnapshot?.manifestSha256 ?? null) &&
          canonicalJson(receipt.missionFence) === canonicalJson(job.missionFence) &&
          canonicalJson(receipt.result) === canonicalJson(job.runnerResult);
        const verificationBound = (job.state === 'completed' && verification?.status === 'passed') ||
          (job.state === 'failed' && verification?.status === 'failed');
        const verifierIndependent = typeof verification?.verifierId === 'string' &&
          verification.verifierId !== receipt?.runnerId;
        const artifactBound = !job.missionTask ||
          (job.missionTask.planDigest === planDigest &&
            DIGEST.test(job.runnerResult?.artifactDigest ?? '') &&
            job.runnerResult.artifactDigest === verification?.artifactDigest);
        const outboxSettled = Array.isArray(job.missionOutbox) &&
          job.missionOutbox.every(entry => entry.deliveredAt != null);
        const pendingReason = !exactFence ? 'RUNNER_SETTLEMENT_FENCE_MISMATCH'
          : !signatureValid ? 'RUNNER_SETTLEMENT_RECEIPT_SIGNATURE_INVALID'
          : !resultBound ? 'RUNNER_SETTLEMENT_RESULT_BINDING_INVALID'
          : !verificationBound ? 'RUNNER_SETTLEMENT_VERIFICATION_INCOMPLETE'
          : !verifierIndependent ? 'RUNNER_SETTLEMENT_VERIFIER_NOT_INDEPENDENT'
          : !artifactBound ? 'RUNNER_SETTLEMENT_ARTIFACT_BINDING_INVALID'
          : !outboxSettled ? 'RUNNER_SETTLEMENT_OUTBOX_PENDING'
          : typeof verification?.evaluatorSha256 !== 'string' || typeof verification?.evidenceDigest !== 'string'
            ? 'RUNNER_SETTLEMENT_VERIFICATION_EVIDENCE_MISSING' : null;
        if (pendingReason) {
          return { status: 'pending', projectId, missionId, planDigest, runId, attemptId, generation, reason: pendingReason };
        }
        rows.push({
          jobId: job.jobId,
          receiptDigest: sha256(canonicalJson(receipt)),
          resultDigest: receipt.resultDigest,
          artifactDigest: job.runnerResult?.artifactDigest ?? null,
          verificationStatus: verification.status,
          verifierId: verification.verifierId,
          evaluatorSha256: verification.evaluatorSha256,
          evidenceDigest: verification.evidenceDigest,
          updatedAt: job.updatedAt
        });
      }
      rows.sort((left, right) => left.jobId.localeCompare(right.jobId));
      return {
        status: 'reconciled', projectId, missionId, planDigest, runId, attemptId, generation,
        jobCount: rows.length,
        receiptDigest: sha256(canonicalJson(rows))
      };
    },

    async getMissionRecoverySnapshot({ missionId } = {}) {
      assertId(missionId, 'RUNNER_MISSION_ID_REQUIRED');
      const jobs = await store.list('runner-job:');
      return jobs.filter(job => job.missionId === missionId).map(job => ({
        jobId: job.jobId, projectId: job.projectId, missionId: job.missionId,
        runId: job.runId, state: job.state, attempt: job.attempt, version: job.version,
        missionFence: job.missionFence ? clone(job.missionFence) : null,
        lease: job.lease ? { runnerId: job.lease.runnerId, expiresAt: job.lease.expiresAt } : null,
        resultDigest: job.runnerReceipt?.resultDigest ?? null,
        receiptDigest: job.runnerReceipt ? sha256(canonicalJson(job.runnerReceipt)) : null,
        verification: job.verification ? clone(job.verification) : null,
        pendingEvidence: (job.missionOutbox ?? []).filter(entry => !entry.deliveredAt).length,
        lastEvidenceSeq: (job.missionOutbox ?? []).at(-1)?.sequence ?? 0,
        updatedAt: job.updatedAt
      }));
    },

    // Minimal terminal-job projection for repairing the Runner -> Mission task
    // settlement gap. Never expose lease tokens, source contents or job arguments.
    // The cursor is an immutable job ID, so newly-created jobs cannot move an
    // already-scanned page backwards or permanently starve older settlements.
    async listMissionTaskSettlementsPage({ afterJobId = null, limit = 500 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) fail('RUNNER_SETTLEMENT_LIMIT_INVALID');
      if (afterJobId !== null && (typeof afterJobId !== 'string' || !/^[a-f0-9]{32}$/.test(afterJobId))) {
        fail('RUNNER_SETTLEMENT_CURSOR_INVALID');
      }
      const jobs = (await store.list('runner-job:'))
        .filter(job => job.missionTask &&
          ['completed', 'failed', 'needs_reconciliation'].includes(job.state) &&
          (afterJobId === null || job.jobId > afterJobId))
        .sort((a, b) => a.jobId.localeCompare(b.jobId));
      const page = jobs.slice(0, limit);
      return {
        items: page.map(job => ({
          jobId: job.jobId, projectId: job.projectId, missionId: job.missionId,
          runId: job.runId, state: job.state, missionFence: job.missionFence ? clone(job.missionFence) : null,
          missionTask: clone(job.missionTask),
          resultDigest: job.runnerReceipt?.resultDigest ?? null,
          artifactDigest: job.runnerResult?.artifactDigest ?? null,
          receiptDigest: job.runnerReceipt ? sha256(canonicalJson(job.runnerReceipt)) : null,
          verification: job.verification ? clone(job.verification) : null,
          updatedAt: job.updatedAt
        })),
        nextCursor: jobs.length > limit ? page.at(-1).jobId : null
      };
    },
    async listMissionTaskSettlements({ limit = 500 } = {}) {
      return (await this.listMissionTaskSettlementsPage({ limit })).items;
    },

    /**
     * Erase all Runner records owned by a Mission. A live runner is never
     * deleted underneath its process. Every deletion is version-checked so a
     * concurrent claim wins cleanly and forces the owner to retry erasure.
     */
    async eraseMission({ missionId } = {}) {
      assertId(missionId, 'RUNNER_MISSION_ID_REQUIRED');
      const jobs = await store.list('runner-job:');
      const owned = jobs.filter(job => job.missionId === missionId);
      let erased = 0;
      for (const candidate of owned) {
        let removed = false;
        for (let attempt = 0; attempt < maxCasRetries; attempt++) {
          const current = await read(candidate.jobId);
          if (!current || current.missionId !== missionId) {
            removed = true;
            break;
          }
          if (current.state === 'running') {
            return { erased: false, reason: 'RUNNER_JOB_ALREADY_ACTIVE', erasedJobs: erased,
              remaining: owned.length - erased };
          }
          if (await store.deleteIfVersion(jobKey(current.jobId), current.version)) {
            erased++;
            removed = true;
            break;
          }
        }
        if (!removed) {
          return { erased: false, reason: 'RUNNER_ERASURE_CONFLICT', erasedJobs: erased,
            remaining: owned.length - erased };
        }
      }
      return { erased: true, erasedJobs: erased, remaining: 0 };
    },

    async getJob(jobId) { return read(jobId); },

    /**
     * At-least-once delivery into the canonical Mission journal. The journal
     * append MUST honor idempotencyKey; a crash after append but before ack
     * deliberately retries the same event rather than losing it.
     */
    async flushMissionOutbox({ appendMissionEvent, limit = 100 } = {}) {
      if (typeof appendMissionEvent !== 'function') fail('RUNNER_MISSION_JOURNAL_ADAPTER_REQUIRED');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) fail('RUNNER_OUTBOX_LIMIT_INVALID');
      let delivered = 0;
      const jobs = await store.list('runner-job:');
      for (const job of jobs) {
        for (const entry of (job.missionOutbox ?? [])) {
          if (delivered >= limit) return { delivered, remaining: await countPending() };
          if (entry.deliveredAt) continue;
          const result = await appendMissionEvent({
            projectId: entry.projectId, missionId: entry.missionId,
            type: entry.type, payload: clone(entry.payload),
            correlationId: entry.correlationId, causationId: entry.causationId,
            idempotencyKey: entry.idempotencyKey
          });
          const journalSeq = Number.isSafeInteger(result?.event?.seq) ? result.event.seq :
            Number.isSafeInteger(result?.seq) ? result.seq : null;
          for (let attempt = 0; attempt < maxCasRetries; attempt++) {
            const current = await read(job.jobId);
            if (!current) break;
            const pending = (current.missionOutbox ?? []).find(item => item.sequence === entry.sequence);
            if (!pending || pending.deliveredAt) break;
            const next = clone(current);
            next.missionOutbox = next.missionOutbox.map(item => item.sequence === entry.sequence
              ? { ...item, deliveredAt: time(), journalSeq } : item);
            next.version = current.version + 1;
            next.updatedAt = time();
            if (await store.compareAndSwap(jobKey(job.jobId), current.version, next)) {
              delivered++;
              break;
            }
          }
        }
      }
      return { delivered, remaining: await countPending() };
    },

    async listMissionOutbox({ missionId, pendingOnly = false, limit = 500 } = {}) {
      assertId(missionId, 'RUNNER_MISSION_ID_REQUIRED');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) fail('RUNNER_OUTBOX_LIMIT_INVALID');
      const jobs = await store.list('runner-job:');
      return jobs.flatMap(job => (job.missionOutbox ?? [])
        .filter(entry => entry.missionId === missionId && (!pendingOnly || !entry.deliveredAt))
        .map(entry => clone(entry)))
        .sort((a, b) => a.sequence - b.sequence || a.createdAt.localeCompare(b.createdAt))
        .slice(0, limit);
    },
    async authorizeArtifactUpload({ jobId, runnerId, leaseToken } = {}) {
      const job = await read(jobId);
      if (!job) fail('RUNNER_JOB_NOT_FOUND');
      verifyLease(job, runnerId, leaseToken);
      if (job.state !== 'running') fail('RUNNER_ARTIFACT_UPLOAD_STATE_CONFLICT');
      if (!job.missionId || !job.missionTask?.taskId || !job.workspaceSnapshot) {
        fail('RUNNER_ARTIFACT_MISSION_BINDING_REQUIRED');
      }
      if (job.missionFence && typeof store.assertMissionFence === 'function') await store.assertMissionFence(job.missionFence);
      else if (requireMissionFence) fail('RUNNER_MISSION_FENCE_REJECTED');
      return Object.freeze({
        jobId: job.jobId, projectId: job.projectId, missionId: job.missionId,
        taskId: job.missionTask.taskId, sourceCommitSha: job.source.commitSha,
        workspaceSnapshotDigest: job.workspaceSnapshot.manifestSha256,
        runnerId: job.lease?.runnerId ?? runnerId, attempt: job.attempt
      });
    },

    async authorizeWorkspaceSnapshot({ jobId, runnerId, leaseToken } = {}) {
      const job = await read(jobId);
      if (!job) fail('RUNNER_JOB_NOT_FOUND');
      verifyLease(job, runnerId, leaseToken);
      if (job.missionFence && typeof store.assertMissionFence === 'function') await store.assertMissionFence(job.missionFence);
      else if (requireMissionFence) fail('RUNNER_MISSION_FENCE_REJECTED');
      if (!job.workspaceSnapshot) fail('RUNNER_WORKSPACE_SNAPSHOT_NOT_ATTACHED');
      return clone(job.workspaceSnapshot);
    },

    verifyReceipt(receipt) {
      if (!isRecord(receipt) || receipt.schema !== RUNNER_RECEIPT_SCHEMA ||
          receipt.keyId !== keyId || typeof receipt.signature !== 'string' ||
          !DIGEST.test(receipt.signature)) return false;
      const expected = Buffer.from(hmac(signingKey, receiptBytes(receipt)), 'hex');
      const actual = Buffer.from(receipt.signature, 'hex');
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
  });
}

