import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const REQUIRED_CATEGORIES = Object.freeze(['tests', 'security', 'behavior', 'regression']);
const SHA1_OR_SHA256 = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const STATUSES = new Set(['passed', 'failed', 'unknown', 'not_run']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function assertText(value, code, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(code);
  return value;
}

/**
 * Fail-closed promotion gate for self-development candidates.
 *
 * This evaluates evidence; it does not execute tests, authenticate evidence
 * providers, merge branches, or deploy. Those remain trusted runtime duties.
 * A caller must supply independently collected receipts for every check.
 */
export function evaluateSelfDevelopmentGate({ candidate, checks, review, rollback } = {}) {
  if (!isRecord(candidate) ||
      !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(candidate.repository ?? '') ||
      !SHA1_OR_SHA256.test(candidate.baseCommit ?? '') ||
      !SHA1_OR_SHA256.test(candidate.candidateCommit ?? '') ||
      candidate.baseCommit.toLowerCase() === candidate.candidateCommit.toLowerCase() ||
      !SHA256.test(candidate.changeDigest ?? '') ||
      typeof candidate.authorId !== 'string' || !candidate.authorId.trim() || candidate.authorId.length > 160) {
    fail('SELF_DEVELOPMENT_CANDIDATE_INVALID');
  }
  if (!Array.isArray(checks) || checks.length < REQUIRED_CATEGORIES.length || checks.length > 32) {
    fail('SELF_DEVELOPMENT_CHECKS_INVALID');
  }

  const ids = new Set();
  const normalizedChecks = checks.map(check => {
    if (!isRecord(check) ||
        !/^[a-z][a-z0-9._-]{1,63}$/.test(check.id ?? '') ||
        ids.has(check.id) ||
        !REQUIRED_CATEGORIES.includes(check.category) ||
        !STATUSES.has(check.status) ||
        !SHA256.test(check.evidenceDigest ?? '') ||
        check.baseCommit?.toLowerCase() !== candidate.baseCommit.toLowerCase() ||
        check.candidateCommit?.toLowerCase() !== candidate.candidateCommit.toLowerCase() ||
        check.changeDigest?.toLowerCase() !== candidate.changeDigest.toLowerCase() ||
        typeof check.verifierId !== 'string' || !check.verifierId.trim() || check.verifierId.length > 160) {
      fail('SELF_DEVELOPMENT_CHECK_INVALID');
    }
    ids.add(check.id);
    return Object.freeze({
      id: check.id,
      category: check.category,
      status: check.status,
      evidenceDigest: check.evidenceDigest.toLowerCase(),
      baseCommit: check.baseCommit.toLowerCase(),
      candidateCommit: check.candidateCommit.toLowerCase(),
      changeDigest: check.changeDigest.toLowerCase(),
      verifierId: check.verifierId
    });
  });

  if (!isRecord(review) ||
      !['approved', 'rejected', 'inconclusive'].includes(review.verdict) ||
      typeof review.reviewerId !== 'string' || !review.reviewerId.trim() || review.reviewerId.length > 160 ||
      !SHA256.test(review.evidenceDigest ?? '')) {
    fail('SELF_DEVELOPMENT_REVIEW_INVALID');
  }
  if (review.reviewerId === candidate.authorId) fail('SELF_DEVELOPMENT_REVIEW_NOT_INDEPENDENT');
  if (review.baseCommit?.toLowerCase() !== candidate.baseCommit.toLowerCase() ||
      review.candidateCommit?.toLowerCase() !== candidate.candidateCommit.toLowerCase() ||
      review.changeDigest?.toLowerCase() !== candidate.changeDigest.toLowerCase()) {
    fail('SELF_DEVELOPMENT_REVIEW_CANDIDATE_MISMATCH');
  }
  if (!isRecord(rollback) ||
      rollback.baseCommit?.toLowerCase() !== candidate.baseCommit.toLowerCase() ||
      rollback.candidateCommit?.toLowerCase() !== candidate.candidateCommit.toLowerCase() ||
      rollback.changeDigest?.toLowerCase() !== candidate.changeDigest.toLowerCase()) {
    fail('SELF_DEVELOPMENT_ROLLBACK_CANDIDATE_MISMATCH');
  }

  if (!isRecord(rollback) ||
      typeof rollback.strategy !== 'string' || !rollback.strategy.trim() || rollback.strategy.length > 500 ||
      rollback.verified !== true ||
      !SHA256.test(rollback.evidenceDigest ?? '')) {
    fail('SELF_DEVELOPMENT_ROLLBACK_NOT_VERIFIED');
  }

  const categoryResults = REQUIRED_CATEGORIES.map(category => {
    const rows = normalizedChecks.filter(check => check.category === category);
    if (!rows.length) return { category, status: 'not_run', checkIds: [] };
    const failed = rows.some(row => row.status === 'failed');
    const unresolved = rows.some(row => row.status === 'unknown' || row.status === 'not_run');
    return {
      category,
      status: failed ? 'failed' : unresolved ? 'inconclusive' : 'passed',
      checkIds: rows.map(row => row.id).sort()
    };
  });

  const reasons = [];
  if (categoryResults.some(row => row.status === 'failed')) reasons.push('REQUIRED_CHECK_FAILED');
  if (categoryResults.some(row => row.status !== 'passed')) reasons.push('REQUIRED_CHECK_NOT_PROVEN');
  if (review.verdict !== 'approved') reasons.push('INDEPENDENT_REVIEW_NOT_APPROVED');

  const status = reasons.includes('REQUIRED_CHECK_FAILED') || review.verdict === 'rejected'
    ? 'rejected'
    : reasons.length ? 'blocked' : 'approved';

  const body = {
    schema: 'nyaninja/self-development-gate-receipt/v1',
    status,
    repository: candidate.repository,
    baseCommit: candidate.baseCommit.toLowerCase(),
    candidateCommit: candidate.candidateCommit.toLowerCase(),
    changeDigest: candidate.changeDigest.toLowerCase(),
    requiredCategories: [...REQUIRED_CATEGORIES],
    categoryResults,
    review: {
      verdict: review.verdict,
      reviewerId: review.reviewerId,
      evidenceDigest: review.evidenceDigest.toLowerCase(),
      baseCommit: review.baseCommit.toLowerCase(),
      candidateCommit: review.candidateCommit.toLowerCase(),
      changeDigest: review.changeDigest.toLowerCase(),
      independent: true
    },
    rollback: {
      strategy: rollback.strategy.trim(),
      verified: true,
      evidenceDigest: rollback.evidenceDigest.toLowerCase(),
      baseCommit: rollback.baseCommit.toLowerCase(),
      candidateCommit: rollback.candidateCommit.toLowerCase(),
      changeDigest: rollback.changeDigest.toLowerCase()
    },
    reasons
  };
  return Object.freeze({ ...body, receiptDigest: digest(body) });
}

export function createSelfDevelopmentGateTool() {
  return Object.freeze({
    name: 'self_development_promotion_gate',
    description: 'Evaluate a self-development candidate against mandatory test, security, behavior and regression evidence, an independent review, and a verified rollback strategy. This is an evidence gate only: it never merges or deploys.',
    risk: 'read',
    version: '1.0.0',
    capabilities: [],
    effects: [],
    approvalPolicy: 'never',
    inputSchema: {
      type: 'object',
      properties: {
        candidate: { type: 'object' },
        checks: { type: 'array', minItems: 4, maxItems: 32 },
        review: { type: 'object' },
        rollback: { type: 'object' }
      },
      required: ['candidate', 'checks', 'review', 'rollback'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        schema: { type: 'string', enum: ['nyaninja/self-development-gate-receipt/v1'] },
        status: { type: 'string', enum: ['approved', 'blocked', 'rejected'] },
        receiptDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' }
      },
      required: ['schema', 'status', 'receiptDigest'],
      additionalProperties: true
    },
    execute: async input => evaluateSelfDevelopmentGate(input)
  });
}

export const SELF_DEVELOPMENT_REQUIRED_CHECKS = REQUIRED_CATEGORIES;
