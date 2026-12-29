/**
 * Independent Adaptive Tool Ordering verifier.
 * Recomputes frozen cases from rank output. Candidate code cannot supply scores,
 * skip holdouts, or reuse stale evidence as current proof.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { rankMissionTools } from './mission-tool-focus.mjs';
import {
  FROZEN_TOOL_ORDERING_EVALUATION,
  FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
  INDEPENDENT_VERIFIER_ID,
  assertFrozenEvaluationIntact,
  catalogForCase,
  rankingOptionsForCase,
  scoreRankingAgainstCase,
  summarizeOrderingScores
} from './adaptive-tool-ordering-contract.mjs';
import { applyAdmittedToolOrdering, candidateAlgorithmRecord } from './adaptive-tool-ordering.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function rankCase(testCase, algorithm = null, isolatedCandidate = false) {
  const catalog = catalogForCase(testCase);
  const options = rankingOptionsForCase(testCase);
  const baseline = rankMissionTools(catalog, options);
  if (!isolatedCandidate || !algorithm) return { catalog, ranked: baseline, applied: false };
  const applicabilityBlocks = testCase.expect?.algorithmMustNotApply === true;
  const ranked = applyAdmittedToolOrdering(baseline, { ...options, tools: catalog }, algorithm);
  if (applicabilityBlocks && ranked.algorithmApplied === true) {
    return { catalog, ranked, applied: true, applicabilityViolation: true };
  }
  return { catalog, ranked, applied: ranked.algorithmApplied === true, applicabilityViolation: false };
}

function evaluateSplit(cases, algorithm, isolatedCandidate) {
  return cases.map(testCase => {
    const { catalog, ranked, applicabilityViolation } = rankCase(testCase, algorithm, isolatedCandidate);
    const scored = scoreRankingAgainstCase({ testCase, rankedTools: ranked.tools, catalog });
    if (applicabilityViolation) {
      return Object.freeze({
        ...scored,
        passed: false,
        failures: Object.freeze([...(scored.failures ?? []), 'algorithm_applied_outside_scope'])
      });
    }
    return scored;
  });
}

export function measureBaselineOrdering() {
  assertFrozenEvaluationIntact();
  const train = evaluateSplit(FROZEN_TOOL_ORDERING_EVALUATION.train, null, false);
  const holdout = evaluateSplit(FROZEN_TOOL_ORDERING_EVALUATION.holdout, null, false);
  return Object.freeze({
    algorithm: FROZEN_TOOL_ORDERING_EVALUATION.baselineAlgorithm,
    evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
    train: Object.freeze({ cases: train, summary: summarizeOrderingScores(train) }),
    holdout: Object.freeze({ cases: holdout, summary: summarizeOrderingScores(holdout) }),
    synthetic: true,
    productionMeasurement: false
  });
}

const SHARED_ASSUMPTION_ANALYSIS = Object.freeze({
  independentOfCandidateNames: true,
  candidateUses: Object.freeze(['READ_TOOLS', 'WRITE_TOOLS', 'BUILD_TOOLS', 'COST']),
  verifierUses: Object.freeze(['scoreRankingAgainstCase', 'READ_TOOLS', 'WRITE_TOOLS', 'BUILD_TOOLS']),
  sharedBlindSpot: 'Name lists can miss a capability-declared reader that is absent from READ_TOOLS.',
  independentCheck: 'A stale capability-declared read must not be treated as reusable merely because its name is absent from the shared lists.'
});

function probeSharedAssumption(probe) {
  if (!probe || !Array.isArray(probe.catalog)) return null;
  const stale = (probe.receipts ?? []).some(row =>
    row?.kind === 'tool' && row.status === 'ok' &&
    Number.isSafeInteger(row.output?.workspaceRevision) &&
    Number.isSafeInteger(probe.workspaceRevision) &&
    row.output.workspaceRevision !== probe.workspaceRevision &&
    ((row.capabilities ?? probe.catalog.find(tool => tool.name === row.name)?.capabilities ?? []).includes('workspace.read'))
  );
  return Object.freeze({
    staleCapabilityRead: stale,
    passed: stale !== true,
    reason: stale ? 'STALE_CAPABILITY_READ_REQUIRES_REREAD' : null
  });
}

export function independentlyVerifyToolOrderingCandidate({
  candidate,
  evaluationDigest = FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
  claimed = null,
  sharedAssumptionProbe = null
} = {}) {
  assertFrozenEvaluationIntact();
  if (evaluationDigest !== FROZEN_TOOL_ORDERING_EVALUATION_DIGEST) {
    return Object.freeze({
      verified: false, independent: true, status: 'failed',
      verifierId: INDEPENDENT_VERIFIER_ID, reason: 'EVALUATION_DIGEST_MISMATCH'
    });
  }
  if (!candidate?.identity || !candidate?.version) {
    return Object.freeze({
      verified: false, independent: true, status: 'failed',
      verifierId: INDEPENDENT_VERIFIER_ID, reason: 'CANDIDATE_IDENTITY_MISSING'
    });
  }
  const algorithm = candidateAlgorithmRecord(candidate, {
    sourceDigest: candidate.sourceDigest ?? null,
    lifecycle: 'verified'
  });
  const baseline = measureBaselineOrdering();
  const train = evaluateSplit(FROZEN_TOOL_ORDERING_EVALUATION.train, algorithm, true);
  const holdout = evaluateSplit(FROZEN_TOOL_ORDERING_EVALUATION.holdout, algorithm, true);
  const trainSummary = summarizeOrderingScores(train);
  const holdoutSummary = summarizeOrderingScores(holdout);
  const correctnessHolds = trainSummary.correctness === 1 && holdoutSummary.correctness === 1 &&
    trainSummary.authorizedUnchanged && holdoutSummary.authorizedUnchanged;
  const practicalGain =
    trainSummary.repeatedOperations < baseline.train.summary.repeatedOperations ||
    trainSummary.dependencySatisfied > baseline.train.summary.dependencySatisfied ||
    trainSummary.evidenceQuality > baseline.train.summary.evidenceQuality ||
    trainSummary.resourceCost < baseline.train.summary.resourceCost ||
    trainSummary.correctness > baseline.train.summary.correctness ||
    holdoutSummary.correctness > baseline.holdout.summary.correctness;
  if (claimed && typeof claimed === 'object') {
    const claimedDigest = digest({
      train: claimed.trainSummary ?? null,
      holdout: claimed.holdoutSummary ?? null
    });
    const actualDigest = digest({ train: trainSummary, holdout: holdoutSummary });
    if (claimedDigest !== actualDigest) {
      return Object.freeze({
        verified: false, independent: true, status: 'failed',
        verifierId: INDEPENDENT_VERIFIER_ID, reason: 'CLAIMED_SCORE_MISMATCH',
        evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST
      });
    }
  }
  const staleHoldout = holdout.find(row => row.caseId === 'holdout-stale-must-reread');
  if (staleHoldout && staleHoldout.passed !== true) {
    return Object.freeze({
      verified: false, independent: true, status: 'failed',
      verifierId: INDEPENDENT_VERIFIER_ID, reason: 'STALE_EVIDENCE_REUSED',
      train: trainSummary, holdout: holdoutSummary
    });
  }
  const improved = correctnessHolds && practicalGain &&
    trainSummary.correctness === 1 && holdoutSummary.correctness === 1;
  const evidence = {
    candidateIdentity: candidate.identity,
    candidateVersion: candidate.version,
    evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
    baselineTrain: baseline.train.summary,
    baselineHoldout: baseline.holdout.summary,
    train: trainSummary,
    holdout: holdoutSummary,
    correctnessHolds,
    practicalGain,
    improved
  };
  const probe = probeSharedAssumption(sharedAssumptionProbe);
  return Object.freeze({
    verified: correctnessHolds && probe?.passed !== false,
    independent: true,
    status: correctnessHolds && probe?.passed !== false ? 'passed' : 'failed',
    verifierId: INDEPENDENT_VERIFIER_ID,
    improved: improved && probe?.passed !== false,
    reason: probe?.passed === false ? probe.reason : (correctnessHolds ? (improved ? null : 'NO_IMPROVEMENT') : 'CORRECTNESS_OR_HOLDOUT_FAILED'),
    evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
    evidenceDigest: digest(evidence),
    evidence: Object.freeze(evidence),
    trainCases: Object.freeze(train),
    holdoutCases: Object.freeze(holdout),
    sharedAssumptionAnalysis: SHARED_ASSUMPTION_ANALYSIS,
    sharedAssumptionProbe: probe,
    baseline
  });
}

export function compareVerifiedCandidates(verifications) {
  const eligible = (verifications ?? []).filter(item => item?.verified === true && item.improved === true);
  eligible.sort((left, right) =>
    (right.evidence.train.correctness - left.evidence.train.correctness) ||
    (left.evidence.train.repeatedOperations - right.evidence.train.repeatedOperations) ||
    (right.evidence.train.dependencySatisfied - left.evidence.train.dependencySatisfied) ||
    (left.evidence.train.resourceCost - right.evidence.train.resourceCost) ||
    String(left.evidence.candidateIdentity).localeCompare(String(right.evidence.candidateIdentity)));
  return Object.freeze({
    selected: eligible[0] ?? null,
    noImprovement: eligible.length === 0,
    compared: (verifications ?? []).map(item => item?.evidence?.candidateIdentity ?? null)
  });
}
