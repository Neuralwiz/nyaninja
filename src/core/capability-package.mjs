/**
 * Immutable executable capability packages.
 * Descriptive skill memory stays reference-only. Runtime admission is separate.
 */
import {
  CAPABILITY_NAME, SEMVER, SHA256, contentDigest, digestValue, fail, hashFileRecords, isRecord
} from './capability-identity.mjs';

export const EXECUTABLE_CAPABILITY_PACKAGE_SCHEMA = 'nyaninja/executable-capability-package/v1';
const RUNTIME_TYPES = new Set(['isolated_node', 'composition', 'trusted_host']);
const LIFECYCLES = new Set(['verified', 'admitted', 'revoked', 'superseded']);

export function createExecutableCapabilityPackage({
  name,
  version = '1.0.0',
  capabilityId = null,
  files,
  entrypoint,
  runtimeType,
  inputSchema = { type: 'object' },
  outputSchema = { type: 'object' },
  dependencies = [],
  environmentDigest,
  observableEffects = [],
  allowedResources = { timeoutMs: 10_000, network: 'denied' },
  projectId,
  applicability = {},
  sourceMissionId = null,
  sourceTaskId = null,
  sourceClaimId = null,
  verificationContractDigest,
  evidenceDigest,
  lifecycle = 'verified',
  revocationGeneration = 0,
  falsificationConditions = [],
  reverificationConditions = [],
  composition = null,
  algorithm = null,
  algorithmContractDigest = null
} = {}) {
  if (typeof name !== 'string' || !CAPABILITY_NAME.test(name)) fail('CAPABILITY_PACKAGE_NAME_INVALID');
  if (typeof version !== 'string' || !SEMVER.test(version)) fail('CAPABILITY_PACKAGE_VERSION_INVALID');
  if (!RUNTIME_TYPES.has(runtimeType)) fail('CAPABILITY_PACKAGE_RUNTIME_INVALID');
  if (!LIFECYCLES.has(lifecycle)) fail('CAPABILITY_PACKAGE_LIFECYCLE_INVALID');
  if (typeof projectId !== 'string' || !projectId.trim()) fail('CAPABILITY_PACKAGE_PROJECT_INVALID');
  if (!SHA256.test(environmentDigest ?? '') || !SHA256.test(verificationContractDigest ?? '') ||
      !SHA256.test(evidenceDigest ?? '')) {
    fail('CAPABILITY_PACKAGE_DIGEST_INVALID');
  }
  const hashed = runtimeType === 'composition' ? [] : hashFileRecords(files);
  if (runtimeType !== 'composition') {
    if (typeof entrypoint !== 'string' || !hashed.some(file => file.path === entrypoint)) {
      fail('CAPABILITY_PACKAGE_ENTRYPOINT_INVALID');
    }
  }
  const executableDigest = runtimeType === 'composition'
    ? digestValue({ runtimeType, composition })
    : contentDigest(hashed);
  const body = {
    schema: EXECUTABLE_CAPABILITY_PACKAGE_SCHEMA,
    capabilityId: capabilityId ?? digestValue({ name, version, executableDigest }).slice(0, 32),
    name,
    version,
    executableDigest,
    entrypoint: runtimeType === 'composition' ? null : entrypoint,
    runtimeType,
    files: hashed.map(({ path, sha256 }) => ({ path, sha256 })),
    inputSchema,
    outputSchema,
    dependencies: Array.isArray(dependencies) ? dependencies.slice(0, 16) : [],
    environmentDigest,
    observableEffects: Array.isArray(observableEffects) ? observableEffects.slice(0, 12) : [],
    allowedResources,
    projectId: projectId.trim(),
    applicability: {
      domain: applicability.domain ?? 'engineering',
      preconditions: applicability.preconditions ?? [],
      scope: applicability.scope ?? 'project'
    },
    sourceMissionId,
    sourceTaskId,
    sourceClaimId,
    verificationContractDigest,
    evidenceDigest,
    lifecycle,
    revocationGeneration: Number.isInteger(revocationGeneration) ? revocationGeneration : 0,
    falsificationConditions: Array.isArray(falsificationConditions) ? falsificationConditions.slice(0, 8) : [],
    reverificationConditions: Array.isArray(reverificationConditions) ? reverificationConditions.slice(0, 8) : [],
    composition: runtimeType === 'composition' ? composition : null,
    authority: 'runtime_admission_required',
    grantsPermission: false,
    ...(algorithm && typeof algorithm === 'object' ? {
      algorithm: {
        identity: algorithm.identity ?? null,
        version: algorithm.version ?? null,
        sourceDigest: algorithm.sourceDigest ?? null,
        parentLineage: Array.isArray(algorithm.parentLineage) ? algorithm.parentLineage.slice(0, 8) : [],
        applicability: algorithm.applicability ?? {},
        benchmarkEvidence: algorithm.benchmarkEvidence ?? null,
        verificationEvidence: algorithm.verificationEvidence ?? null,
        limitations: Array.isArray(algorithm.limitations) ? algorithm.limitations.slice(0, 8) : [],
        recoveryPath: algorithm.recoveryPath ?? 'rankMissionTools'
      }
    } : {})
  };
  // Optional binding keeps historical package identities stable when no algorithm contract is attached.
  if (algorithmContractDigest != null) {
    if (!SHA256.test(algorithmContractDigest)) fail('CAPABILITY_PACKAGE_ALGORITHM_DIGEST_INVALID');
    body.algorithmContractDigest = algorithmContractDigest;
  }
  return Object.freeze({
    ...body,
    identity: digestValue(body),
    content: runtimeType === 'composition' ? Object.freeze([]) : Object.freeze(hashed)
  });
}

