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

export function classifyPreviewFailure(row) {
  const reason = failureReason(row);
  if (row?.output?.effectState === 'unknown' || UNKNOWN_EFFECT.test(reason)) return 'unknown_side_effect';
  if (AUTHORIZATION.test(reason) || row?.status === 'needs_approval') return 'authorization';
  if (INFRASTRUCTURE.test(reason) || row?.status === 'timed_out') return 'infrastructure';
  return 'deterministic';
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
