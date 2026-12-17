import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegalCaseAssessment } from '../src/core/legal-case-assessment.mjs';
import { createLegalSourceReference } from '../src/core/legal-source-reference.mjs';
import { createLegalProposition } from '../src/core/legal-proposition.mjs';

const sourceReference = () => createLegalSourceReference({
  schema: 'nyaninja/legal-source/v1',
  sourceType: 'statute',
  bindingLevel: 'binding',
  title: 'Förvaltningslag (2017:900)',
  issuingBody: 'Sveriges riksdag',
  documentId: 'SFS-2017-900',
  citation: 'SFS 2017:900',
  jurisdiction: 'SE',
  version: '2026-01',
  uri: 'https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/forvaltningslag-2017900_sfs-2017-900/',
  locator: '9 §',
  publishedAt: '2017-06-22',
  effectiveFrom: '2018-07-01',
  retrievedAt: '2026-12-17T12:00:00Z',
  contentDigest: 'd'.repeat(64)
});

const proposition = (digest, factId = 'fact-1') => createLegalProposition({
  schema: 'nyaninja/legal-proposition/v1',
  kind: 'procedure',
  proposition: 'The case must be handled simply, quickly and cost-effectively without compromising legal certainty.',
  jurisdiction: 'SE',
  validForDate: '2026-12-17',
  sourceReferenceDigests: [digest],
  supportingFactIds: [factId],
  applicabilityConditions: ['The matter is within the scope of the Act.'],
  exceptions: ['Special legislation may modify the general rule.'],
  counterarguments: [],
  confidence: 'medium',
  unknowns: ['Whether a special statute applies.'],
  status: 'conditional'
});

const base = () => {
  const source = sourceReference();
  return {
    schema: 'nyaninja/legal-case-assessment/v1',
    tenantId: 'tenant-1',
    missionId: 'mission-1',
    caseId: 'case-1',
    asOfDate: '2026-12-17',
    sourceReferences: [source],
    factReferences: [{
      factId: 'fact-1',
      tenantId: 'tenant-1',
      missionId: 'mission-1',
      caseId: 'case-1',
      classification: 'source_fact',
      sourceReferenceDigests: [source.referenceDigest]
    }],
    propositions: [proposition(source.referenceDigest)],
    temporalResolutions: [{
      documentId: 'SFS-2017-900',
      jurisdiction: 'SE',
      asOfDate: '2026-12-17',
      status: 'resolved',
      reason: 'exactly_one_version_covers_date',
      candidateReferenceDigests: [source.referenceDigest],
      selectedReferenceDigest: source.referenceDigest
    }],
    decisionReviews: [{
      schema: 'nyaninja/legal-decision-review/v1',
      caseId: 'case-1',
      sourceReferenceDigests: [source.referenceDigest],
      findings: [{
        status: 'unassessed',
        supportingFactIds: [],
        sourceReferenceDigests: []
      }]
    }],
    openQuestions: ['Vilket datum delgavs beslutet?']
  };
};

test('creates an immutable case assessment from scoped IDs and verified digests only', () => {
  const assessment = createLegalCaseAssessment(base());
  assert.match(assessment.assessmentDigest, /^[a-f0-9]{64}$/);
  assert.equal(assessment.factReferences[0].factId, 'fact-1');
  assert.equal(assessment.temporalResolutions[0].selectedReferenceDigest, assessment.sourceReferenceDigests[0]);
  assert.equal(assessment.openQuestions.length, 1);
  assert.ok(Object.isFrozen(assessment));
  assert.ok(Object.isFrozen(assessment.factReferences));
  assert.ok(Object.isFrozen(assessment.sourceReferenceDigests));
  assert.ok(Object.isFrozen(assessment.temporalResolutions[0].candidateReferenceDigests));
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
  missingFact.propositions = [proposition(missingFact.sourceReferences[0].referenceDigest, 'fact-missing')];
  assert.throws(() => createLegalCaseAssessment(missingFact), {
    message: 'LEGAL_CASE_PROPOSITION_REFERENCE_INVALID'
  });

  const missingSource = base();
  missingSource.propositions = [proposition('c'.repeat(64))];
  assert.throws(() => createLegalCaseAssessment(missingSource), {
    message: 'LEGAL_CASE_PROPOSITION_REFERENCE_INVALID'
  });
});

test('rejects source and proposition records whose content no longer matches their digest', () => {
  const changedSource = base();
  changedSource.sourceReferences[0].title = 'Tampered source title';
  assert.throws(() => createLegalCaseAssessment(changedSource), {
    message: 'LEGAL_CASE_SOURCE_REFERENCE_DIGEST_MISMATCH'
  });

  const changedProposition = base();
  changedProposition.propositions[0].proposition = 'Tampered proposition';
  assert.throws(() => createLegalCaseAssessment(changedProposition), {
    message: 'LEGAL_CASE_PROPOSITION_DIGEST_MISMATCH'
  });
});

test('rejects temporal resolutions selecting a source outside the exact instrument and jurisdiction', () => {
  const input = base();
  input.temporalResolutions[0].documentId = 'SFS-1990-000';
  assert.throws(() => createLegalCaseAssessment(input), {
    message: 'LEGAL_CASE_TEMPORAL_REFERENCE_INVALID'
  });
});

test('rejects unresolved temporal metadata that tries to carry a selected version', () => {
  const input = base();
  input.temporalResolutions[0].status = 'ambiguous';
  input.temporalResolutions[0].selectedReferenceDigest = input.sourceReferences[0].referenceDigest;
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
    sourceReferenceDigests: [wrongFact.sourceReferences[0].referenceDigest]
  };
  assert.throws(() => createLegalCaseAssessment(wrongFact), {
    message: 'LEGAL_CASE_DECISION_REVIEW_REFERENCE_INVALID'
  });
});

test('rejects duplicate IDs and invalid dates', () => {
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
