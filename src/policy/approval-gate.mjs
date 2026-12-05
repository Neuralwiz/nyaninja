import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const APPROVAL_SCHEMA = 'nyaninja/promotion-approval/v1';
const REQUIRED_APPROVALS = Object.freeze({ R0: 0, R1: 0, R2: 1, R3: 2 });
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_APPROVAL_LIFETIME_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;

export function approvalSigningPayload(approval = {}) {
  return {
    schema: APPROVAL_SCHEMA,
    approvalId: approval.approvalId,
    reviewerId: approval.reviewerId,
    keyId: approval.keyId,
    changeDigest: approval.changeDigest,
    riskClass: approval.riskClass,
    scope: approval.scope,
    approvedAt: approval.approvedAt,
    expiresAt: approval.expiresAt
  };
}

function result(status, riskClass, requiredApprovals, validApprovals, reasons = []) {
  return Object.freeze({
    status, riskClass, requiredApprovals, validApprovals,
    reasons: Object.freeze(reasons)
  });
}

/**
 * Verify detached Ed25519 approvals against an independently provisioned
 * reviewer-key allowlist. This verifies signatures; it does not provision,
 * custody, rotate or revoke the keys and does not itself perform promotion.
 */
export function verifyPromotionApprovals({
  changeDigest, riskClass, approvals = [], trustedReviewers = [],
  now = Date.now()
} = {}) {
  const required = REQUIRED_APPROVALS[riskClass];
  if (!SHA256.test(changeDigest ?? '') || required === undefined ||
      !Array.isArray(approvals) || !Array.isArray(trustedReviewers) ||
      !Number.isFinite(now)) {
    return result('rejected', riskClass ?? 'R3', 2, 0, ['APPROVAL_INPUT_INVALID']);
  }
  if (required === 0) return result('passed', riskClass, 0, 0);
  if (approvals.length > 8 || trustedReviewers.length > 32) {
    return result('rejected', riskClass, required, 0, ['APPROVAL_SET_LIMIT_EXCEEDED']);
  }

  const trusted = new Map();
  const trustedKeyIds = new Set();
  const trustedKeyFingerprints = new Set();
  for (const reviewer of trustedReviewers) {
    if (!reviewer || typeof reviewer.reviewerId !== 'string' ||
        typeof reviewer.keyId !== 'string' || typeof reviewer.publicKeyPem !== 'string' ||
        reviewer.active !== true || trusted.has(reviewer.reviewerId) || trustedKeyIds.has(reviewer.keyId)) {
      return result('rejected', riskClass, required, 0, ['TRUSTED_REVIEWER_REGISTRY_INVALID']);
    }
    try {
      const publicKey = createPublicKey(reviewer.publicKeyPem);
      if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('key type');
      const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
      if (trustedKeyFingerprints.has(fingerprint)) throw new Error('duplicate key');
      trustedKeyIds.add(reviewer.keyId);
      trustedKeyFingerprints.add(fingerprint);
      trusted.set(reviewer.reviewerId, { ...reviewer, publicKey });
    } catch {
      return result('rejected', riskClass, required, 0, ['TRUSTED_REVIEWER_REGISTRY_INVALID']);
    }
  }

  const seenReviewers = new Set();
  const seenApprovalIds = new Set();
  const reasons = [];
  let validApprovals = 0;
  for (const approval of approvals) {
    if (!approval || approval.schema !== APPROVAL_SCHEMA ||
        typeof approval.approvalId !== 'string' || !approval.approvalId ||
        typeof approval.reviewerId !== 'string' || typeof approval.keyId !== 'string' ||
        approval.changeDigest !== changeDigest || approval.riskClass !== riskClass ||
        approval.scope !== 'promote' || typeof approval.signature !== 'string') {
      reasons.push('APPROVAL_BINDING_INVALID');
      continue;
    }
    if (seenReviewers.has(approval.reviewerId)) {
      reasons.push('APPROVAL_REVIEWER_NOT_INDEPENDENT');
      continue;
    }
    if (seenApprovalIds.has(approval.approvalId)) {
      reasons.push('APPROVAL_ID_DUPLICATE');
      continue;
    }
    seenReviewers.add(approval.reviewerId);
    seenApprovalIds.add(approval.approvalId);
    const reviewer = trusted.get(approval.reviewerId);
    if (!reviewer || reviewer.keyId !== approval.keyId || reviewer.active !== true) {
      reasons.push('APPROVAL_SIGNER_NOT_TRUSTED');
      continue;
    }
    const approvedAt = Date.parse(approval.approvedAt);
    const expiresAt = Date.parse(approval.expiresAt);
    if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt) ||
        approvedAt > now + CLOCK_SKEW_MS || expiresAt <= now ||
        expiresAt <= approvedAt || expiresAt - approvedAt > MAX_APPROVAL_LIFETIME_MS) {
      reasons.push('APPROVAL_TIME_INVALID_OR_EXPIRED');
      continue;
    }
    let signature;
    try {
      signature = Buffer.from(approval.signature, 'base64url');
      if (!signature.length || signature.toString('base64url') !== approval.signature) {
        throw new Error('signature encoding');
      }
      if (!verifySignature(null, Buffer.from(canonicalJson(approvalSigningPayload(approval))), reviewer.publicKey, signature)) {
        reasons.push('APPROVAL_SIGNATURE_INVALID');
        continue;
      }
    } catch {
      reasons.push('APPROVAL_SIGNATURE_INVALID');
      continue;
    }
    validApprovals++;
  }

  if (reasons.length) return result('rejected', riskClass, required, validApprovals, reasons);
  if (validApprovals < required) {
    return result('needs_human', riskClass, required, validApprovals, ['APPROVAL_QUORUM_NOT_MET']);
  }
  return result('passed', riskClass, required, validApprovals);
}
