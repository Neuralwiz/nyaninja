const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const fail = () => { throw new Error('LEGAL_DECISION_REVIEW_INVALID'); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validDate = value => typeof value === 'string' && DATE.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const text = (value, max = 2000) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const strings = value => Array.isArray(value) && value.length <= 50 &&
  value.every(item => text(item, 500)) && new Set(value).size === value.length;
const digests = value => Array.isArray(value) && value.length <= 30 &&
  value.every(item => typeof item === 'string' && DIGEST.test(item)) && new Set(value).size === value.length;
const STATUSES = new Set(['supported', 'partly_supported', 'unsupported', 'unassessed', 'not_applicable']);
const CATEGORIES = new Set([
  'facts', 'legal_basis', 'reasoning', 'investigation', 'communication',
  'party_access', 'procedure', 'appeal_information', 'other'
]);

/**
 * Structured review record. It records traceable issues and missing material;
 * it does not determine legal validity or calculate appeal deadlines.
 */
export function createLegalDecisionReview(input) {
  if (!isRecord(input) || input.schema !== 'nyaninja/legal-decision-review/v1' ||
      !text(input.caseId, 200) || !text(input.decisionId, 200) ||
      !text(input.decisionMaker, 300) || !text(input.decisionTitle, 500) ||
      !validDate(input.decisionDate) ||
      (input.receivedDate != null && !validDate(input.receivedDate)) ||
      !strings(input.decisionGrounds) || !digests(input.sourceReferenceDigests) ||
      !Array.isArray(input.findings) || input.findings.length > 100 ||
      !isRecord(input.appealDeadline) ||
      !['verified', 'unverified', 'not_stated', 'not_applicable'].includes(input.appealDeadline.status)) fail();

  const deadline = input.appealDeadline;
  if (deadline.status === 'verified') {
    if (!validDate(deadline.dueDate) || !validDate(deadline.triggerDate) ||
        deadline.dueDate < deadline.triggerDate ||
        !text(deadline.triggerEvent, 300) || !text(deadline.triggerFactId, 200) ||
        !DIGEST.test(deadline.ruleSourceDigest || '') ||
        !input.sourceReferenceDigests.includes(deadline.ruleSourceDigest) ||
        !text(deadline.calculationMethod, 500) || !text(deadline.verificationNote, 1000)) fail();
  } else if (deadline.dueDate != null || deadline.ruleSourceDigest != null) {
    fail();
  }

  const findings = input.findings.map(item => {
    if (!isRecord(item) || !CATEGORIES.has(item.category) ||
        !STATUSES.has(item.status) || !text(item.issue, 1000) ||
        !strings(item.supportingFactIds) || !digests(item.sourceReferenceDigests) ||
        !text(item.analysis, 2000) || !strings(item.openQuestions) ||
        !strings(item.proposedNextSteps)) fail();
    if (item.status !== 'unassessed' &&
        (item.supportingFactIds.length === 0 || item.sourceReferenceDigests.length === 0)) fail();
    return Object.freeze({
      category: item.category,
      status: item.status,
      issue: item.issue.trim(),
      supportingFactIds: [...item.supportingFactIds].sort(),
      sourceReferenceDigests: [...item.sourceReferenceDigests].sort(),
      analysis: item.analysis.trim(),
      openQuestions: item.openQuestions.map(value => value.trim()),
      proposedNextSteps: item.proposedNextSteps.map(value => value.trim())
    });
  });

  return Object.freeze({
    schema: input.schema,
    caseId: input.caseId.trim(),
    decisionId: input.decisionId.trim(),
    decisionMaker: input.decisionMaker.trim(),
    decisionTitle: input.decisionTitle.trim(),
    decisionDate: input.decisionDate,
    receivedDate: input.receivedDate || null,
    decisionGrounds: input.decisionGrounds.map(value => value.trim()),
    sourceReferenceDigests: [...input.sourceReferenceDigests].sort(),
    findings: Object.freeze(findings),
    appealDeadline: Object.freeze({ ...deadline }),
    overallAssessment: ['unassessed', 'concerns_identified', 'no_issue_identified', 'requires_human_review'].includes(input.overallAssessment)
      ? input.overallAssessment : fail()
  });
}
