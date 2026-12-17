import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boundedText = (value, max = 200) => typeof value === 'string' &&
  value.trim().length > 0 && value.length <= max;
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const unique = values => new Set(values).size === values.length;
const digestOf = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

/**
 * Build a compact case-level legal assessment from existing Life Admin case
 * references and the immutable legal contracts. It stores IDs and digests only:
 * no document text, personal data, or model-generated factual values.
 *
 * This is a consistency boundary, not a legal conclusion or a second case store.
 */
export function createLegalCaseAssessment(input) {
  if (!isRecord(input) || input.schema !== 'nyaninja/legal-case-assessment/v1' ||
      !boundedText(input.tenantId, 160) || !boundedText(input.missionId, 160) ||
      !boundedText(input.caseId, 200) || !validDate(input.asOfDate) ||
      !Array.isArray(input.sourceReferences) || input.sourceReferences.length > 200 ||
      !Array.isArray(input.factReferences) || input.factReferences.length > 500 ||
      !Array.isArray(input.propositions) || input.propositions.length > 200 ||
      !Array.isArray(input.temporalResolutions) || input.temporalResolutions.length > 200 ||
      !Array.isArray(input.decisionReviews) || input.decisionReviews.length > 100 ||
      !Array.isArray(input.openQuestions) || input.openQuestions.length > 100 ||
      !input.openQuestions.every(value => boundedText(value, 1000))) {
    fail('LEGAL_CASE_ASSESSMENT_INVALID');
  }

  const sourceDigests = input.sourceReferences.map(source => {
    if (!isRecord(source) || !DIGEST.test(source.referenceDigest || '') ||
        !boundedText(source.documentId, 200) || !boundedText(source.jurisdiction, 40)) {
      fail('LEGAL_CASE_SOURCE_REFERENCE_INVALID');
    }
    const { referenceDigest, ...record } = source;
    if (digestOf(record) !== referenceDigest) fail('LEGAL_CASE_SOURCE_REFERENCE_DIGEST_MISMATCH');
    return referenceDigest;
  });
  if (!unique(sourceDigests)) fail('LEGAL_CASE_SOURCE_REFERENCE_DUPLICATE');
  const sourceSet = new Set(sourceDigests);

  const factIds = input.factReferences.map(fact => {
    if (!isRecord(fact) || !boundedText(fact.factId, 200) ||
        fact.tenantId !== input.tenantId || fact.missionId !== input.missionId || fact.caseId !== input.caseId ||
        !['source_fact', 'model_interpretation', 'externally_verified', 'unknown'].includes(fact.classification) ||
        !Array.isArray(fact.sourceReferenceDigests) || fact.sourceReferenceDigests.length > 30 ||
        !fact.sourceReferenceDigests.every(digest => DIGEST.test(digest) && sourceSet.has(digest)) ||
        (fact.classification !== 'unknown' && fact.sourceReferenceDigests.length === 0)) {
      fail('LEGAL_CASE_FACT_REFERENCE_INVALID');
    }
    return fact.factId;
  });
  if (!unique(factIds)) fail('LEGAL_CASE_FACT_REFERENCE_DUPLICATE');
  const factSet = new Set(factIds);

  const propositions = input.propositions.map(proposition => {
    if (!isRecord(proposition) || proposition.schema !== 'nyaninja/legal-proposition/v1' ||
        !DIGEST.test(proposition.propositionDigest || '') ||
        !Array.isArray(proposition.sourceReferenceDigests) || proposition.sourceReferenceDigests.length === 0 ||
        !unique(proposition.sourceReferenceDigests) ||
        !proposition.sourceReferenceDigests.every(digest => sourceSet.has(digest)) ||
        !Array.isArray(proposition.supportingFactIds) || proposition.supportingFactIds.length === 0 ||
        !unique(proposition.supportingFactIds) ||
        !proposition.supportingFactIds.every(id => factSet.has(id))) {
      fail('LEGAL_CASE_PROPOSITION_REFERENCE_INVALID');
    }
    const { propositionDigest, ...record } = proposition;
    if (digestOf(record) !== propositionDigest) fail('LEGAL_CASE_PROPOSITION_DIGEST_MISMATCH');
    return propositionDigest;
  });
  if (!unique(propositions)) fail('LEGAL_CASE_PROPOSITION_DUPLICATE');

  const temporalResolutions = input.temporalResolutions.map(resolution => {
    if (!isRecord(resolution) || !boundedText(resolution.documentId, 200) ||
        !boundedText(resolution.jurisdiction, 40) || !['resolved', 'unresolved', 'not_in_force', 'ambiguous'].includes(resolution.status) ||
        resolution.asOfDate !== input.asOfDate ||
        !Array.isArray(resolution.candidateReferenceDigests) ||
        !resolution.candidateReferenceDigests.every(digest => sourceSet.has(digest) &&
          input.sourceReferences.some(source => source.referenceDigest === digest &&
            source.documentId === resolution.documentId &&
            source.jurisdiction.toUpperCase() === resolution.jurisdiction.toUpperCase())) ||
        (resolution.status === 'resolved' &&
          (!DIGEST.test(resolution.selectedReferenceDigest || '') ||
           !resolution.candidateReferenceDigests.includes(resolution.selectedReferenceDigest))) ||
        (resolution.status !== 'resolved' && resolution.selectedReferenceDigest != null)) {
      fail('LEGAL_CASE_TEMPORAL_REFERENCE_INVALID');
    }
    return Object.freeze({
      documentId: resolution.documentId,
      jurisdiction: resolution.jurisdiction,
      asOfDate: resolution.asOfDate,
      status: resolution.status,
      reason: resolution.reason,
      candidateReferenceDigests: Object.freeze([...resolution.candidateReferenceDigests].sort()),
      ...(resolution.status === 'resolved'
        ? { selectedReferenceDigest: resolution.selectedReferenceDigest } : {})
    });
  });

  const decisionReviews = input.decisionReviews.map(review => {
    if (!isRecord(review) || review.schema !== 'nyaninja/legal-decision-review/v1' ||
        review.caseId !== input.caseId ||
        !Array.isArray(review.sourceReferenceDigests) ||
        !review.sourceReferenceDigests.every(digest => sourceSet.has(digest)) ||
        !Array.isArray(review.findings) ||
        !review.findings.every(finding => isRecord(finding) &&
          ['supported', 'partly_supported', 'unsupported', 'unassessed', 'not_applicable'].includes(finding.status) &&
          Array.isArray(finding.supportingFactIds) && Array.isArray(finding.sourceReferenceDigests) &&
          (finding.status === 'unassessed' ||
            (finding.supportingFactIds.length > 0 && finding.sourceReferenceDigests.length > 0 &&
             finding.supportingFactIds.every(id => factSet.has(id)) &&
             finding.sourceReferenceDigests.every(digest => sourceSet.has(digest)))))) {
      fail('LEGAL_CASE_DECISION_REVIEW_REFERENCE_INVALID');
    }
    return review;
  });

  const body = {
    schema: input.schema,
    tenantId: input.tenantId.trim(),
    missionId: input.missionId.trim(),
    caseId: input.caseId.trim(),
    asOfDate: input.asOfDate,
    sourceReferenceDigests: [...sourceDigests].sort(),
    factReferences: input.factReferences.map(fact => ({
      factId: fact.factId.trim(),
      tenantId: input.tenantId.trim(),
      missionId: input.missionId.trim(),
      caseId: input.caseId.trim(),
      classification: fact.classification,
      sourceReferenceDigests: [...fact.sourceReferenceDigests].sort()
    })).sort((a, b) => a.factId.localeCompare(b.factId)),
    propositionDigests: [...propositions].sort(),
    temporalResolutions,
    decisionReviewDigests: decisionReviews.map(review =>
      createHash('sha256').update(canonicalJson(review)).digest('hex')).sort(),
    openQuestions: input.openQuestions.map(value => value.trim())
  };
  const assessmentDigest = createHash('sha256').update(canonicalJson(body)).digest('hex');
  return Object.freeze({
    ...body,
    sourceReferenceDigests: Object.freeze(body.sourceReferenceDigests),
    factReferences: Object.freeze(body.factReferences.map(Object.freeze)),
    propositionDigests: Object.freeze(body.propositionDigests),
    temporalResolutions: Object.freeze(temporalResolutions),
    decisionReviewDigests: Object.freeze(body.decisionReviewDigests),
    openQuestions: Object.freeze(body.openQuestions),
    assessmentDigest
  });
}
