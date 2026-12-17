import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { createLegalCaseAssessment } from '../src/core/legal-case-assessment.mjs';
import { createLegalSourceReference } from '../src/core/legal-source-reference.mjs';
import { createLegalProposition } from '../src/core/legal-proposition.mjs';
import { createLegalDecisionReview } from '../src/core/legal-decision-review.mjs';
import { createLegalCaseBrief } from '../src/core/legal-case-brief.mjs';

const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const source = () => createLegalSourceReference({
  schema: 'nyaninja/legal-source/v1', sourceType: 'statute', bindingLevel: 'binding',
  title: 'Synthetic Swedish administrative procedure statute', issuingBody: 'Synthetic legislature',
  documentId: 'SFS-SYNTH-1', citation: 'SFS-SYNTH-1', jurisdiction: 'SE', version: 'v1',
  uri: 'https://example.org/law/synthetic', locator: '§ 1', publishedAt: '2020-01-01',
  effectiveFrom: '2020-01-01', retrievedAt: '2026-12-17T12:00:00Z', contentDigest: 'a'.repeat(64)
});

function fixture({ authority = 'Försäkringskassan', caseType = 'social-insurance' } = {}) {
  const legalSource = source();
  const facts = [
    { factId: 'decision-date', tenantId: 'tenant-demo', missionId: 'mission-demo', caseId: 'case-demo',
      classification: 'source_fact', sourceReferenceDigests: [legalSource.referenceDigest] },
    { factId: 'receipt-date', tenantId: 'tenant-demo', missionId: 'mission-demo', caseId: 'case-demo',
      classification: 'unknown', sourceReferenceDigests: [] }
  ];
  const proposition = createLegalProposition({
    schema: 'nyaninja/legal-proposition/v1', kind: 'procedure',
    proposition: 'The authority must apply the governing procedure to the established case facts.',
    jurisdiction: 'SE', validForDate: '2026-12-17',
    sourceReferenceDigests: [legalSource.referenceDigest], supportingFactIds: ['decision-date'],
    applicabilityConditions: ['The matter falls within the statute scope.'],
    exceptions: ['Special legislation may modify the general rule.'],
    counterarguments: ['The authority may rely on a special statutory procedure.'],
    confidence: 'medium', unknowns: ['The receipt date remains unknown.'], status: 'conditional'
  });
  const review = createLegalDecisionReview({
    schema: 'nyaninja/legal-decision-review/v1', caseId: 'case-demo', decisionId: 'decision-demo',
    decisionMaker: authority, decisionTitle: 'Synthetic decision', decisionDate: '2026-12-10',
    receivedDate: null, decisionGrounds: ['Synthetic stated reason'],
    sourceReferenceDigests: [legalSource.referenceDigest],
    findings: [{ category: 'procedure', status: 'unassessed', issue: 'Receipt timing is not established.',
      supportingFactIds: [], sourceReferenceDigests: [], analysis: 'Do not infer a deadline.',
      openQuestions: ['When was the decision received?'], proposedNextSteps: ['Ask the user for proof of receipt.'] }],
    appealDeadline: { status: 'unverified' }, overallAssessment: 'requires_human_review'
  });
  const assessment = createLegalCaseAssessment({
    schema: 'nyaninja/legal-case-assessment/v1', tenantId: 'tenant-demo', missionId: 'mission-demo',
    caseId: 'case-demo', asOfDate: '2026-12-17', sourceReferences: [legalSource],
    factReferences: facts, propositions: [proposition], temporalResolutions: [{
      documentId: 'SFS-SYNTH-1', jurisdiction: 'SE', asOfDate: '2026-12-17', status: 'resolved',
      reason: 'exactly_one_version_covers_date', candidateReferenceDigests: [legalSource.referenceDigest],
      selectedReferenceDigest: legalSource.referenceDigest
    }], decisionReviews: [review], openQuestions: ['When was the decision received?']
  });
  const brief = createLegalCaseBrief({
    assessment, title: 'Synthetic case review', caseType,
    sources: [legalSource],
    facts: [
      { ...facts[0], summary: 'A decision was issued on 10 December 2026.' },
      { ...facts[1], summary: 'The date the user received the decision is not established.' }
    ],
    propositions: [proposition], decisionReviews: [review],
    timelineEvents: [{ date: '2026-12-10', label: 'Decision issued', factIds: ['decision-date'] }],
    authorityClaims: [{ statement: 'The authority says the statutory criteria were not met.', factIds: ['decision-date'] }],
    missingEvidence: ['Proof of the date the decision was received.'],
    nextActions: ['Obtain the decision envelope or secure digital delivery timestamp.']
  });
  return { legalSource, facts, proposition, review, assessment, brief };
}

test('builds evidence-linked Swedish administrative case brief without inventing a deadline', () => {
  for (const [authority, caseType] of [
    ['Försäkringskassan', 'social-insurance'],
    ['Kronofogden', 'debt-enforcement']
  ]) {
    const { brief } = fixture({ authority, caseType });
    assert.equal(brief.caseType, caseType);
    assert.equal(brief.whatHappened[0].certainty, 'evidence_backed');
    assert.equal(brief.verifiedFacts.length, 1);
    assert.equal(brief.interpretationsAndUnknowns.length, 1);
    assert.equal(brief.authorityClaims.length, 1);
    assert.equal(brief.rightsAndDuties[0].status, 'conditional');
    assert.deepEqual(brief.deadlines, [{ status: 'unverified' }]);
    assert.ok(brief.risksAndCounterarguments.some(value => value.includes('Special legislation')));
    assert.equal(brief.sources[0].uri, 'https://example.org/law/synthetic');
    assert.match(brief.briefDigest, /^[a-f0-9]{64}$/);
    assert.ok(Object.isFrozen(brief));
  }
});

