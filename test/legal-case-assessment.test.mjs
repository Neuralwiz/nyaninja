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
  assert.ok(Object.isFrozen(assessment.propositionDigests));
  assert.ok(Object.isFrozen(assessment.decisionReviewDigests));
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
  changedSource.sourceReferences[0] = { ...changedSource.sourceReferences[0], title: 'Tampered source title' };
  assert.throws(() => createLegalCaseAssessment(changedSource), {
    message: 'LEGAL_CASE_SOURCE_REFERENCE_DIGEST_MISMATCH'
  });

  const changedProposition = base();
  changedProposition.propositions[0] = { ...changedProposition.propositions[0], proposition: 'Tampered proposition' };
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

import { resolveLegalSourceVersion } from '../src/core/legal-temporal-resolver.mjs';
import { createLegalDecisionReview } from '../src/core/legal-decision-review.mjs';

test('end-to-end: source versions resolve, proposition and decision review bind to case evidence', () => {
  const makeVersion = (version, effectiveFrom, effectiveTo, contentDigest) =>
    createLegalSourceReference({
      schema: 'nyaninja/legal-source/v1',
      sourceType: 'statute',
      bindingLevel: 'binding',
      title: 'Synthetic administrative procedure statute',
      issuingBody: 'Synthetic legislature',
      documentId: 'SFS-SYNTH-1',
      citation: 'SFS-SYNTH-1',
      jurisdiction: 'SE',
      version,
      uri: 'https://example.org/law/synthetic',
      locator: '§ 1',
      publishedAt: effectiveFrom,
      effectiveFrom,
      effectiveTo,
      retrievedAt: '2026-12-17T12:00:00Z',
      contentDigest
    });

  const older = makeVersion('v1', '2018-01-01', '2020-12-31', '1'.repeat(64));
  const newer = makeVersion('v2', '2021-01-01', null, '2'.repeat(64));
  const asOfDate = '2019-06-01';
  const resolution = resolveLegalSourceVersion({
    documentId: 'SFS-SYNTH-1',
    jurisdiction: 'SE',
    asOfDate,
    references: [older, newer]
  });
  assert.equal(resolution.status, 'resolved');
  assert.equal(resolution.selectedReferenceDigest, older.referenceDigest);

  const fact = {
    factId: 'decision-received',
    tenantId: 'tenant-synthetic',
    missionId: 'mission-synthetic',
    caseId: 'case-synthetic',
    classification: 'source_fact',
    sourceReferenceDigests: [older.referenceDigest]
  };
  const legalProposition = createLegalProposition({
    schema: 'nyaninja/legal-proposition/v1',
    kind: 'procedure',
    proposition: 'The synthetic procedure rule applied on the evidenced event date.',
    jurisdiction: 'SE',
    validForDate: asOfDate,
    sourceReferenceDigests: [older.referenceDigest],
    supportingFactIds: [fact.factId],
    applicabilityConditions: ['The synthetic case falls within the instrument scope.'],
    exceptions: [],
    counterarguments: ['A special statute may provide a different procedure.'],
    confidence: 'medium',
    unknowns: ['Special-law applicability has not yet been resolved.'],
    status: 'conditional'
  });
  const review = createLegalDecisionReview({
    schema: 'nyaninja/legal-decision-review/v1',
    caseId: 'case-synthetic',
    decisionId: 'decision-synthetic',
    decisionMaker: 'Synthetic public authority',
    decisionTitle: 'Synthetic decision',
    decisionDate: asOfDate,
    receivedDate: null,
    decisionGrounds: ['Synthetic stated reason'],
    sourceReferenceDigests: [older.referenceDigest],
    findings: [{
      category: 'legal_basis',
      status: 'supported',
      issue: 'The historical version is traceable.',
      supportingFactIds: [fact.factId],
      sourceReferenceDigests: [older.referenceDigest],
      analysis: 'The resolver selected the only version effective on the event date.',
      openQuestions: ['Does a special statute alter the rule?'],
      proposedNextSteps: ['Check the governing special statute.']
    }],
    appealDeadline: { status: 'unverified' },
    overallAssessment: 'requires_human_review'
  });

  const assessment = createLegalCaseAssessment({
    schema: 'nyaninja/legal-case-assessment/v1',
    tenantId: fact.tenantId,
    missionId: fact.missionId,
    caseId: fact.caseId,
    asOfDate,
    sourceReferences: [older, newer],
    factReferences: [fact],
    propositions: [legalProposition],
    temporalResolutions: [resolution],
    decisionReviews: [review],
    openQuestions: ['Kontrollera eventuell speciallagstiftning.']
  });

  assert.equal(assessment.temporalResolutions[0].selectedReferenceDigest, older.referenceDigest);
  assert.deepEqual(assessment.propositionDigests, [legalProposition.propositionDigest]);
  assert.equal(assessment.decisionReviewDigests.length, 1);
  assert.equal(assessment.factReferences[0].classification, 'source_fact');
});

test('end-to-end: overlapping legal versions remain ambiguous and cannot be promoted to selected', () => {
  const first = createLegalSourceReference({
    schema: 'nyaninja/legal-source/v1', sourceType: 'statute', bindingLevel: 'binding',
    title: 'Synthetic law', issuingBody: 'Synthetic legislature', documentId: 'SFS-OVERLAP',
    citation: 'SFS-OVERLAP', jurisdiction: 'SE', version: 'v1',
    uri: 'https://example.org/law/overlap', locator: '§ 1',
    publishedAt: '2020-01-01', effectiveFrom: '2020-01-01', effectiveTo: '2022-12-31',
    retrievedAt: '2026-12-17T12:00:00Z', contentDigest: '3'.repeat(64)
  });
  const second = createLegalSourceReference({
    schema: 'nyaninja/legal-source/v1', sourceType: 'statute', bindingLevel: 'binding',
    title: 'Synthetic law', issuingBody: 'Synthetic legislature', documentId: 'SFS-OVERLAP',
    citation: 'SFS-OVERLAP', jurisdiction: 'SE', version: 'v2',
    uri: 'https://example.org/law/overlap', locator: '§ 1',
    publishedAt: '2021-01-01', effectiveFrom: '2021-01-01', effectiveTo: null,
    retrievedAt: '2026-12-17T12:00:00Z', contentDigest: '4'.repeat(64)
  });
  const resolution = resolveLegalSourceVersion({
    documentId: 'SFS-OVERLAP', jurisdiction: 'SE', asOfDate: '2021-06-01',
    references: [first, second]
  });
  assert.equal(resolution.status, 'ambiguous');
  assert.equal(resolution.selectedReferenceDigest, undefined);

  const assessment = createLegalCaseAssessment({
    schema: 'nyaninja/legal-case-assessment/v1',
    tenantId: 'tenant-overlap',
    missionId: 'mission-overlap',
    caseId: 'case-overlap',
    asOfDate: '2021-06-01',
    sourceReferences: [first, second],
    factReferences: [],
    propositions: [],
    temporalResolutions: [resolution],
    decisionReviews: [],
    openQuestions: ['Vilken version gäller?']
  });
  assert.equal(assessment.temporalResolutions[0].status, 'ambiguous');
  assert.equal('selectedReferenceDigest' in assessment.temporalResolutions[0], false);
});
