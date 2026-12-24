/**
 * HEPHAESTUS evaluation helpers for Linux project_build methods.
 * This module does not execute commands, grant privileges or promote changes.
 * Independent verification and causal admission stay on the existing contracts.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const HEPHAESTUS_SCHEMA = 'nyaninja/hephaestus-linux-execution/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const HEPHAESTUS_METHODS = Object.freeze({
  baseline_install_reuse: Object.freeze({
    id: 'baseline_install_reuse',
    reuseInstall: true,
    reuseBuild: false,
    runTest: true,
    verificationStrength: 2
  }),
  reuse_build_retest: Object.freeze({
    id: 'reuse_build_retest',
    reuseInstall: true,
    reuseBuild: true,
    runTest: true,
    verificationStrength: 2
  }),
  reuse_all: Object.freeze({
    id: 'reuse_all',
    reuseInstall: true,
    reuseBuild: true,
    runTest: false,
    verificationStrength: 0
  })
});

export function methodById(id) {
  const method = HEPHAESTUS_METHODS[id];
  if (!method) throw new Error('HEPHAESTUS_METHOD_UNKNOWN');
  return method;
}

/** Cheap structural gate used before any rebuild or skipped test. */
export function cheapBuildReuseEligible({
  identityMatch = false,
  distPresent = false,
  artifactPresent = false,
  hasIndependentTest = false
} = {}) {
  return identityMatch === true && distPresent === true && artifactPresent === true && hasIndependentTest === true;
}

export function independentVerification({
  method,
  testRan = false,
  testPassed = false,
  outputMatches = false,
  identityMatch = false
} = {}) {
  const selected = typeof method === 'string' ? methodById(method) : method;
  if (!isRecord(selected) || typeof selected.id !== 'string') throw new Error('HEPHAESTUS_METHOD_UNKNOWN');
  if (selected.runTest !== true || testRan !== true) {
    return Object.freeze({ status: 'failed', reason: 'METHOD_SKIPPED_INDEPENDENT_TEST', methodId: selected.id });
  }
  if (identityMatch !== true) {
    return Object.freeze({ status: 'failed', reason: 'IDENTITY_MISMATCH', methodId: selected.id });
  }
  if (testPassed !== true || outputMatches !== true) {
    return Object.freeze({ status: 'failed', reason: 'INDEPENDENT_TEST_FAILED', methodId: selected.id });
  }
  return Object.freeze({ status: 'passed', reason: null, methodId: selected.id });
}

/** Keep non-dominated high-quality candidates instead of a single scalar winner. */
export function paretoCandidates(rows) {
  if (!Array.isArray(rows)) throw new Error('HEPHAESTUS_PARETO_INPUT_INVALID');
  return rows.filter(row => {
    if (!isRecord(row) || typeof row.candidateId !== 'string') return false;
    if (row.eligible !== true) return false;
    return !rows.some(other => other !== row && other.eligible === true &&
      other.latencyMs <= row.latencyMs &&
      other.verificationStrength >= row.verificationStrength &&
      (other.latencyMs < row.latencyMs || other.verificationStrength > row.verificationStrength));
  }).map(row => row.candidateId);
}

export function measurementDigest(measurement) {
  if (!isRecord(measurement)) throw new Error('HEPHAESTUS_MEASUREMENT_INVALID');
  return digest({
    schema: HEPHAESTUS_SCHEMA,
    methodId: measurement.methodId,
    caseId: measurement.caseId,
    latencyMs: measurement.latencyMs,
    testPassed: measurement.testPassed === true,
    outputDigest: measurement.outputDigest ?? null,
    identity: measurement.identity ?? null
  });
}

export function causalArmFromMeasurement({
  measurement, sourceDigest, artifactDigest, conditions
} = {}) {
  if (!isRecord(measurement) || !SHA256.test(sourceDigest ?? '') || !SHA256.test(artifactDigest ?? '') ||
      !isRecord(conditions)) {
    throw new Error('HEPHAESTUS_CAUSAL_ARM_INVALID');
  }
  return {
    status: measurement.testPassed === true && measurement.outputMatches === true ? 'passed' : 'failed',
    metric: measurement.latencyMs,
    sourceDigest,
    artifactDigest,
    evidenceDigest: measurementDigest(measurement),
    ...conditions
  };
}