test('rejects source or fact references outside the assessment graph', () => {
  const fixtureData = fixture();
  assert.throws(() => createLegalCaseBrief({
    assessment: fixtureData.assessment, title: 'Bad', caseType: 'social-insurance',
    sources: [], facts: [], propositions: [], decisionReviews: [],
    timelineEvents: [], authorityClaims: [], missingEvidence: [], nextActions: []
  }), { message: 'LEGAL_CASE_BRIEF_SOURCE_SET_MISMATCH' });

  const bad = fixture();
  assert.throws(() => createLegalCaseBrief({
    ...{
      assessment: bad.assessment, title: 'Bad', caseType: 'social-insurance',
      sources: [bad.legalSource],
      facts: [{ factId: 'alien-fact', classification: 'source_fact',
        sourceReferenceDigests: [bad.legalSource.referenceDigest], summary: 'Untrusted' }],
      propositions: [bad.proposition], decisionReviews: [bad.review],
      timelineEvents: [], authorityClaims: [], missingEvidence: [], nextActions: []
    }
  }), { message: 'LEGAL_CASE_BRIEF_FACT_NOT_IN_ASSESSMENT' });
});

test('rejects tampered source and proposition content', () => {
  const data = fixture();
  assert.throws(() => createLegalCaseBrief({
    assessment: data.assessment, title: 'Tampered', caseType: 'social-insurance',
    sources: [{ ...data.legalSource, title: 'Tampered source' }],
    facts: [{ ...data.facts[0], summary: 'Issued' }, { ...data.facts[1], summary: 'Unknown' }],
    propositions: [data.proposition], decisionReviews: [data.review],
    timelineEvents: [], authorityClaims: [], missingEvidence: [], nextActions: []
  }), { message: 'LEGAL_CASE_BRIEF_SOURCE_DIGEST_MISMATCH' });

  assert.throws(() => createLegalCaseBrief({
    assessment: data.assessment, title: 'Tampered', caseType: 'social-insurance',
    sources: [data.legalSource],
    facts: [{ ...data.facts[0], summary: 'Issued' }, { ...data.facts[1], summary: 'Unknown' }],
    propositions: [{ ...data.proposition, proposition: 'Changed' }], decisionReviews: [data.review],
    timelineEvents: [], authorityClaims: [], missingEvidence: [], nextActions: []
  }), { message: 'LEGAL_CASE_BRIEF_PROPOSITION_UNBOUND' });
});

test('does not mark deadlines verified without a source-bound trigger fact', () => {
  const data = fixture();
  const forgedReview = { ...data.review, appealDeadline: {
    status: 'verified', dueDate: '2027-01-10', triggerDate: '2026-12-10',
    triggerEvent: 'Received', triggerFactId: 'missing-receipt-fact',
    ruleSourceDigest: data.legalSource.referenceDigest,
    calculationMethod: 'synthetic', verificationNote: 'synthetic'
  }};
  const forgedAssessment = createLegalCaseAssessment({
    schema: 'nyaninja/legal-case-assessment/v1', tenantId: 'tenant-demo', missionId: 'mission-demo',
    caseId: 'case-demo', asOfDate: '2026-12-17', sourceReferences: [data.legalSource],
    factReferences: data.facts, propositions: [data.proposition],
    temporalResolutions: [{ documentId: 'SFS-SYNTH-1', jurisdiction: 'SE',
      asOfDate: '2026-12-17', status: 'resolved', reason: 'exactly_one_version_covers_date',
      candidateReferenceDigests: [data.legalSource.referenceDigest],
      selectedReferenceDigest: data.legalSource.referenceDigest }],
    decisionReviews: [forgedReview], openQuestions: []
  });
  assert.throws(() => createLegalCaseBrief({
    assessment: forgedAssessment, title: 'Forged deadline', caseType: 'social-insurance',
    sources: [data.legalSource],
    facts: [{ ...data.facts[0], summary: 'Decision issued.' }, { ...data.facts[1], summary: 'Unknown.' }],
    propositions: [data.proposition], decisionReviews: [forgedReview],
    timelineEvents: [], authorityClaims: [], missingEvidence: [], nextActions: []
  }), { message: 'LEGAL_CASE_BRIEF_DEADLINE_EVIDENCE_INVALID' });
});

test('rejects ungrounded timeline and authority claims', () => {
  const data = fixture();
  const input = {
    assessment: data.assessment, title: 'Invalid', caseType: 'social-insurance',
    sources: [data.legalSource],
    facts: [{ ...data.facts[0], summary: 'Issued' }, { ...data.facts[1], summary: 'Unknown' }],
    propositions: [data.proposition], decisionReviews: [data.review],
    timelineEvents: [{ date: '2026-12-10', label: 'Made up', factIds: ['not-a-fact'] }],
    authorityClaims: [], missingEvidence: [], nextActions: []
  };
  assert.throws(() => createLegalCaseBrief(input), { message: 'LEGAL_CASE_BRIEF_TIMELINE_INVALID' });
});
