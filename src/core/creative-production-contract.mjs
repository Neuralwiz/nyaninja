/**
 * Creative production contracts on the existing Mission/task, evidence and
 * asset-inventory path. This module describes identities, receipts and
 * capability metadata. It does not schedule work or execute a second lifecycle.
 */
import { createHash } from 'node:crypto';

export const CREATIVE_TASK_SCHEMA = 'nyaninja/creative-task/v1';
export const NEURAL_RECEIPT_SCHEMA = 'nyaninja/neural-receipt/v1';
export const LABORATORY_RECEIPT_SCHEMA = 'nyaninja/laboratory-receipt/v1';
export const CREATIVE_CHECKPOINT_SCHEMA = 'nyaninja/creative-checkpoint/v1';
export const CREATIVE_JOB_RECORD_SCHEMA = 'nyaninja/creative-job-record/v1';

export const UNKNOWN = 'unknown';
export const NOT_RUN = 'not_run';

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function unknownIfMissing(value) {
  if (value === undefined || value === null || value === '') return UNKNOWN;
  return value;
}

export function assertSha256(value, code = 'CREATIVE_DIGEST_INVALID') {
  if (typeof value !== 'string' || !SHA256.test(value)) fail(code);
  return value;
}

export function assertId(value, code = 'CREATIVE_ID_INVALID') {
  if (typeof value !== 'string' || !ID.test(value)) fail(code);
  return value;
}

function stringList(value, code, maxItems = 16, maxLen = 80) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) fail(code);
  return value.map(item => {
    if (typeof item !== 'string' || !item.trim() || item.length > maxLen) fail(code);
    return item.trim();
  });
}

function digestList(value, code) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) fail(code);
  return value.map(item => assertSha256(item, code));
}

/**
 * Optional creative fields on an existing Mission task. Absent creative context
 * leaves ordinary engineering tasks unchanged.
 */
export function normalizeCreativeTaskContext(value) {
  if (value === undefined) return null;
  if (!isRecord(value) || value.schema !== CREATIVE_TASK_SCHEMA) fail('CREATIVE_TASK_SCHEMA_INVALID');
  const requirements = typeof value.requirements === 'string' ? value.requirements.trim() : '';
  if (!requirements || requirements.length > 4000) fail('CREATIVE_TASK_REQUIREMENTS_INVALID');
  const budgetUsd = value.authorizedBudgetUsd;
  if (budgetUsd !== undefined && (typeof budgetUsd !== 'number' || !Number.isFinite(budgetUsd) || budgetUsd < 0 || budgetUsd > 1_000_000)) {
    fail('CREATIVE_TASK_BUDGET_INVALID');
  }
  return Object.freeze({
    schema: CREATIVE_TASK_SCHEMA,
    assetId: value.assetId == null ? null : assertId(value.assetId, 'CREATIVE_TASK_ASSET_ID_INVALID'),
    assetRevision: value.assetRevision == null ? null : assertSha256(value.assetRevision, 'CREATIVE_TASK_ASSET_REVISION_INVALID'),
    requirements,
    inputArtifactDigests: digestList(value.inputArtifactDigests, 'CREATIVE_TASK_INPUT_DIGEST_INVALID'),
    requiredCapabilities: stringList(value.requiredCapabilities, 'CREATIVE_TASK_CAPABILITIES_INVALID', 16, 64),
    expectedOutputTypes: stringList(value.expectedOutputTypes, 'CREATIVE_TASK_OUTPUT_TYPES_INVALID', 8, 64),
    qualityConstraints: isRecord(value.qualityConstraints) ? Object.freeze({ ...value.qualityConstraints }) : Object.freeze({}),
    resourceRequirements: isRecord(value.resourceRequirements) ? Object.freeze({ ...value.resourceRequirements }) : Object.freeze({}),
    authorizedBudgetUsd: budgetUsd ?? null,
    executionStatus: typeof value.executionStatus === 'string' ? value.executionStatus.slice(0, 40) : 'pending',
    verificationStatus: typeof value.verificationStatus === 'string' ? value.verificationStatus.slice(0, 40) : NOT_RUN,
    recovery: isRecord(value.recovery) ? Object.freeze({ ...value.recovery }) : Object.freeze({}),
    evidenceRefs: stringList(value.evidenceRefs, 'CREATIVE_TASK_EVIDENCE_INVALID', 24, 128)
  });
}

export function validateCreativeTaskContext(context) {
  if (!isRecord(context) || context.creative === undefined) return null;
  return normalizeCreativeTaskContext(context.creative);
}

