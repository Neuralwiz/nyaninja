import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { approvalSigningPayload, APPROVAL_SCHEMA, verifyPromotionApprovals } from '../src/policy/approval-gate.mjs';
import { canonicalJson } from '../src/core/journal.mjs';

const changeDigest = 'a'.repeat(64);
const now = Date.parse('2026-12-03T00:00:00.000Z');

function reviewer(reviewerId) {
  const pair = generateKeyPairSync('ed25519');
  return {
    reviewerId,
    keyId: 'key-' + reviewerId,
    publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    privateKey: pair.privateKey,
    active: true
  };
}
function approval(identity, overrides = {}) {
  const value = {
    schema: APPROVAL_SCHEMA,
    approvalId: 'approval-' + identity.reviewerId,
    reviewerId: identity.reviewerId,
    keyId: identity.keyId,
    changeDigest,
    riskClass: 'R3',
    scope: 'promote',
    approvedAt: '2026-12-03T00:00:00.000Z',
    expiresAt: '2026-12-03T01:00:00.000Z',
    ...overrides
  };
  value.signature = sign(null, Buffer.from(canonicalJson(approvalSigningPayload(value))), identity.privateKey).toString('base64url');
  return value;
}

test('R0 and R1 changes need no human approval', () => {
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R0' }).status, 'passed');
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R1' }).status, 'passed');
});

test('R2 requires one trusted Ed25519 signature bound to the exact change', () => {
  const one = reviewer('reviewer-one');
  const signed = approval(one, { riskClass: 'R2' });
  const result = verifyPromotionApprovals({
    changeDigest, riskClass: 'R2', approvals: [signed],
    trustedReviewers: [{ reviewerId: one.reviewerId, keyId: one.keyId, publicKeyPem: one.publicKeyPem, active: true }],
    now
  });
  assert.equal(result.status, 'passed');
  assert.equal(result.validApprovals, 1);
});

test('R3 requires two distinct trusted reviewers', () => {
  const one = reviewer('reviewer-one');
  const two = reviewer('reviewer-two');
  const trustedReviewers = [one, two].map(({ reviewerId, keyId, publicKeyPem, active }) => ({ reviewerId, keyId, publicKeyPem, active }));
  const approvals = [approval(one), approval(two)];
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R3', approvals, trustedReviewers, now }).status, 'passed');
  const duplicate = verifyPromotionApprovals({ changeDigest, riskClass: 'R3', approvals: [approvals[0], approval(one, { approvalId: 'second' })], trustedReviewers, now });
  assert.equal(duplicate.status, 'rejected');
  assert.ok(duplicate.reasons.includes('APPROVAL_REVIEWER_NOT_INDEPENDENT'));
});

test('approval signatures cannot be replayed for another digest or risk class', () => {
  const one = reviewer('reviewer-one');
  const signed = approval(one);
  const trustedReviewers = [{ reviewerId: one.reviewerId, keyId: one.keyId, publicKeyPem: one.publicKeyPem, active: true }];
  assert.equal(verifyPromotionApprovals({ changeDigest: 'b'.repeat(64), riskClass: 'R3', approvals: [signed], trustedReviewers, now }).status, 'rejected');
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R2', approvals: [signed], trustedReviewers, now }).status, 'rejected');
});

test('expired, untrusted, revoked and malformed approvals fail closed', () => {
  const one = reviewer('reviewer-one');
  const trustedReviewers = [{ reviewerId: one.reviewerId, keyId: one.keyId, publicKeyPem: one.publicKeyPem, active: true }];
  const expired = approval(one, { expiresAt: '2026-12-02T23:59:59.000Z' });
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R3', approvals: [expired], trustedReviewers, now }).status, 'rejected');
  const unknown = approval(one);
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R3', approvals: [unknown], trustedReviewers: [], now }).status, 'rejected');
  assert.equal(verifyPromotionApprovals({ changeDigest, riskClass: 'R3', approvals: 'not-an-array', trustedReviewers, now }).status, 'rejected');
});

test('R3 rejects two reviewer identities that share one signing key', () => {
  const one = reviewer('reviewer-one');
  const two = { ...one, reviewerId: 'reviewer-two', keyId: 'key-reviewer-two' };
  const approvals = [approval(one), approval(two)];
  const trustedReviewers = [one, two].map(({ reviewerId, keyId, publicKeyPem, active }) => ({ reviewerId, keyId, publicKeyPem, active }));
  const result = verifyPromotionApprovals({ changeDigest, riskClass: 'R3', approvals, trustedReviewers, now });
  assert.equal(result.status, 'rejected');
  assert.ok(result.reasons.includes('TRUSTED_REVIEWER_REGISTRY_INVALID'));
});
