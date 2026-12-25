/**
 * Execution-environment identity composed from existing Worker, container and
 * computer observations. A successful Worker deployment does not prove that an
 * already running container has the new image. This is not a second memory
 * store, not permission and not authorization to destroy a container.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const EXECUTION_IDENTITY_SCHEMA = 'nyaninja/execution-identity/v1';
export const PREVIEW_IMPLEMENTATION_ID = 'glb-preview-png-capture-v1';
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const clip = (value, max = 120) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

function toolchainDigest(observation) {
  if (SHA256.test(observation?.toolchainIdentity ?? '')) return observation.toolchainIdentity;
  if (SHA256.test(observation?.imageIdentity ?? '')) return observation.imageIdentity;
  return null;
}

function executableAvailable(observation, name) {
  const rows = Array.isArray(observation?.toolchain) ? observation.toolchain : [];
  return rows.some(row => row?.name === name && row?.available === true);
}

export function composeExecutionIdentity({
  workerRevision = null,
  workerVersionId = null,
  containerImageDigest = null,
  containerImageDigestSource = 'unknown',
  containerInstanceId = null,
  containerStartedWorkerRevision = null,
  laboratoryWorldId = null,
  toolchainIdentity = null,
  previewScriptSha256 = null,
  workspaceRevision = null,
  blenderAvailable = false,
  observation = null
} = {}) {
  const observed = isRecord(observation) ? observation : {};
  const body = {
    schema: EXECUTION_IDENTITY_SCHEMA,
    workerRevision: COMMIT.test(workerRevision ?? '') ? workerRevision.toLowerCase() : clip(observed.workerRevision, 40),
    workerVersionId: clip(workerVersionId ?? observed.workerVersionId, 80),
    containerImageDigest: SHA256.test(containerImageDigest ?? '') ? containerImageDigest
      : SHA256.test(observed.containerImageDigest ?? '') ? observed.containerImageDigest : null,
    containerImageDigestSource: clip(containerImageDigestSource !== 'unknown'
      ? containerImageDigestSource
      : observed.containerImageDigestSource, 40) ?? 'unknown',
    containerInstanceId: clip(containerInstanceId ?? observed.containerInstanceId, 80),
    containerStartedWorkerRevision: COMMIT.test(containerStartedWorkerRevision ?? '')
      ? containerStartedWorkerRevision.toLowerCase()
      : clip(observed.containerStartedWorkerRevision, 40),
    laboratoryWorldId: clip(laboratoryWorldId ?? observed.laboratoryWorldId, 80),
    toolchainIdentity: SHA256.test(toolchainIdentity ?? '') ? toolchainIdentity : toolchainDigest(observed),
    previewScriptSha256: SHA256.test(previewScriptSha256 ?? '') ? previewScriptSha256
      : SHA256.test(observed.previewScriptSha256 ?? '') ? observed.previewScriptSha256 : null,
    workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision
      : Number.isSafeInteger(observed.workspaceRevision) ? observed.workspaceRevision : null,
    blenderAvailable: blenderAvailable === true || observed.blenderAvailable === true || executableAvailable(observed, 'blender'),
    previewImplementationId: PREVIEW_IMPLEMENTATION_ID
  };
  if (body.containerImageDigestSource === 'observed_preview_script' ||
      body.containerImageDigestSource === 'toolchain' ||
      (SHA256.test(body.containerImageDigest ?? '') && (
        body.containerImageDigest === body.previewScriptSha256 ||
        body.containerImageDigest === body.toolchainIdentity
      ))) {
    body.containerImageDigest = null;
    body.containerImageDigestSource = 'unknown';
  }
  if (!SHA256.test(body.containerImageDigest ?? '')) {
    body.containerImageDigest = null;
    body.containerImageDigestSource = 'unknown';
  }
  const workerContainerMismatch = Boolean(
    body.workerRevision && body.containerStartedWorkerRevision &&
    body.workerRevision !== body.containerStartedWorkerRevision
  );
  return Object.freeze({
    ...body,
    workerContainerMismatch,
    digest: digest(body)
  });
}

export function inspectExecutionCompatibility(identity, { requiredExecutables = ['blender'] } = {}) {
  if (!isRecord(identity) || identity.schema !== EXECUTION_IDENTITY_SCHEMA) {
    return Object.freeze({ compatible: false, reason: 'EXECUTION_IDENTITY_INVALID', missing: [] });
  }
  const missing = [];
  for (const name of requiredExecutables) {
    if (name === 'blender' && identity.blenderAvailable !== true) missing.push('blender');
    if (name === 'glb-preview.py' && !SHA256.test(identity.previewScriptSha256 ?? '')) missing.push('glb-preview.py');
  }
  if (missing.length) {
    return Object.freeze({
      compatible: false,
      reason: 'EXECUTION_CAPABILITY_MISSING',
      missing: Object.freeze(missing),
      workerContainerMismatch: identity.workerContainerMismatch === true
    });
  }
  if (identity.workerContainerMismatch === true) {
    return Object.freeze({
      compatible: true,
      reason: 'COMPATIBLE_OLDER_CONTAINER',
      missing: Object.freeze([]),
      workerContainerMismatch: true
    });
  }
  return Object.freeze({
    compatible: true,
    reason: null,
    missing: Object.freeze([]),
    workerContainerMismatch: false
  });
}

const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CLAIM_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export function composeComputationCompatibility(identity) {
  if (!isRecord(identity) || identity.schema !== EXECUTION_IDENTITY_SCHEMA) {
    throw new Error('COMPUTATION_COMPATIBILITY_INVALID');
  }
  const body = {
    schema: 'nyaninja/computation-compatibility/v1',
    toolchainIdentity: SHA256.test(identity.toolchainIdentity ?? '') ? identity.toolchainIdentity : null,
    previewScriptSha256: SHA256.test(identity.previewScriptSha256 ?? '') ? identity.previewScriptSha256 : null,
    blenderAvailable: identity.blenderAvailable === true,
    workspaceRevision: Number.isSafeInteger(identity.workspaceRevision) ? identity.workspaceRevision : null,
    laboratoryWorldId: clip(identity.laboratoryWorldId, 80)
  };
  return Object.freeze({
    ...body,
    digest: digest(body)
  });
}

/**
 * Bind Mission, lease, repository, candidate and artifact identities onto the
 * existing execution-environment identity. This is not a second identity store.
 */
