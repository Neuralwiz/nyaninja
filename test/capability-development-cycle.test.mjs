import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createCapabilityGap, verifyCapabilityGap, createCapabilityHypotheses,
  verifyCapabilityHypotheses, createCapabilityResearchBrief, verifyCapabilityResearchBrief,
  assessCapabilityPromotion, verifyCapabilityPromotionAssessment
} from '../src/core/capability-development-cycle.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const gap = () => createCapabilityGap({
  gapId: 'gap-001', capability: 'cross_domain_transfer',
  taskClass: 'unseen structured problem solving',
  observation: 'The current toolchain cannot reliably transfer a verified method to a new task class.',
  impact: 'Repeated manual recovery and low generalization.',
  evidence: [{ receiptId: 'r12', receiptHash: hash('receipt-12'), kind: 'verification_gap' }],
  currentCoverage: ['web.read', 'workspace.read'],
  constraints: ['no production mutation', 'bounded cost']
});
const hypotheses = () => createCapabilityHypotheses({
  gap: gap(),
  hypotheses: [
    { id: 'h-reuse', strategy: 'reuse_existing', explanation: 'Improve orchestration of existing tools.',
      prediction: 'Better holdout performance without new code.', candidateDigest: hash('reuse'),
      baselineDigest: hash('baseline'), sourceDigests: [hash('docs-a')] },
    { id: 'h-compose', strategy: 'compose_existing', explanation: 'Compose existing tools behind a typed adapter.',
      prediction: 'Higher success on unseen tasks with bounded side effects.', candidateDigest: hash('compose'),
      baselineDigest: hash('baseline'), sourceDigests: [hash('docs-b')] },
    { id: 'h-control', strategy: 'no_change', explanation: 'Keep current implementation as control.',
      prediction: 'Observed gains may be noise or task leakage.', candidateDigest: hash('baseline'),
      baselineDigest: hash('baseline'), sourceDigests: [] }
  ]
});
const evaluation = () => ({
  schema: 'nyaninja/capability-evaluation/v1', digest: hash('evaluation'),
  verdict: 'capability_gain_supported'
});

test('capability gap is evidence-linked and non-executable', () => {
  const value = gap();
  assert.equal(verifyCapabilityGap(value), true);
  assert.equal(value.authority.executionAuthority, 'none');
  const changed = structuredClone(value);
  changed.observation = 'invented';
  assert.equal(verifyCapabilityGap(changed), false);
});
test('hypothesis set preserves competing approaches and a no-change control', () => {
  const value = hypotheses();
  assert.equal(verifyCapabilityHypotheses(value), true);
  assert.deepEqual(new Set(value.hypotheses.map(item => item.strategy)),
    new Set(['reuse_existing', 'compose_existing', 'no_change']));
  assert.equal(value.authority.promotionAllowed, false);
});
test('hypothesis set cannot omit no-change control', () => {
  const items = hypotheses().hypotheses.filter(item => item.strategy !== 'no_change');
  assert.throws(() => createCapabilityHypotheses({ gap: gap(), hypotheses: items }),
    /CAPABILITY_HYPOTHESES_REQUIRE_COMPETING_ALTERNATIVES_AND_CONTROL/);
});
test('promotion cannot proceed without trusted independent verifier and owner adapters', () => {
  const result = assessCapabilityPromotion({
    evaluation: evaluation(), candidateDigest: hash('compose'),
    independentAttestation: { status: 'passed', evaluationDigest: hash('evaluation'),
      candidateDigest: hash('compose'), verifierId: 'independent-verifier' },
    ownerApproval: { status: 'approved', evaluationDigest: hash('evaluation'),
      candidateDigest: hash('compose'), approverId: 'owner' }
  });
  assert.equal(result.recommendation, 'not_ready_independent_verification');
  assert.equal(result.authority.candidateRegistered, false);
});
test('promotion requires exact independent attestation and trusted owner approval', () => {
  const args = {
    evaluation: evaluation(), candidateDigest: hash('compose'),
    independentAttestation: { status: 'passed', evaluationDigest: hash('evaluation'),
      candidateDigest: hash('compose'), verifierId: 'independent-verifier' },
    ownerApproval: { status: 'approved', evaluationDigest: hash('evaluation'),
      candidateDigest: hash('compose'), approverId: 'owner' },
    verifyAttestation: () => true, verifyOwnerApproval: () => true
  };
  const result = assessCapabilityPromotion(args);
  assert.equal(result.recommendation, 'approved_for_separate_registration_review');
  assert.equal(result.authority.registryChanged, false);
  assert.equal(verifyCapabilityPromotionAssessment(result), true);
});
test('promotion rejects self-verification, mismatched digests and failed evaluation', () => {
  const result = assessCapabilityPromotion({
    evaluation: evaluation(), candidateDigest: hash('compose'),
    independentAttestation: { status: 'passed', evaluationDigest: hash('evaluation'),
      candidateDigest: hash('compose'), verifierId: 'candidate_author' },
    verifyAttestation: () => true
  });
  assert.equal(result.recommendation, 'not_ready_independent_verification');
  assert.throws(() => assessCapabilityPromotion({
    evaluation: { ...evaluation(), verdict: 'inconclusive' }, candidateDigest: hash('compose')
  }), /CAPABILITY_PROMOTION_EVIDENCE_INELIGIBLE/);
});

test('research brief preserves contradictory evidence and labels all claims unverified', () => {
  const value = createCapabilityResearchBrief({
    gap: gap(),
    sources: [
      { sourceId: 'doc-1', sourceDigest: hash('doc-1'), sourceType: 'documentation',
        finding: 'Typed composition can reuse existing tools.', relevance: 'Potential solution.', supportsGap: true },
      { sourceId: 'paper-2', sourceDigest: hash('paper-2'), sourceType: 'paper',
        finding: 'Narrow training can reduce transfer.', relevance: 'Counterevidence.', supportsGap: false }
    ]
  });
  assert.equal(verifyCapabilityResearchBrief(value), true);
  assert.equal(value.sources.every(source => source.verification === 'unverified_external_claim'), true);
  assert.equal(value.synthesis.sourceAgreementIsNotIndependentProof, true);
});