export function createLicenseDecision({
  codeLicense = UNKNOWN,
  weightLicense = UNKNOWN,
  providerTerms = UNKNOWN,
  outputRights = UNKNOWN,
  commercialUseRequired = true,
  commercialUseAllowed = UNKNOWN,
  region = UNKNOWN,
  sources = []
} = {}) {
  const eligibility = commercialUseRequired !== true
    ? 'not_required'
    : commercialUseAllowed === true
      ? 'eligible'
      : commercialUseAllowed === false
        ? 'ineligible'
        : UNKNOWN;
  return Object.freeze({
    codeLicense: unknownIfMissing(codeLicense),
    weightLicense: unknownIfMissing(weightLicense),
    providerTerms: unknownIfMissing(providerTerms),
    outputRights: unknownIfMissing(outputRights),
    commercialUseRequired: commercialUseRequired === true,
    commercialUseAllowed: commercialUseAllowed === true ? true : commercialUseAllowed === false ? false : UNKNOWN,
    eligibility,
    region: unknownIfMissing(region),
    sources: Array.isArray(sources) ? sources.filter(item => typeof item === 'string').slice(0, 8) : []
  });
}

export function assertLicenseEligible(decision) {
  if (!decision || decision.eligibility === 'ineligible') fail('CREATIVE_LICENSE_INELIGIBLE');
  if (decision.commercialUseRequired === true && decision.eligibility !== 'eligible') {
    fail('CREATIVE_LICENSE_ELIGIBILITY_UNKNOWN');
  }
  return decision;
}

export function createNeuralReceipt(input = {}) {
  const startedAt = unknownIfMissing(input.startedAt);
  const finishedAt = unknownIfMissing(input.finishedAt);
  const durationMs = Number.isFinite(input.durationMs) ? input.durationMs : UNKNOWN;
  return Object.freeze({
    schema: NEURAL_RECEIPT_SCHEMA,
    schemaVersion: 1,
    missionId: unknownIfMissing(input.missionId),
    taskId: unknownIfMissing(input.taskId),
    executionClaim: unknownIfMissing(input.executionClaim),
    provider: unknownIfMissing(input.provider),
    providerJobId: unknownIfMissing(input.providerJobId),
    modelName: unknownIfMissing(input.modelName),
    modelVersion: unknownIfMissing(input.modelVersion),
    modelWeightDigest: unknownIfMissing(input.modelWeightDigest),
    inputArtifactDigests: Array.isArray(input.inputArtifactDigests) ? [...input.inputArtifactDigests] : [],
    generationParameters: isRecord(input.generationParameters) ? Object.freeze({ ...input.generationParameters }) : Object.freeze({}),
    outputArtifactDigests: Array.isArray(input.outputArtifactDigests) ? [...input.outputArtifactDigests] : [],
    outputFormat: unknownIfMissing(input.outputFormat),
    startedAt,
    finishedAt,
    durationMs,
    estimatedCostUsd: Number.isFinite(input.estimatedCostUsd) ? input.estimatedCostUsd : UNKNOWN,
    reservedCostUsd: Number.isFinite(input.reservedCostUsd) ? input.reservedCostUsd : UNKNOWN,
    settledCostUsd: Number.isFinite(input.settledCostUsd) ? input.settledCostUsd : UNKNOWN,
    currency: input.currency === 'USD' ? 'USD' : UNKNOWN,
    license: input.license ?? createLicenseDecision(),
    dataProcessingRegion: unknownIfMissing(input.dataProcessingRegion),
    verificationRefs: Array.isArray(input.verificationRefs) ? [...input.verificationRefs] : [],
    status: unknownIfMissing(input.status),
    failureClass: input.failureClass ?? null
  });
}

