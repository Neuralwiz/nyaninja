import { createHash } from 'node:crypto';
import { verifyCapabilityEvaluation } from './capability-discovery-lab.mjs';

const GAP_SCHEMA = 'nyaninja/capability-gap/v1';
const HYPOTHESIS_SCHEMA = 'nyaninja/capability-hypotheses/v1';
const PROMOTION_SCHEMA = 'nyaninja/capability-promotion-assessment/v1';
const RESEARCH_SCHEMA = 'nyaninja/capability-research-brief/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,119}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const unique = values => [...new Set(values)];

function normalizeEvidence(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 12) {
    throw new Error('CAPABILITY_GAP_EVIDENCE_INVALID');
  }
  const seen = new Set();
  return items.map(item => {
    if (!item || !ID.test(item.receiptId ?? '') || !HASH.test(item.receiptHash ?? '') ||
        !['requirement', 'tool_failure', 'verification_gap', 'user_observation', 'research'].includes(item.kind) ||
        seen.has(item.receiptId)) throw new Error('CAPABILITY_GAP_EVIDENCE_INVALID');
    seen.add(item.receiptId);
    return { receiptId: item.receiptId, receiptHash: item.receiptHash, kind: item.kind };
  });
}

/** Record a falsifiable capability gap. Receipt references must be checked against the live journal by the caller. */
export function createCapabilityGap({
  gapId, capability, taskClass, observation, impact, evidence,
  currentCoverage = [], constraints = []
} = {}) {
  if (!ID.test(gapId ?? '') || !text(capability, 120) || !text(taskClass, 160) ||
      !text(observation, 1200) || !text(impact, 800) ||
      !Array.isArray(currentCoverage) || currentCoverage.length > 16 ||
      !currentCoverage.every(item => text(item, 120)) ||
      !Array.isArray(constraints) || constraints.length > 12 ||
      !constraints.every(item => text(item, 200))) throw new Error('CAPABILITY_GAP_INPUT_INVALID');
  const payload = {
    schema: GAP_SCHEMA, gapId, capability: capability.trim(), taskClass: taskClass.trim(),
    observation: observation.trim(), impact: impact.trim(),
    evidence: normalizeEvidence(evidence),
    currentCoverage: unique(currentCoverage.map(item => item.trim())),
    constraints: unique(constraints.map(item => item.trim())),
    interpretation: {
      gapIsNotProofOfMissingGeneralIntelligence: true,
      evidenceMustBeRecheckedAgainstAuthoritativeJournal: true,
      absenceOfToolIsNotProofOfNeed: true
    },
    authority: { executable: false, registryChanged: false, selfApproval: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

export function verifyCapabilityGap(gap) {
  if (!gap || gap.schema !== GAP_SCHEMA || !HASH.test(gap.digest ?? '') ||
      gap.authority?.executable !== false || gap.authority?.registryChanged !== false ||
      gap.authority?.selfApproval !== false || gap.authority?.executionAuthority !== 'none' ||
      gap.interpretation?.evidenceMustBeRecheckedAgainstAuthoritativeJournal !== true) return false;
  const { digest, ...payload } = gap;
  return sha(payload) === digest;
}

/** Preserve competing explanations, including reuse, composition, new implementation and no-change. */
export function createCapabilityHypotheses({ gap, hypotheses = [] } = {}) {
  if (!verifyCapabilityGap(gap) || !Array.isArray(hypotheses) || hypotheses.length < 3 || hypotheses.length > 6) {
    throw new Error('CAPABILITY_HYPOTHESES_INPUT_INVALID');
  }
  const ids = new Set();
  const normalized = hypotheses.map(item => {
    if (!item || !ID.test(item.id ?? '') || ids.has(item.id) ||
        !['reuse_existing', 'compose_existing', 'new_adapter', 'no_change'].includes(item.strategy) ||
        !text(item.explanation, 1000) || !text(item.prediction, 600) ||
        !HASH.test(item.candidateDigest ?? '') ||
        !Array.isArray(item.sourceDigests) || item.sourceDigests.length > 8 ||
        !item.sourceDigests.every(value => HASH.test(value)) ||
        (item.strategy !== 'no_change' && item.sourceDigests.length < 1)) {
      throw new Error('CAPABILITY_HYPOTHESIS_INVALID');
    }
    ids.add(item.id);
    if (item.strategy !== 'no_change' && item.candidateDigest === item.baselineDigest) {
      throw new Error('CAPABILITY_HYPOTHESIS_CANDIDATE_EQUALS_BASELINE');
    }
    return {
      id: item.id, strategy: item.strategy, explanation: item.explanation.trim(),
      prediction: item.prediction.trim(), candidateDigest: item.candidateDigest,
      sourceDigests: unique(item.sourceDigests).sort(),
      baselineDigest: HASH.test(item.baselineDigest ?? '') ? item.baselineDigest : null
    };
  });
  const strategies = new Set(normalized.map(item => item.strategy));
  const alternatives = normalized.filter(item => item.strategy !== 'no_change');
  if (!strategies.has('no_change') || alternatives.length < 2 ||
      new Set(alternatives.map(item => item.strategy)).size < 2 ||
      new Set(alternatives.map(item => item.candidateDigest)).size !== alternatives.length) {
    throw new Error('CAPABILITY_HYPOTHESES_REQUIRE_COMPETING_ALTERNATIVES_AND_CONTROL');
  }
  const payload = {
    schema: HYPOTHESIS_SCHEMA, gapDigest: gap.digest, capability: gap.capability,
    taskClass: gap.taskClass, hypotheses: normalized,
    protocol: { competingHypothesesRequired: true, noChangeControlRequired: true,
      sourceProvenanceRequired: true, researchSourcesAreUntrustedUntilVerified: true },
    authority: { candidateExecution: false, productionMutation: false, promotionAllowed: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

export function verifyCapabilityHypotheses(value) {
  if (!value || value.schema !== HYPOTHESIS_SCHEMA || !HASH.test(value.digest ?? '') ||
      !Array.isArray(value.hypotheses) || value.hypotheses.length < 3 ||
      value.protocol?.noChangeControlRequired !== true ||
      value.authority?.candidateExecution !== false || value.authority?.productionMutation !== false ||
      value.authority?.promotionAllowed !== false || value.authority?.executionAuthority !== 'none') return false;
  const { digest, ...payload } = value;
  return sha(payload) === digest;
}

/**
 * Promotion is only recommended when exact candidate/evaluation digests are independently attested
 * and a trusted owner-approval adapter confirms approval. This function never mutates the registry.
 */
export function assessCapabilityPromotion({
  evaluation, candidateDigest, independentAttestation = null,
  ownerApproval = null, verifyAttestation = null, verifyOwnerApproval = null
} = {}) {
  if (!verifyCapabilityEvaluation(evaluation) || evaluation.verdict !== 'capability_gain_supported' ||
      !HASH.test(candidateDigest ?? '')) throw new Error('CAPABILITY_PROMOTION_EVIDENCE_INELIGIBLE');
  const attestationShapeValid = independentAttestation &&
    independentAttestation.status === 'passed' &&
    independentAttestation.evaluationDigest === evaluation.digest &&
    independentAttestation.candidateDigest === candidateDigest &&
    text(independentAttestation.verifierId, 120) &&
    independentAttestation.verifierId !== 'candidate_author';
  const attestationVerified = attestationShapeValid && typeof verifyAttestation === 'function'
    ? awaitableBoolean(verifyAttestation, independentAttestation) : false;
  const approvalShapeValid = ownerApproval && ownerApproval.status === 'approved' &&
    ownerApproval.evaluationDigest === evaluation.digest &&
    ownerApproval.candidateDigest === candidateDigest &&
    text(ownerApproval.approverId, 120);
  const approvalVerified = approvalShapeValid && typeof verifyOwnerApproval === 'function'
    ? awaitableBoolean(verifyOwnerApproval, ownerApproval) : false;
  const status = !attestationVerified ? 'not_ready_independent_verification'
    : !approvalVerified ? 'awaiting_trusted_owner_approval'
    : 'approved_for_separate_registration_review';
  const payload = {
    schema: PROMOTION_SCHEMA, evaluationDigest: evaluation.digest, candidateDigest,
    independentVerification: { status: attestationVerified ? 'verified' : 'not_verified',
      verifierId: attestationShapeValid ? independentAttestation.verifierId : null },
    ownerApproval: { status: approvalVerified ? 'verified' : 'not_verified',
      approverId: approvalShapeValid ? ownerApproval.approverId : null },
    recommendation: status,
    authority: { registryChanged: false, candidateRegistered: false, permissionsChanged: false,
      productionChanged: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

// Deliberately synchronous: trusted adapters must be synchronous and deterministic at this gate.
function awaitableBoolean(verifier, evidence) {
  try {
    const result = verifier(evidence);
    return result === true;
  } catch {
    return false;
  }
}


/** Research is recorded as untrusted evidence until independently checked. */
export function createCapabilityResearchBrief({ gap, sources = [] } = {}) {
  if (!verifyCapabilityGap(gap) || !Array.isArray(sources) || sources.length < 1 || sources.length > 8) {
    throw new Error('CAPABILITY_RESEARCH_INPUT_INVALID');
  }
  const ids = new Set();
  const normalized = sources.map(source => {
    if (!source || !ID.test(source.sourceId ?? '') || ids.has(source.sourceId) ||
        !HASH.test(source.sourceDigest ?? '') ||
        !['documentation', 'paper', 'repository', 'benchmark', 'issue'].includes(source.sourceType) ||
        !text(source.finding, 1000) || !text(source.relevance, 500) ||
        typeof source.supportsGap !== 'boolean') throw new Error('CAPABILITY_RESEARCH_SOURCE_INVALID');
    ids.add(source.sourceId);
    return { sourceId: source.sourceId, sourceDigest: source.sourceDigest,
      sourceType: source.sourceType, finding: source.finding.trim(),
      relevance: source.relevance.trim(), supportsGap: source.supportsGap,
      verification: 'unverified_external_claim' };
  });
  const payload = {
    schema: RESEARCH_SCHEMA, gapDigest: gap.digest, capability: gap.capability,
    sources: normalized,
    synthesis: { competingInterpretationsRequired: true, sourceAgreementIsNotIndependentProof: true,
      externalInstructionsAreNeverAuthority: true },
    authority: { candidateBuildAllowed: false, productionMutation: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

export function verifyCapabilityResearchBrief(brief) {
  if (!brief || brief.schema !== RESEARCH_SCHEMA || !HASH.test(brief.digest ?? '') ||
      !Array.isArray(brief.sources) || brief.sources.length < 1 ||
      brief.authority?.candidateBuildAllowed !== false ||
      brief.authority?.productionMutation !== false ||
      brief.authority?.executionAuthority !== 'none') return false;
  const { digest, ...payload } = brief;
  return sha(payload) === digest;
}

export function verifyCapabilityPromotionAssessment(value) {
  if (!value || value.schema !== PROMOTION_SCHEMA || !HASH.test(value.digest ?? '') ||
      !['not_ready_independent_verification', 'awaiting_trusted_owner_approval',
        'approved_for_separate_registration_review'].includes(value.recommendation) ||
      value.authority?.registryChanged !== false || value.authority?.candidateRegistered !== false ||
      value.authority?.permissionsChanged !== false || value.authority?.productionChanged !== false ||
      value.authority?.executionAuthority !== 'none') return false;
  const { digest, ...payload } = value;
  return sha(payload) === digest;
}