export function verifyExecutableCapabilityPackage(pkg) {
  try {
    if (!isRecord(pkg) || pkg.schema !== EXECUTABLE_CAPABILITY_PACKAGE_SCHEMA || !SHA256.test(pkg.identity ?? '')) {
      return false;
    }
    const files = Array.isArray(pkg.content) ? pkg.content : pkg.files;
    if (pkg.runtimeType !== 'composition' && (!Array.isArray(files) || files.some(file => typeof file?.content !== 'string'))) {
      return false;
    }
    const rebuilt = createExecutableCapabilityPackage({
      ...pkg,
      files
    });
    return rebuilt.identity === pkg.identity && rebuilt.executableDigest === pkg.executableDigest;
  } catch {
    return false;
  }
}

export function packageDescriptor(pkg) {
  if (!pkg || pkg.schema !== EXECUTABLE_CAPABILITY_PACKAGE_SCHEMA) fail('CAPABILITY_PACKAGE_INVALID');
  return Object.freeze({
    name: pkg.name,
    version: pkg.version,
    capabilityId: pkg.capabilityId,
    identity: pkg.identity,
    executableDigest: pkg.executableDigest,
    runtimeType: pkg.runtimeType,
    observableEffects: pkg.observableEffects,
    applicability: pkg.applicability,
    lifecycle: pkg.lifecycle,
    revocationGeneration: pkg.revocationGeneration,
    environmentDigest: pkg.environmentDigest,
    projectId: pkg.projectId,
    algorithmContractDigest: pkg.algorithmContractDigest ?? null,
    authority: 'descriptor_only',
    grantsPermission: false
  });
}

export function revokeExecutableCapabilityPackage(pkg, reason = 'revoked') {
  if (!pkg || pkg.schema !== EXECUTABLE_CAPABILITY_PACKAGE_SCHEMA) fail('CAPABILITY_PACKAGE_INVALID');
  const next = createExecutableCapabilityPackage({
    ...pkg,
    files: pkg.content,
    lifecycle: 'revoked',
    revocationGeneration: (pkg.revocationGeneration ?? 0) + 1
  });
  return Object.freeze({ ...next, revokeReason: String(reason).slice(0, 120), revoked: true });
}
