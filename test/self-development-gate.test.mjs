import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSelfDevelopmentGate,
  SELF_DEVELOPMENT_REQUIRED_CHECKS
} from '../src/core/self-development-gate.mjs';

const sha = value => value.repeat(64).slice(0, 64);
const input = () => ({
  candidate: {
    repository: 'Neuralwiz/nyaninja',
    baseCommit: 'a'.repeat(40),
    candidateCommit: 'b'.repeat(40),
    changeDigest: sha('1'),
    authorId: 'builder'
  },
  checks: SELF_DEVELOPMENT_REQUIRED_CHECKS.map((category, index) => ({
    id: 'check_' + category,
    category,
    status: 'passed',
    evidenceDigest: sha(String(index + 2)),
    baseCommit: 'a'.repeat(40),
    candidateCommit: 'b'.repeat(40),
    changeDigest: sha('1'),
    verifierId: 'ci-' + category
  })),
  review: {
    verdict: 'approved', reviewerId: 'independent-reviewer', evidenceDigest: sha('6'),
    baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40), changeDigest: sha('1')
  },
  rollback: {
    strategy: 'Restore the pinned base commit and prior deployment.', verified: true, evidenceDigest: sha('7'),
    baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40), changeDigest: sha('1')
  }
});

test('approves only a fully evidenced, independently reviewed candidate with verified rollback', () => {
  const receipt = evaluateSelfDevelopmentGate(input());
  assert.equal(receipt.status, 'approved');
  assert.equal(receipt.schema, 'nyaninja/self-development-gate-receipt/v1');
  assert.match(receipt.receiptDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(receipt.categoryResults.map(row => row.status), ['passed', 'passed', 'passed', 'passed']);
});

test('unknown and not_run checks fail closed instead of passing', () => {
  for (const status of ['unknown', 'not_run']) {
    const candidate = input();
    candidate.checks[0].status = status;
    const receipt = evaluateSelfDevelopmentGate(candidate);
    assert.equal(receipt.status, 'blocked');
    assert.ok(receipt.reasons.includes('REQUIRED_CHECK_NOT_PROVEN'));
  }
});

test('a failed mandatory check rejects the candidate', () => {
  const candidate = input();
  candidate.checks[1].status = 'failed';
  assert.equal(evaluateSelfDevelopmentGate(candidate).status, 'rejected');
});

test('missing categories, duplicate check IDs and malformed evidence are rejected or blocked', () => {
  const missing = input();
  missing.checks = missing.checks.filter(row => row.category !== 'security');
  assert.equal(evaluateSelfDevelopmentGate(missing).status, 'blocked');

  const empty = input();
  empty.checks = [];
  assert.equal(evaluateSelfDevelopmentGate(empty).status, 'blocked');

  const duplicate = input();
  duplicate.checks[1].id = duplicate.checks[0].id;
  assert.throws(() => evaluateSelfDevelopmentGate(duplicate), /SELF_DEVELOPMENT_CHECK_INVALID/);

  const malformed = input();
  malformed.checks[0].evidenceDigest = 'not-a-digest';
  assert.throws(() => evaluateSelfDevelopmentGate(malformed), /SELF_DEVELOPMENT_CHECK_INVALID/);
});

test('review must be independent and approved', () => {
  const selfReviewed = input();
  selfReviewed.review.reviewerId = selfReviewed.candidate.authorId;
  assert.throws(() => evaluateSelfDevelopmentGate(selfReviewed), /SELF_DEVELOPMENT_REVIEW_NOT_INDEPENDENT/);

  const sameVerifier = input();
  sameVerifier.review.reviewerId = sameVerifier.checks[0].verifierId;
  assert.throws(() => evaluateSelfDevelopmentGate(sameVerifier), /SELF_DEVELOPMENT_REVIEW_NOT_INDEPENDENT/);

  const builderVerified = input();
  builderVerified.checks[0].verifierId = builderVerified.candidate.authorId;
  assert.throws(() => evaluateSelfDevelopmentGate(builderVerified), /SELF_DEVELOPMENT_CHECK_INVALID/);

  const inconclusive = input();
  inconclusive.review.verdict = 'inconclusive';
  assert.equal(evaluateSelfDevelopmentGate(inconclusive).status, 'blocked');

  const rejected = input();
  rejected.review.verdict = 'rejected';
  assert.equal(evaluateSelfDevelopmentGate(rejected).status, 'rejected');
});

test('rollback evidence is mandatory and must be verified', () => {
  const candidate = input();
  candidate.rollback.verified = false;
  assert.throws(() => evaluateSelfDevelopmentGate(candidate), /SELF_DEVELOPMENT_ROLLBACK_NOT_VERIFIED/);
});

test('all receipts must bind to the exact candidate diff and commits', () => {
  const staleCheck = input();
  staleCheck.checks[0].candidateCommit = 'c'.repeat(40);
  assert.throws(() => evaluateSelfDevelopmentGate(staleCheck), /SELF_DEVELOPMENT_CHECK_INVALID/);

  const staleReview = input();
  staleReview.review.changeDigest = sha('8');
  assert.throws(() => evaluateSelfDevelopmentGate(staleReview), /SELF_DEVELOPMENT_REVIEW_CANDIDATE_MISMATCH/);

  const staleRollback = input();
  staleRollback.rollback.baseCommit = 'c'.repeat(40);
  assert.throws(() => evaluateSelfDevelopmentGate(staleRollback), /SELF_DEVELOPMENT_ROLLBACK_CANDIDATE_MISMATCH/);
});

test('candidate identity is mandatory and base and candidate cannot be the same', () => {
  const invalid = input();
  invalid.candidate.candidateCommit = invalid.candidate.baseCommit;
  assert.throws(() => evaluateSelfDevelopmentGate(invalid), /SELF_DEVELOPMENT_CANDIDATE_INVALID/);
});

test('a digest-bound receipt is deterministic for the same normalized evidence', () => {
  const first = evaluateSelfDevelopmentGate(input());
  const second = evaluateSelfDevelopmentGate(input());
  assert.equal(first.receiptDigest, second.receiptDigest);
});

test('review independence is case-insensitive for account identities', () => {
  const authorCase = input();
  authorCase.review.reviewerId = 'BUILDER';
  assert.throws(() => evaluateSelfDevelopmentGate(authorCase), /SELF_DEVELOPMENT_REVIEW_NOT_INDEPENDENT/);

  const verifierCase = input();
  verifierCase.review.reviewerId = 'CI-TESTS';
  assert.throws(() => evaluateSelfDevelopmentGate(verifierCase), /SELF_DEVELOPMENT_REVIEW_NOT_INDEPENDENT/);
});