export function createLaboratoryReceipt(input = {}) {
  return Object.freeze({
    schema: LABORATORY_RECEIPT_SCHEMA,
    schemaVersion: 1,
    missionId: unknownIfMissing(input.missionId),
    taskId: unknownIfMissing(input.taskId),
    executionClaim: unknownIfMissing(input.executionClaim),
    laboratoryIdentity: unknownIfMissing(input.laboratoryIdentity),
    containerInstanceId: unknownIfMissing(input.containerInstanceId),
    containerImageId: unknownIfMissing(input.containerImageId),
    containerImageDigest: unknownIfMissing(input.containerImageDigest),
    environmentCompatibilityFingerprint: unknownIfMissing(input.environmentCompatibilityFingerprint),
    os: unknownIfMissing(input.os),
    architecture: unknownIfMissing(input.architecture),
    packageManifestDigest: unknownIfMissing(input.packageManifestDigest),
    tools: Array.isArray(input.tools) ? input.tools.slice(0, 24) : [],
    lockfileDigests: Array.isArray(input.lockfileDigests) ? input.lockfileDigests.slice(0, 8) : [],
    inputArtifactDigests: Array.isArray(input.inputArtifactDigests) ? [...input.inputArtifactDigests] : [],
    scriptDigest: unknownIfMissing(input.scriptDigest),
    outputArtifactDigests: Array.isArray(input.outputArtifactDigests) ? [...input.outputArtifactDigests] : [],
    durationMs: Number.isFinite(input.durationMs) ? input.durationMs : UNKNOWN,
    exitStatus: Number.isInteger(input.exitStatus) ? input.exitStatus : UNKNOWN,
    resourceConsumption: isRecord(input.resourceConsumption) ? Object.freeze({ ...input.resourceConsumption }) : UNKNOWN,
    snapshotHandle: unknownIfMissing(input.snapshotHandle),
    snapshotCompatibility: unknownIfMissing(input.snapshotCompatibility),
    workspaceRevision: Number.isSafeInteger(input.workspaceRevision) ? input.workspaceRevision : UNKNOWN,
    verificationRefs: Array.isArray(input.verificationRefs) ? [...input.verificationRefs] : [],
    status: unknownIfMissing(input.status)
  });
}

export function createCreativeJobRecord(input = {}) {
  return Object.freeze({
    schema: CREATIVE_JOB_RECORD_SCHEMA,
    jobKey: assertSha256(input.jobKey, 'CREATIVE_JOB_KEY_INVALID'),
    missionId: unknownIfMissing(input.missionId),
    taskId: unknownIfMissing(input.taskId),
    executionClaim: unknownIfMissing(input.executionClaim),
    inputDigest: unknownIfMissing(input.inputDigest),
    provider: unknownIfMissing(input.provider),
    modelName: unknownIfMissing(input.modelName),
    modelVersion: unknownIfMissing(input.modelVersion),
    providerJobId: unknownIfMissing(input.providerJobId),
    reservationId: unknownIfMissing(input.reservationId),
    status: unknownIfMissing(input.status),
    outputSha256: input.outputSha256 == null ? null : assertSha256(input.outputSha256),
    updatedAt: unknownIfMissing(input.updatedAt)
  });
}

export function creativeJobKey({ missionId, taskId, inputDigest, provider, modelName }) {
  return sha256Hex(JSON.stringify([
    missionId ?? null, taskId ?? null, inputDigest ?? null, provider ?? null, modelName ?? null
  ]));
}

export function creativeJobPath(jobKey) {
  return 'assets/creative-jobs/' + assertSha256(jobKey, 'CREATIVE_JOB_KEY_INVALID') + '.json';
}

/**
 * Checkpoint binding. Recoverable only after Mission journal identity and
 * snapshot/workspace bindings exist. Atomicity across DO storage and the
 * snapshot service is not claimed.
 */
export function createCreativeCheckpoint(input = {}) {
  const pending = input.phase !== 'committed';
  const snapshotHandle = unknownIfMissing(input.snapshotHandle);
  const workspaceManifestDigest = input.workspaceManifestDigest == null
    ? UNKNOWN : assertSha256(input.workspaceManifestDigest, 'CREATIVE_CHECKPOINT_WORKSPACE_DIGEST_INVALID');
  const recoverable = pending !== true &&
    snapshotHandle !== UNKNOWN &&
    workspaceManifestDigest !== UNKNOWN &&
    typeof input.missionId === 'string' &&
    Number.isSafeInteger(input.journalSequence);
  return Object.freeze({
    schema: CREATIVE_CHECKPOINT_SCHEMA,
    phase: pending ? 'pending' : 'committed',
    recoverable,
    missionId: unknownIfMissing(input.missionId),
    missionGeneration: Number.isSafeInteger(input.missionGeneration) ? input.missionGeneration : UNKNOWN,
    journalSequence: Number.isSafeInteger(input.journalSequence) ? input.journalSequence : UNKNOWN,
    taskState: unknownIfMissing(input.taskState),
    executionFence: unknownIfMissing(input.executionFence),
    workspaceRevision: Number.isSafeInteger(input.workspaceRevision) ? input.workspaceRevision : UNKNOWN,
    workspaceManifestDigest,
    containerImageDigest: unknownIfMissing(input.containerImageDigest),
    environmentCompatibilityFingerprint: unknownIfMissing(input.environmentCompatibilityFingerprint),
    snapshotHandle,
    snapshotCreatedAt: unknownIfMissing(input.snapshotCreatedAt),
    snapshotExpiresAt: unknownIfMissing(input.snapshotExpiresAt),
    snapshotRetention: unknownIfMissing(input.snapshotRetention),
    externalJobs: Array.isArray(input.externalJobs) ? input.externalJobs.slice(0, 16) : [],
    artifactDigests: Array.isArray(input.artifactDigests) ? input.artifactDigests.slice(0, 16) : [],
    reconstruction: input.reconstruction === true
  });
}