export function composeBoundExecutionIdentity({
  executionIdentity,
  missionId = null,
  taskId = null,
  claimId = null,
  runId = null,
  attemptId = null,
  leaseGeneration = null,
  repository = null,
  commitSha = null,
  environmentGenomeDigest = null,
  candidateId = null,
  patchSha256 = null,
  artifactDigests = []
} = {}) {
  if (!isRecord(executionIdentity) || executionIdentity.schema !== EXECUTION_IDENTITY_SCHEMA ||
      !SHA256.test(executionIdentity.digest ?? '')) {
    throw new Error('BOUND_EXECUTION_IDENTITY_INVALID');
  }
  const artifacts = Array.isArray(artifactDigests)
    ? artifactDigests.filter(value => SHA256.test(value ?? '')).slice(0, 16)
    : [];
  const body = {
    schema: 'nyaninja/bound-execution-identity/v1',
    executionDigest: executionIdentity.digest,
    workerRevision: executionIdentity.workerRevision ?? null,
    containerInstanceId: executionIdentity.containerInstanceId ?? null,
    containerStartedWorkerRevision: executionIdentity.containerStartedWorkerRevision ?? null,
    laboratoryWorldId: executionIdentity.laboratoryWorldId ?? null,
    workspaceRevision: Number.isSafeInteger(executionIdentity.workspaceRevision)
      ? executionIdentity.workspaceRevision : null,
    missionId: typeof missionId === 'string' && MISSION_ID.test(missionId) ? missionId : null,
    taskId: typeof taskId === 'string' && TASK_ID.test(taskId) ? taskId : null,
    claimId: typeof claimId === 'string' && CLAIM_ID.test(claimId) ? claimId : null,
    runId: clip(runId, 80),
    attemptId: clip(attemptId, 80),
    leaseGeneration: Number.isSafeInteger(leaseGeneration) ? leaseGeneration : null,
    repository: typeof repository === 'string' && REPOSITORY.test(repository) ? repository : null,
    commitSha: COMMIT.test(commitSha ?? '') ? commitSha.toLowerCase() : null,
    environmentGenomeDigest: SHA256.test(environmentGenomeDigest ?? '') ? environmentGenomeDigest : null,
    candidateId: clip(candidateId, 64),
    patchSha256: SHA256.test(patchSha256 ?? '') ? patchSha256 : null,
    artifactDigests: Object.freeze(artifacts)
  };
  return Object.freeze({
    ...body,
    digest: digest(body)
  });
}

export function inspectBoundExecutionIdentity(bound, required = {}) {
  if (!isRecord(bound) || bound.schema !== 'nyaninja/bound-execution-identity/v1' || !SHA256.test(bound.digest ?? '')) {
    return Object.freeze({ ok: false, reason: 'BOUND_EXECUTION_IDENTITY_INVALID' });
  }
  const fields = ['missionId', 'taskId', 'claimId', 'runId', 'attemptId', 'repository', 'commitSha', 'candidateId', 'patchSha256'];
  for (const field of fields) {
    if (required[field] == null) continue;
    if (bound[field] !== required[field]) {
      return Object.freeze({ ok: false, reason: 'BOUND_EXECUTION_IDENTITY_MISMATCH', field });
    }
  }
  if (required.leaseGeneration != null && bound.leaseGeneration !== required.leaseGeneration) {
    return Object.freeze({ ok: false, reason: 'BOUND_EXECUTION_IDENTITY_MISMATCH', field: 'leaseGeneration' });
  }
  if (required.requireCommittedTask === true && (!bound.taskId || !bound.claimId || !bound.missionId)) {
    return Object.freeze({ ok: false, reason: 'BOUND_EXECUTION_TASK_IDENTITY_REQUIRED' });
  }
  return Object.freeze({ ok: true, reason: null });
}

export function inspectContainerReplacement({
  running = false,
  activeRunnerJobs = 0,
  snapshotPresent = false,
  projectDataDurable = false
} = {}) {
  const busy = running === true && Number(activeRunnerJobs) > 0;
  return Object.freeze({
    schema: 'nyaninja/container-replacement-inspection/v1',
    autoDestroy: false,
    running: running === true,
    activeRunnerJobs: Number.isInteger(activeRunnerJobs) ? activeRunnerJobs : 0,
    snapshotPresent: snapshotPresent === true,
    projectDataDurable: projectDataDurable === true,
    replacementSafe: running !== true && snapshotPresent === true && projectDataDurable === true,
    reason: busy ? 'CONTAINER_ACTIVE_EXECUTION'
      : running === true ? 'CONTAINER_STILL_RUNNING'
      : snapshotPresent !== true ? 'CONTAINER_SNAPSHOT_ABSENT'
      : projectDataDurable !== true ? 'PROJECT_DATA_NOT_DURABLE'
      : null
  });
}
