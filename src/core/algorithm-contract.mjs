/**
 * Algorithm contract bound to an executable capability package.
 * An algorithm cannot grant permission, change acceptance rules, or promote itself.
 */
import {
  CAPABILITY_NAME, SEMVER, SHA256, digestValue, fail, isRecord
} from './capability-identity.mjs';

export const ALGORITHM_CONTRACT_SCHEMA = 'nyaninja/algorithm-contract/v1';
const STATUSES = new Set([
  'discovered', 'candidate', 'verified', 'admitted', 'rejected', 'revoked', 'superseded'
]);

const text = (value, max, code) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(code);
  return value.trim();
};
const strings = (value, max, code) => {
  if (!Array.isArray(value) || value.length > max ||
      value.some(item => typeof item !== 'string' || !item.trim() || item.length > 160)) {
    fail(code);
  }
  return Object.freeze([...new Set(value.map(item => item.trim()))]);
};
const digestOrNull = (value, code) => {
  if (value == null) return null;
  if (!SHA256.test(value)) fail(code);
  return value;
};

export function createAlgorithmContract(input = {}) {
  if (!isRecord(input)) fail('ALGORITHM_CONTRACT_INVALID');
  if (input.grantsPermission === true || input.changesAcceptance === true || input.selfAdmitted === true) {
    fail('ALGORITHM_AUTHORITY_DENIED');
  }
  const algorithmId = text(input.algorithmId, 80, 'ALGORITHM_ID_INVALID');
  if (!CAPABILITY_NAME.test(algorithmId) && !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) {
    fail('ALGORITHM_ID_INVALID');
  }
  const version = text(input.version ?? '1.0.0', 32, 'ALGORITHM_VERSION_INVALID');
  if (!SEMVER.test(version)) fail('ALGORITHM_VERSION_INVALID');
  const sourceDigest = text(input.sourceDigest, 64, 'ALGORITHM_SOURCE_DIGEST_INVALID');
  if (!SHA256.test(sourceDigest)) fail('ALGORITHM_SOURCE_DIGEST_INVALID');
  const status = input.status ?? 'candidate';
  if (!STATUSES.has(status)) fail('ALGORITHM_STATUS_INVALID');
  const parents = Array.isArray(input.parentLineage) ? input.parentLineage.slice(0, 8) : [];
  for (const parent of parents) {
    if (!isRecord(parent) || !SHA256.test(parent.contractDigest ?? '') || typeof parent.algorithmId !== 'string') {
      fail('ALGORITHM_LINEAGE_INVALID');
    }
  }
  const mutations = Array.isArray(input.mutationHistory) ? input.mutationHistory.slice(0, 8) : [];
  for (const mutation of mutations) {
    if (!isRecord(mutation) || typeof mutation.kind !== 'string' || !SHA256.test(mutation.digest ?? '')) {
      fail('ALGORITHM_MUTATION_INVALID');
    }
  }
  const body = {
    schema: ALGORITHM_CONTRACT_SCHEMA,
    algorithmId,
    version,
    sourceDigest,
    parentLineage: Object.freeze(parents.map(parent => Object.freeze({
      algorithmId: parent.algorithmId,
      version: parent.version ?? null,
      contractDigest: parent.contractDigest
    }))),
    mutationHistory: Object.freeze(mutations.map(mutation => Object.freeze({
      kind: String(mutation.kind).slice(0, 80),
      digest: mutation.digest,
      note: typeof mutation.note === 'string' ? mutation.note.slice(0, 160) : null
    }))),
    inputSchema: isRecord(input.inputSchema) ? input.inputSchema : { type: 'object' },
    outputSchema: isRecord(input.outputSchema) ? input.outputSchema : { type: 'object' },
    preconditions: strings(input.preconditions ?? [], 12, 'ALGORITHM_PRECONDITIONS_INVALID'),
    postconditions: strings(input.postconditions ?? [], 12, 'ALGORITHM_POSTCONDITIONS_INVALID'),
    environment: isRecord(input.environment) ? input.environment : { isolation: 'required' },
    dependencies: strings(input.dependencies ?? [], 16, 'ALGORITHM_DEPENDENCIES_INVALID'),
    determinism: Object.freeze({
      deterministic: input.determinism?.deterministic !== false,
      seed: Number.isInteger(input.determinism?.seed) ? input.determinism.seed : 0
    }),
    resourceLimits: Object.freeze({
      timeoutMs: Number.isSafeInteger(input.resourceLimits?.timeoutMs) ? input.resourceLimits.timeoutMs : 10_000,
      maxMemoryBytes: Number.isSafeInteger(input.resourceLimits?.maxMemoryBytes)
        ? input.resourceLimits.maxMemoryBytes : 64 * 1024 * 1024,
      network: 'denied'
    }),
    benchmarkDigest: digestOrNull(input.benchmarkDigest, 'ALGORITHM_BENCHMARK_DIGEST_INVALID'),
    holdoutDigest: digestOrNull(input.holdoutDigest, 'ALGORITHM_HOLDOUT_DIGEST_INVALID'),
    observedMetrics: isRecord(input.observedMetrics) ? input.observedMetrics : {},
    failureDomains: strings(input.failureDomains ?? [], 8, 'ALGORITHM_FAILURE_DOMAINS_INVALID'),
    limitations: strings(input.limitations ?? [], 8, 'ALGORITHM_LIMITATIONS_INVALID'),
    compatibility: strings(input.compatibility ?? [], 8, 'ALGORITHM_COMPATIBILITY_INVALID'),
    verificationStatus: ['not_run', 'passed', 'failed', 'unknown'].includes(input.verificationStatus)
      ? input.verificationStatus : 'not_run',
    recoveryPath: text(input.recoveryPath ?? 'revoke_and_restore_parent', 80, 'ALGORITHM_RECOVERY_INVALID'),
    status,
    acceptanceDigest: digestOrNull(input.acceptanceDigest, 'ALGORITHM_ACCEPTANCE_DIGEST_INVALID'),
    authority: 'runtime_admission_required',
    grantsPermission: false,
    changesAcceptance: false,
    selfAdmitted: false,
    productionPromoted: false
  };
  if (input.acceptanceDigest && body.acceptanceDigest !== input.acceptanceDigest) {
    fail('ALGORITHM_ACCEPTANCE_MUTATED');
  }
  return Object.freeze({ ...body, contractDigest: digestValue(body) });
}

export function verifyAlgorithmContract(contract, { acceptanceDigest = null } = {}) {
  try {
    if (!isRecord(contract) || contract.schema !== ALGORITHM_CONTRACT_SCHEMA) return false;
    if (contract.grantsPermission !== false || contract.changesAcceptance !== false ||
        contract.selfAdmitted !== false || contract.productionPromoted !== false) {
      return false;
    }
    const rebuilt = createAlgorithmContract(contract);
    if (rebuilt.contractDigest !== contract.contractDigest) return false;
    if (acceptanceDigest && rebuilt.acceptanceDigest !== acceptanceDigest) return false;
    return true;
  } catch {
    return false;
  }
}

export function assertAlgorithmLineage(contract, knownDigests = []) {
  if (!verifyAlgorithmContract(contract)) fail('ALGORITHM_CONTRACT_UNVERIFIED');
  const known = new Set(knownDigests);
  for (const parent of contract.parentLineage) {
    if (!known.has(parent.contractDigest)) fail('ALGORITHM_LINEAGE_BROKEN');
  }
  return true;
}