export function assertCheckpointCompatible(checkpoint, observed) {
  if (!checkpoint || checkpoint.schema !== CREATIVE_CHECKPOINT_SCHEMA) fail('CREATIVE_CHECKPOINT_INVALID');
  if (checkpoint.recoverable !== true) fail('CREATIVE_CHECKPOINT_NOT_RECOVERABLE');
  if (observed?.missionId && checkpoint.missionId !== observed.missionId) fail('CREATIVE_CHECKPOINT_MISSION_MISMATCH');
  if (Number.isSafeInteger(observed?.missionGeneration) && checkpoint.missionGeneration !== observed.missionGeneration) {
    fail('CREATIVE_CHECKPOINT_GENERATION_STALE');
  }
  if (observed?.workspaceManifestDigest && checkpoint.workspaceManifestDigest !== observed.workspaceManifestDigest) {
    fail('CREATIVE_CHECKPOINT_WORKSPACE_MISMATCH');
  }
  if (observed?.environmentCompatibilityFingerprint &&
      checkpoint.environmentCompatibilityFingerprint !== UNKNOWN &&
      checkpoint.environmentCompatibilityFingerprint !== observed.environmentCompatibilityFingerprint) {
    fail('CREATIVE_CHECKPOINT_ENVIRONMENT_INCOMPATIBLE');
  }
  return checkpoint;
}

export function classifyProviderFailure(error) {
  const code = String(error?.code || error?.message || 'CREATIVE_PROVIDER_FAILED');
  if (/TIMEOUT|ETIMEDOUT|ABORT/i.test(code)) return 'timeout';
  if (/CANCEL/i.test(code)) return 'cancelled';
  if (/LICENSE/i.test(code)) return 'license';
  if (/BUDGET|COST/i.test(code)) return 'budget';
  if (/UNAVAILABLE|NOT_CONFIGURED|401|403/i.test(code)) return 'unavailable';
  if (/UNKNOWN/i.test(code)) return 'unknown_outcome';
  return 'provider_failed';
}

export const CREATIVE_CAPABILITY_CATALOG = Object.freeze([
  Object.freeze({
    id: 'neural.geometry.generate',
    tool: 'neural_geometry_generate',
    inputs: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/avif']),
    outputs: Object.freeze(['model/gltf-binary']),
    compute: 'hosted-gpu',
    verification: Object.freeze(['neural-receipt', 'asset-doctor'])
  }),
  Object.freeze({
    id: 'laboratory.mesh.inspect',
    tool: 'laboratory_mesh_inspect',
    inputs: Object.freeze(['model/gltf-binary']),
    outputs: Object.freeze(['application/json']),
    compute: 'cpu-laboratory',
    verification: Object.freeze(['laboratory-receipt'])
  }),
  Object.freeze({
    id: 'asset.doctor.inspect',
    tool: 'creative_asset_doctor',
    inputs: Object.freeze(['model/gltf-binary']),
    outputs: Object.freeze(['application/json']),
    compute: 'worker',
    verification: Object.freeze(['asset-doctor'])
  }),
  Object.freeze({
    id: 'asset.promote',
    tool: 'creative_asset_promote',
    inputs: Object.freeze(['model/gltf-binary']),
    outputs: Object.freeze(['model/gltf-binary']),
    compute: 'worker',
    verification: Object.freeze(['asset-doctor', 'inventory-hash'])
  }),
  Object.freeze({
    id: 'construction.graph',
    tool: 'chat_asset_compile_graph',
    inputs: Object.freeze(['application/json']),
    outputs: Object.freeze(['model/gltf-binary']),
    compute: 'worker',
    verification: Object.freeze(['asset-doctor'])
  }),
  Object.freeze({
    id: 'construction.factory',
    tool: 'chat_asset_produce',
    inputs: Object.freeze(['text/plain']),
    outputs: Object.freeze(['model/gltf-binary']),
    compute: 'worker',
    verification: Object.freeze(['asset-doctor']),
    note: 'Explicit legacy recipe prototype only. Never a silent substitute for neural generation.'
  })
]);
