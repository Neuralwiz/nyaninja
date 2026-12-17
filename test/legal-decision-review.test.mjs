import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegalDecisionReview } from '../src/core/legal-decision-review.mjs';

const source = 'a'.repeat(64);
const fact = 'decision-page-2';
const base = {
  schema: 'nyaninja/legal-decision-review/v1',
  caseId: 'case-17',
  decisionId: 'decision-4',
  decisionMaker: 'Försäkringskassan',
  decisionTitle: 'Beslut om ersättning',
  decisionDate: '2026-10-12',
  receivedDate: '2026-10-15',
  decisionGrounds: ['Myndigheten bedömer att underlaget inte visar villkoret.'],
  sourceReferenceDigests: [source],
  findings: [{
    category: 'reasoning',
    status: 'partly_supported',
    issue: 'The decision does not explain how a decisive document was assessed.',
    supportingFactIds: [fact],
    sourceReferenceDigests: [source],
    analysis: 'The stated reason does not address the identified document.',
    openQuestions: ['Was the document included in the investigation?'],
    proposedNextSteps: ['Request the complete case file and a clarification.']
  }],
  appealDeadline: { status: 'unverified', dueDate: null, ruleSourceDigest: null },
  overallAssessment: 'concerns_identified'
};

test('creates an immutable review with traceable findings', () => {
  const review = createLegalDecisionReview(base);
  assert.equal(review.findings[0].supportingFactIds[0], fact);
  assert.ok(Object.isFrozen(review));
  assert.ok(Object.isFrozen(review.findings));
});

test('requires source and fact traceability for assessed findings', () => {
  assert.throws(() => createLegalDecisionReview({
    ...base, findings: [{ ...base.findings[0], sourceReferenceDigests: [] }]
  }), /LEGAL_DECISION_REVIEW_INVALID/);
  assert.throws(() => createLegalDecisionReview({
    ...base, findings: [{ ...base.findings[0], supportingFactIds: [] }]
  }), /LEGAL_DECISION_REVIEW_INVALID/);
});

test('allows an unassessed finding to preserve missing evidence without pretending it is proven', () => {
  const review = createLegalDecisionReview({
    ...base,
    findings: [{ ...base.findings[0], status: 'unassessed', supportingFactIds: [], sourceReferenceDigests: [] }]
  });
  assert.equal(review.findings[0].status, 'unassessed');
});

test('does not accept an unverified deadline as a calculated due date', () => {
  assert.throws(() => createLegalDecisionReview({
    ...base,
    appealDeadline: { status: 'unverified', dueDate: '2026-11-05', ruleSourceDigest: null }
  }), /LEGAL_DECISION_REVIEW_INVALID/);
});

test('requires the rule source and trigger evidence for a verified deadline', () => {
  assert.throws(() => createLegalDecisionReview({
    ...base,
    appealDeadline: {
      status: 'verified', dueDate: '2026-11-05', triggerDate: '2026-10-15',
      triggerEvent: 'Decision received', ruleSourceDigest: null,
      calculationMethod: 'Unknown', verificationNote: 'Checked'
    }
  }), /LEGAL_DECISION_REVIEW_INVALID/);
});

test('accepts a verified deadline only with source and trigger evidence', () => {
  const review = createLegalDecisionReview({
    ...base,
    appealDeadline: {
      status: 'verified', dueDate: '2026-11-05', triggerDate: '2026-10-15',
      triggerEvent: 'Decision received', triggerFactId: 'email-received-1',
      ruleSourceDigest: source, calculationMethod: 'Verified statutory rule and date convention',
      verificationNote: 'Rule version and receipt date checked against source evidence.'
    }
  });
  assert.equal(review.appealDeadline.status, 'verified');
  assert.equal(review.appealDeadline.triggerFactId, 'email-received-1');
  assert.throws(() => createLegalDecisionReview({
    ...base,
    appealDeadline: {
      status: 'verified', dueDate: '2026-10-14', triggerDate: '2026-10-15',
      triggerEvent: 'Decision received', triggerFactId: 'email-received-1',
      ruleSourceDigest: source, calculationMethod: 'Verified', verificationNote: 'Checked'
    }
  }), /LEGAL_DECISION_REVIEW_INVALID/);
});

test('rejects impossible dates and unknown overall assessments', () => {
  assert.throws(() => createLegalDecisionReview({ ...base, decisionDate: '2026-02-31' }),
    /LEGAL_DECISION_REVIEW_INVALID/);
  assert.throws(() => createLegalDecisionReview({ ...base, overallAssessment: 'looks_bad' }),
    /LEGAL_DECISION_REVIEW_INVALID/);
});
