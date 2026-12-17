import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegalCaseAssessment } from '../src/core/legal-case-assessment.mjs';

const sourceDigest = 'a'.repeat(64);
const propositionDigest = 'b'.repeat(64);
const base = () => ({
  schema: 'nyaninja/legal-case-assessment/v1',
  tenantId: 'tenant-1',
  missionId: 'mission-1',
  caseId: 'case-1',
  asOfDate: '2026-12-17',
  sourceReferences: [{
    referenceDigest: sourceDigest,
    documentId: 'SFS-2017-900',
    jurisdiction: 'SE'
  }],
  factReferences: [{
    factId: 'fact-1',
    tenantId: 'tenant-1',
    missionId: 'mission-1',
    caseId: 'case-1',
    classification: 'source_fact',
    sourceReferenceDigests: [sourceDigest]
  }],
  propositions: [{
    schema: 'nyaninja/legal-proposition/v1',
    propositionDigest,
    sourceReferenceDigests: [sourceDigest],
    supportingFactIds: ['fact-1']
  }],
  temporalResolutions: [{
    documentId: 'SFS-2017-900',
    jurisdiction: 'SE',
    asOfDate: '2026-12-17',
    status: 'resolved',
    reason: 'exactly_one_version_covers_date',
    candidateReferenceDigests: [sourceDigest],
    selectedReferenceDigest: sourceDigest
  }],
  decisionReviews: [{
    schema: 'nyaninja/legal-decision-review/v1',
    caseId: 'case-1',
    sourceReferenceDigests: [sourceDigest],
    findings: [{
      status: 'unassessed',
      supportingFactIds: [],
      sourceReferenceDigests: []
    }]
  }],
  openQuestions: ['Vilket datum delgavs beslutet?']
});

test('creates an immutable case assessment from scoped IDs and digests only', () => {
  const assessment = createLegalCaseAssessment(base());
  assert.match(assessment.assessmentDigest, /^[a-f0-9]{64}$/);
  assert.equal(assessment.factReferences[0].factId, 'fact-1');
  assert.equal(assessment.temporalResolutions[0].selectedReferenceDigest, sourceDigest);
  assert.equal(assessment.openQuestions.length, 1);
  assert.ok(Object.isFrozen(assessment));
  assert.ok(Object.isFrozen(assessment.factReferences));
});

test('assessment digest is deterministic regardless of source and fact input ordering', () => {
  const first = base();
  const second = base();
  second.factReferences.reverse();
  second.sourceReferences.reverse();
  assert.equal(
    createLegalCaseAssessment(first).assessmentDigest,
    createLegalCaseAssessment(second).assessmentDigest
  );
});

test('rejects a fact reference crossing tenant, Mission or case scope', () => {
  for (const patch of [
    { tenantId: 'tenant-2' },
    { missionId: 'mission-2' },
    { caseId: 'case-2' }
  ]) {
    const input = base();
    Object.assign(input.factReferences[0], patch);
    assert.throws(() => createLegalCaseAssessment(input), {
      message: 'LEGAL_CASE_FACT_REFERENCE_INVALID'
    });
  }
});

test('rejects propositions that cite unknown evidence facts or legal sources', () => {
  const missingFact = base();
  missingFact.propositions[0].supportingFactIds = ['fact-missing'];
  assert.throws(() => createLegalCaseAssessment(missingFact), {
    message: 'LEGAL_CASE_PROPOSITION_REFERENCE_INVALID'
  });

  const missingSource = base();
  missingSource.propositions[0].sourceReferenceDigests = ['c'.repeat(64)];
  assert.throws(() => createLegalCaseAssessment(missingSource), {
    message: 'LEGAL_CASE_PROPOSITION_REFERENCE_INVALID'
  });
});

test('rejects temporal resolutions selecting a source outside the exact instrument and jurisdiction', () => {
  const input = base();
  input.sourceReferences[0].documentId = 'SFS-1990-000';
  assert.throws(() => createLegalCaseAssessment(input), {
    message: 'LEGAL_CASE_TEMPORAL_REFERENCE_INVALID'
  });
});

test('rejects unresolved temporal metadata that tries to carry a selected version', () => {
  const input = base();
  input.temporalResolutions[0].status = 'ambiguous';
  input.temporalResolutions[0].selectedReferenceDigest = sourceDigest;
  assert.throws(() => createLegalCaseAssessment(input), {
    message: 'LEGAL_CASE_TEMPORAL_REFERENCE_INVALID'
  });
});

test('rejects decision reviews for another case or with unbound evidence', () => {
  const wrongCase = base();
  wrongCase.decisionReviews[0].caseId = 'case-2';
  assert.throws(() => createLegalCaseAssessment(wrongCase), {
    message: 'LEGAL_CASE_DECISION_REVIEW_REFERENCE_INVALID'
  });

  const wrongFact = base();
  wrongFact.decisionReviews[0].findings[0] = {
    status: 'supported',
    supportingFactIds: ['fact-not-in-case'],
    sourceReferenceDigests: [sourceDigest]
  };
  assert.throws(() => createLegalCaseAssessment(wrongFact), {
    message: 'LEGAL_CASE_DECISION_REVIEW_REFERENCE_INVALID'
  });
});

test('rejects duplicate IDs, duplicate source digests and invalid dates', () => {
  const duplicateFact = base();
  duplicateFact.factReferences.push({ ...duplicateFact.factReferences[0] });
  assert.throws(() => createLegalCaseAssessment(duplicateFact), {
    message: 'LEGAL_CASE_FACT_REFERENCE_DUPLICATE'
  });

  const invalidDate = base();
  invalidDate.asOfDate = '2026-02-30';
  assert.throws(() => createLegalCaseAssessment(invalidDate), {
    message: 'LEGAL_CASE_ASSESSMENT_INVALID'
  });
});
