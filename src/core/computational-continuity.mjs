/**
 * Computational continuity across Missions and container lifecycles.
 * Reuses existing action memory, worlds, leases and evidence. This is not a
 * second Operator, scheduler or memory store. Filesystem restore never
 * preserves processes or memory.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { inspectActionReuse } from './action-memory.mjs';
import { deriveMissionConcurrencyBudget, MAX_RUNNING_JOBS, MAX_TERMINAL_BATCH_PARALLELISM } from './mission-concurrency-budget.mjs';

export const COMPUTATIONAL_CONTINUITY_SCHEMA = 'nyaninja/computational-continuity/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

export function createContinuityIdentity({
  projectId,
  sourceRevision,
  environmentDigest,
  toolchainDigest,
  policyDigest
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) fail('CONTINUITY_PROJECT_INVALID');
  if (typeof sourceRevision !== 'string' || !sourceRevision) fail('CONTINUITY_SOURCE_REVISION_INVALID');
  if (![environmentDigest, toolchainDigest, policyDigest].every(value => SHA256.test(value ?? ''))) {
    fail('CONTINUITY_DIGEST_INVALID');
  }
  const body = {
    schema: 'nyaninja/computational-continuity-identity/v1',
    projectId: projectId.trim(),
    sourceRevision,
    environmentDigest,
    toolchainDigest,
    policyDigest
  };
  return Object.freeze({ ...body, identity: digest(body) });
}

export function inspectContinuityReuse({ record, identity, expected } = {}) {
  const inspected = inspectActionReuse(record, identity, {
    artifacts: expected?.artifacts ?? null,
    expectedProjectId: expected?.projectId ?? identity?.projectId ?? null,
    expectedTenantId: expected?.tenantId ?? identity?.tenantId ?? null
  });
  if (inspected.reuse !== true) return inspected;
  if (!isRecord(expected)) return Object.freeze({ reuse: false, reason: 'CONTINUITY_EXPECTATION_MISSING' });
  if (expected.environmentDigest && record.environmentDigest !== expected.environmentDigest) {
    return Object.freeze({ reuse: false, reason: 'INCOMPATIBLE_ENVIRONMENT' });
  }
  if (expected.projectId && expected.projectId !== identity.projectId && identity.projectId) {
    return Object.freeze({ reuse: false, reason: 'PROJECT_OWNERSHIP_MISMATCH' });
  }
  return inspected;
}

export function preserveRecoveryIntegrity({
  before,
  after,
  processesPreserved = false
} = {}) {
  if (!isRecord(before) || !isRecord(after)) fail('CONTINUITY_RECOVERY_STATE_INVALID');
  if (processesPreserved === true) {
    return Object.freeze({
      status: 'failed',
      reason: 'FILESYSTEM_RESTORE_CLAIMED_PROCESS_MEMORY',
      processesPreserved: false
    });
  }
  const checks = {
    projectOwnership: typeof before.projectId === 'string' && before.projectId.trim().length > 0 && before.projectId === after.projectId,
    missionIdentity: typeof after.missionId === 'string' && after.missionId.length > 0,
    budget: Number.isFinite(before.remainingUsd) && before.remainingUsd >= 0 && before.remainingUsd === after.remainingUsd,
    evidence: SHA256.test(before.evidenceDigest ?? '') && before.evidenceDigest === after.evidenceDigest,
    worldIdentity: !before.worldId || before.worldId === after.worldId
  };
  const passed = Object.values(checks).every(Boolean);
  return Object.freeze({
    status: passed ? 'passed' : 'failed',
    reason: passed ? null : 'RECOVERY_INTEGRITY_FAILED',
    checks,
    processesPreserved: false,
    filesystemOnly: true
  });
}

export function deriveAdaptiveShellBudget({ telemetry, planMaxParallelism = 4 } = {}) {
  try {
    const budget = deriveMissionConcurrencyBudget({ telemetry, planMaxParallelism });
    const maxParallelism = Math.max(0, Math.min(
      MAX_TERMINAL_BATCH_PARALLELISM,
      MAX_RUNNING_JOBS,
      budget.maxParallelism
    ));
    const activeRunnerJobs = Number.isInteger(telemetry?.activeRunnerJobs) ? telemetry.activeRunnerJobs : 0;
    return Object.freeze({
      maxParallelism,
      maxRunningJobs: Math.min(MAX_RUNNING_JOBS, activeRunnerJobs + Math.max(maxParallelism, 1)),
      source: budget.source,
      processesPreserved: false
    });
  } catch {
    return Object.freeze({
      maxParallelism: 0,
      maxRunningJobs: 1,
      source: 'telemetry-unavailable',
      processesPreserved: false
    });
  }
}

export function laboratoryReuseBenefit({ coldMs, warmMs, cacheHits, independentVerification } = {}) {
  const measured = Number.isFinite(coldMs) && coldMs > 0 && Number.isFinite(warmMs) && warmMs >= 0 &&
    Number.isSafeInteger(cacheHits) && cacheHits > 0 && warmMs < coldMs;
  const verified = independentVerification?.status === 'passed' && independentVerification?.independent === true;
  return Object.freeze({
    eligible: measured && verified,
    measuredBenefit: measured,
    independentlyVerified: verified,
    cacheHits: cacheHits ?? 0,
    coldMs: coldMs ?? null,
    warmMs: warmMs ?? null
  });
}
