import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 1200) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const unique = values => new Set(values).size === values.length;
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};

/**
 * Build a readable projection over the existing immutable legal assessment.
 * It carries no new case state and cannot dispatch external actions.
 */
export function createLegalCaseBrief(input) {
  if (!isRecord(input) || !isRecord(input.assessment) ||
      input.assessment.schema !== 'nyaninja/legal-case-assessment/v1' ||
      !DIGEST.test(input.assessment.assessmentDigest || '') ||
      !text(input.title, 240) || !text(input.caseType, 80) ||
      !Array.isArray(input.sources) || !Array.isArray(input.facts) ||
      !Array.isArray(input.propositions) || !Array.isArray(input.decisionReviews) ||
      !Array.isArray(input.timelineEvents) || !Array.isArray(input.authorityClaims) ||
      !Array.isArray(input.missingEvidence) || !Array.isArray(input.nextActions) ||
      input.sources.length > 200 || input.facts.length > 500 ||
      input.propositions.length > 200 || input.decisionReviews.length > 100 ||
      input.timelineEvents.length > 500 || input.authorityClaims.length > 100 ||
      input.missingEvidence.length > 100 || input.nextActions.length > 100) {
    fail('LEGAL_CASE_BRIEF_INVALID');
  }

  const assessment = input.assessment;
  const sourceMap = new Map(input.sources.map(source => {
    if (!isRecord(source) || !DIGEST.test(source.referenceDigest || '') ||
        !text(source.title, 500) || !text(source.uri, 2000) ||
        !text(source.sourceType, 60) || !text(source.bindingLevel, 60) ||
        !text(source.documentId, 200) || !text(source.jurisdiction, 40)) {
      fail('LEGAL_CASE_BRIEF_SOURCE_INVALID');
    }
    const { referenceDigest, ...record } = source;
    if (digest(record) !== referenceDigest) fail('LEGAL_CASE_BRIEF_SOURCE_DIGEST_MISMATCH');
    return [referenceDigest, source];
  }));
  if (sourceMap.size !== input.sources.length ||
      [...sourceMap.keys()].some(value => !assessment.sourceReferenceDigests.includes(value)) ||
      assessment.sourceReferenceDigests.some(value => !sourceMap.has(value))) {
    fail('LEGAL_CASE_BRIEF_SOURCE_SET_MISMATCH');
  }

  const factMap = new Map(input.facts.map(fact => {
    if (!isRecord(fact) || !text(fact.factId, 200) || !text(fact.summary, 1200) ||
        !['source_fact', 'model_interpretation', 'externally_verified', 'unknown'].includes(fact.classification) ||
        !Array.isArray(fact.sourceReferenceDigests) ||
        !fact.sourceReferenceDigests.every(value => sourceMap.has(value))) {
      fail('LEGAL_CASE_BRIEF_FACT_INVALID');
    }
    const reference = assessment.factReferences.find(item => item.factId === fact.factId);
    if (!reference || reference.classification !== fact.classification ||
        canonicalJson([...reference.sourceReferenceDigests].sort()) !==
          canonicalJson([...fact.sourceReferenceDigests].sort())) {
      fail('LEGAL_CASE_BRIEF_FACT_NOT_IN_ASSESSMENT');
    }
    return [fact.factId, fact];
  }));
  if (factMap.size !== input.facts.length ||
      factMap.size !== assessment.factReferences.length) fail('LEGAL_CASE_BRIEF_FACT_SET_MISMATCH');

  const propositionMap = new Map(input.propositions.map(proposition => {
    if (!isRecord(proposition) || !DIGEST.test(proposition.propositionDigest || '')) {
      fail('LEGAL_CASE_BRIEF_PROPOSITION_INVALID');
    }
    const { propositionDigest, ...record } = proposition;
    if (digest(record) !== propositionDigest ||
        !assessment.propositionDigests.includes(propositionDigest) ||
        !proposition.sourceReferenceDigests.every(value => sourceMap.has(value)) ||
        !proposition.supportingFactIds.every(value => factMap.has(value))) {
      fail('LEGAL_CASE_BRIEF_PROPOSITION_UNBOUND');
    }
    return [propositionDigest, proposition];
  }));
  if (propositionMap.size !== input.propositions.length ||
      propositionMap.size !== assessment.propositionDigests.length) {
    fail('LEGAL_CASE_BRIEF_PROPOSITION_SET_MISMATCH');
  }

  const reviewMap = new Map(input.decisionReviews.map(review => {
    if (!isRecord(review) || review.caseId !== assessment.caseId) fail('LEGAL_CASE_BRIEF_REVIEW_INVALID');
    const reviewDigest = digest(review);
    if (!assessment.decisionReviewDigests.includes(reviewDigest)) fail('LEGAL_CASE_BRIEF_REVIEW_UNBOUND');
    for (const finding of review.findings) {
      if (finding.status !== 'unassessed' &&
          (!finding.supportingFactIds.every(id => factMap.has(id)) ||
           !finding.sourceReferenceDigests.every(value => sourceMap.has(value)))) {
        fail('LEGAL_CASE_BRIEF_REVIEW_EVIDENCE_INVALID');
      }
    }
    return [reviewDigest, review];
  }));
  if (reviewMap.size !== input.decisionReviews.length ||
      reviewMap.size !== assessment.decisionReviewDigests.length) {
    fail('LEGAL_CASE_BRIEF_REVIEW_SET_MISMATCH');
  }

  const timelineEvents = input.timelineEvents.map(event => {
    if (!isRecord(event) || !date(event.date) || !text(event.label, 300) ||
        !Array.isArray(event.factIds) || event.factIds.length === 0 ||
        !unique(event.factIds) || !event.factIds.every(id => factMap.has(id))) {
      fail('LEGAL_CASE_BRIEF_TIMELINE_INVALID');
    }
    return {
      date: event.date,
      label: event.label.trim(),
      factIds: [...event.factIds].sort(),
      certainty: event.factIds.every(id =>
        ['source_fact', 'externally_verified'].includes(factMap.get(id).classification))
        ? 'evidence_backed' : 'interpretation_or_unknown'
    };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));

  const authorityClaims = input.authorityClaims.map(claim => {
    if (!isRecord(claim) || !text(claim.statement, 1200) ||
        !Array.isArray(claim.factIds) || claim.factIds.length === 0 ||
        !claim.factIds.every(id => factMap.has(id))) fail('LEGAL_CASE_BRIEF_AUTHORITY_CLAIM_INVALID');
    return { statement: claim.statement.trim(), factIds: [...claim.factIds].sort() };
  });

  const deadlines = [];
  for (const review of input.decisionReviews) {
    const deadline = review.appealDeadline;
    if (deadline?.status === 'verified') {
      if (!date(deadline.dueDate) || !factMap.has(deadline.triggerFactId) ||
          !sourceMap.has(deadline.ruleSourceDigest) ||
          !review.sourceReferenceDigests.includes(deadline.ruleSourceDigest)) {
        fail('LEGAL_CASE_BRIEF_DEADLINE_EVIDENCE_INVALID');
      }
      deadlines.push({
        status: 'verified',
        dueDate: deadline.dueDate,
        triggerDate: deadline.triggerDate,
        triggerEvent: deadline.triggerEvent,
        triggerFactId: deadline.triggerFactId,
        ruleSourceDigest: deadline.ruleSourceDigest,
        calculationMethod: deadline.calculationMethod,
        verificationNote: deadline.verificationNote
      });
    } else if (deadline) {
      deadlines.push({ status: deadline.status === 'not_stated' ? 'not_stated' : 'unverified' });
    }
  }

  const propositionSummaries = [...propositionMap.values()].map(item => ({
    kind: item.kind,
    proposition: item.proposition,
    status: item.status,
    confidence: item.confidence,
    sourceReferenceDigests: [...item.sourceReferenceDigests],
    supportingFactIds: [...item.supportingFactIds],
    applicabilityConditions: [...item.applicabilityConditions],
    exceptions: [...item.exceptions],
    counterarguments: [...item.counterarguments],
    unknowns: [...item.unknowns]
  }));

  const body = {
    schema: 'nyaninja/legal-case-brief/v1',
    tenantId: assessment.tenantId,
    missionId: assessment.missionId,
    caseId: assessment.caseId,
    asOfDate: assessment.asOfDate,
    title: input.title.trim(),
    caseType: input.caseType.trim(),
    whatHappened: timelineEvents,
    verifiedFacts: [...factMap.values()].filter(item =>
      ['source_fact', 'externally_verified'].includes(item.classification))
      .map(item => ({ factId: item.factId, summary: item.summary, classification: item.classification })),
    interpretationsAndUnknowns: [...factMap.values()].filter(item =>
      ['model_interpretation', 'unknown'].includes(item.classification))
      .map(item => ({ factId: item.factId, summary: item.summary, classification: item.classification })),
    authorityClaims,
    rightsAndDuties: propositionSummaries,
    missingEvidence: input.missingEvidence.map(item => {
      if (!text(item, 1000)) fail('LEGAL_CASE_BRIEF_MISSING_EVIDENCE_INVALID');
      return item.trim();
    }),
    deadlines,
    risksAndCounterarguments: propositionSummaries.flatMap(item =>
      [...item.exceptions, ...item.counterarguments, ...item.unknowns]),
    nextActions: input.nextActions.map(item => {
      if (!text(item, 1000)) fail('LEGAL_CASE_BRIEF_NEXT_ACTION_INVALID');
      return item.trim();
    }),
    sources: [...sourceMap.values()].map(source => ({
      referenceDigest: source.referenceDigest,
      title: source.title,
      sourceType: source.sourceType,
      bindingLevel: source.bindingLevel,
      documentId: source.documentId,
      jurisdiction: source.jurisdiction,
      uri: source.uri,
      locator: source.locator ?? null,
      version: source.version ?? null,
      effectiveFrom: source.effectiveFrom ?? null,
      effectiveTo: source.effectiveTo ?? null
    })),
    assessmentDigest: assessment.assessmentDigest
  };
  return freeze({ ...body, briefDigest: digest(body) });
}
