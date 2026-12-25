/**
 * Preview failure knowledge scoped to the conditions that produced it.
 * An unchanged deterministic failure stays blocked. A material change to the
 * failing implementation or environment reopens one bounded attempt.
 * Authorization failures and unknown external side effects are never retried
 * automatically. Negative knowledge is preserved.
 */
import { PREVIEW_IMPLEMENTATION_ID } from './execution-identity.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const AUTHORIZATION = /APPROVAL|DENIED|UNAUTHORIZED|FORBIDDEN|BUDGET|COST_CEILING|GRANT/i;
const UNKNOWN_EFFECT = /UNKNOWN|SIDE_EFFECT|EFFECT_UNKNOWN/i;
const RESOURCE = /RESOURCE|EXHAUST|OOM|MEMORY|DISK.?FULL|NO.?SPACE|CAPACITY|QUOTA/i;
const PREREQUISITE = /MISSING|NOT_FOUND|UNAVAILABLE|PREREQUISITE|DEPENDENC|MODULE_NOT_FOUND|CAPABILITY_MISSING/i;
const ENVIRONMENT = /ENVIRONMENT|INCOMPATIBLE|GENOME|TOOLCHAIN|CONTAINER.*MISMATCH/i;
const IMPLEMENTATION = /IMPLEMENTATION|SCRIPT|REVISION/i;
const INPUT = /INPUT|IDENTITY|HASH_MISMATCH|COMMIT_MISMATCH|CANDIDATE/i;
const INFRASTRUCTURE = /TIMEOUT|TIMED_OUT|UNAVAILABLE|LEASE|ABORT|CONTAINER|NETWORK|ECONN/i;

function previewRows(receipts, candidateSha256) {
  return (Array.isArray(receipts) ? receipts : []).filter(row =>
    row?.kind === 'tool' && row.name === 'chat_asset_render_preview' &&
    (row.input?.candidateSha256 === candidateSha256 || row.output?.candidateSha256 === candidateSha256)
  );
}

function failureReason(row) {
  return String(row?.output?.reason ?? row?.output?.failureCode ?? row?.output?.error ?? row?.status ?? 'unknown').slice(0, 160);
}

export function classifyExecutionFailure(row) {
  const reason = failureReason(row);
  if (row?.output?.effectState === 'unknown' || UNKNOWN_EFFECT.test(reason)) return 'unknown_side_effect';
  if (AUTHORIZATION.test(reason) || row?.status === 'needs_approval') return 'authorization';
  if (RESOURCE.test(reason)) return 'resource_exhaustion';
  if (ENVIRONMENT.test(reason)) return 'environment_incompatibility';
  if (PREREQUISITE.test(reason)) return 'missing_prerequisites';
  if (IMPLEMENTATION.test(reason)) return 'implementation_revision';
  if (INPUT.test(reason)) return 'input_identity';
  if (INFRASTRUCTURE.test(reason) || row?.status === 'timed_out') return 'infrastructure';
  return 'deterministic';
}

export function classifyPreviewFailure(row) {
  const klass = classifyExecutionFailure(row);
  if (klass === 'authorization' || klass === 'unknown_side_effect') return klass;
  if (klass === 'infrastructure' || klass === 'resource_exhaustion') return 'infrastructure';
  return 'deterministic';
}

export function executionFailureStillApplies(receipts, {
  toolName,
  inputDigest = null,
  implementationId = null,
  environmentDigest = null
} = {}) {
  if (typeof toolName !== 'string' || !toolName) return false;
  const rows = (Array.isArray(receipts) ? receipts : []).filter(row => row?.kind === 'tool' && row.name === toolName);
  const lastFailure = [...rows].reverse().find(row => row.status !== 'ok');
  if (!lastFailure) return false;
  const klass = classifyExecutionFailure(lastFailure);
  if (klass === 'authorization' || klass === 'unknown_side_effect') return true;
  const recordedImplementation = typeof lastFailure.output?.implementationId === 'string'
    ? lastFailure.output.implementationId : null;
  const recordedEnvironment = SHA256.test(lastFailure.output?.environmentDigest ?? '')
    ? lastFailure.output.environmentDigest : null;
  const recordedInput = SHA256.test(lastFailure.output?.inputDigest ?? lastFailure.input?.inputDigest ?? '')
    ? (lastFailure.output?.inputDigest ?? lastFailure.input.inputDigest) : null;
  if (inputDigest && recordedInput && recordedInput !== inputDigest) return false;
  if (implementationId && recordedImplementation && recordedImplementation !== implementationId) return false;
  if (environmentDigest && recordedEnvironment && recordedEnvironment !== environmentDigest) return false;
  if (klass === 'infrastructure' || klass === 'resource_exhaustion' || klass === 'missing_prerequisites') {
    return recordedEnvironment == null || environmentDigest == null || recordedEnvironment === environmentDigest;
  }
  return true;
}

export function previewFailureStillApplies(receipts, {
  candidateSha256,
  implementationId = PREVIEW_IMPLEMENTATION_ID,
  environmentDigest = null
} = {}) {
  if (!SHA256.test(candidateSha256 ?? '')) return false;
  const rows = previewRows(receipts, candidateSha256);
  const lastFailure = [...rows].reverse().find(row => row.status !== 'ok');
  if (!lastFailure) return false;
  const klass = classifyPreviewFailure(lastFailure);
  if (klass === 'authorization' || klass === 'unknown_side_effect') return true;
  const recordedImplementation = typeof lastFailure.output?.implementationId === 'string'
    ? lastFailure.output.implementationId
    : 'legacy-later-container-read';
  const recordedEnvironment = SHA256.test(lastFailure.output?.environmentDigest ?? '')
    ? lastFailure.output.environmentDigest : null;
  if (klass === 'infrastructure') {
    return recordedImplementation === implementationId &&
      (environmentDigest == null || recordedEnvironment == null || recordedEnvironment === environmentDigest);
  }
  if (recordedImplementation !== implementationId) return false;
  if (environmentDigest && recordedEnvironment && recordedEnvironment !== environmentDigest) return false;
  return true;
}

export function lastPreviewFailure(receipts, candidateSha256) {
  if (!SHA256.test(candidateSha256 ?? '')) return null;
  const lastFailure = [...previewRows(receipts, candidateSha256)].reverse().find(row => row.status !== 'ok');
  if (!lastFailure) return null;
  return Object.freeze({
    reason: failureReason(lastFailure),
    failureClass: classifyPreviewFailure(lastFailure),
    implementationId: typeof lastFailure.output?.implementationId === 'string'
      ? lastFailure.output.implementationId : 'legacy-later-container-read',
    environmentDigest: SHA256.test(lastFailure.output?.environmentDigest ?? '')
      ? lastFailure.output.environmentDigest : null
  });
}
