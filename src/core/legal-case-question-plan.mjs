import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const LEGAL_CASE_QUESTION_PLAN_SCHEMA = 'nyaninja/legal-case-question-plan/v1';
const MAX_WORK_ITEMS = 12;
const MAX_PARALLELISM = 3;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const KINDS = new Set([
  'missing_fact',
  'official_source_retrieval',
  'date_version_resolution',
  'decision_examination',
  'contradiction_review',
  'next_step_options',
  'draft_preparation'
]);
const OUTPUTS = Object.freeze({
  missing_fact: 'nyaninja/case-missing-fact/v1',
  official_source_retrieval: 'nyaninja/official-source-candidates/v1',
  date_version_resolution: 'nyaninja/legal-temporal-resolution/v1',
  decision_examination: 'nyaninja/legal-decision-review/v1',
  contradiction_review: 'nyaninja/case-contradictions/v1',
  next_step_options: 'nyaninja/case-next-step-options/v1',
  draft_preparation: 'nyaninja/case-draft/v1'
});
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 1000) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const unique = values => new Set(values).size === values.length;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

function stringList(value, code, maxItems = 24, maxLength = 200) {
  if (!Array.isArray(value) || value.length > maxItems ||
      !value.every(item => text(item, maxLength)) || !unique(value)) fail(code);
  return [...value].map(item => item.trim()).sort();
}

function assertOnlyKeys(value, allowed, code) {
  if (Object.keys(value).some(key => !allowed.has(key))) fail(code);
}

/**
 * Compile untrusted model-proposed case questions into a bounded, read-only work plan.
 * This contract proposes typed work only: it never selects or invokes tools, grants
 * permissions, creates permits, sends messages, files documents or mutates a case.
 */
export function createLegalCaseQuestionPlan(input) {
  if (!isRecord(input) || input.schema !== LEGAL_CASE_QUESTION_PLAN_SCHEMA ||
      !text(input.tenantId, 160) || !text(input.missionId, 160) ||
      !text(input.caseId, 200) || !text(input.userObjective, 2000) ||
      !isoDate(input.asOfDate) || !text(input.jurisdiction, 40) ||
      !Array.isArray(input.knownFactIds) || !Array.isArray(input.knownSourceReferenceDigests) ||
      !Array.isArray(input.knownDecisionIds) || !Array.isArray(input.workItems) ||
      input.knownFactIds.length > 500 || input.knownSourceReferenceDigests.length > 200 ||
      input.knownDecisionIds.length > 100 || input.workItems.length < 1 ||
      input.workItems.length > MAX_WORK_ITEMS) {
    fail('LEGAL_CASE_QUESTION_PLAN_INVALID');
  }

  const knownFactIds = stringList(input.knownFactIds, 'LEGAL_CASE_PLAN_FACT_IDS_INVALID', 500);
  const knownSourceReferenceDigests = stringList(input.knownSourceReferenceDigests,
    'LEGAL_CASE_PLAN_SOURCE_DIGESTS_INVALID', 200, 64);
  const knownDecisionIds = stringList(input.knownDecisionIds, 'LEGAL_CASE_PLAN_DECISION_IDS_INVALID', 100);
  if (!knownSourceReferenceDigests.every(value => DIGEST.test(value))) {
    fail('LEGAL_CASE_PLAN_SOURCE_DIGESTS_INVALID');
  }
  const factSet = new Set(knownFactIds);
  const sourceSet = new Set(knownSourceReferenceDigests);
  const decisionSet = new Set(knownDecisionIds);
  const ids = new Set();

  const normalized = input.workItems.map(item => {
    if (!isRecord(item)) fail('LEGAL_CASE_PLAN_WORK_ITEM_INVALID');
    assertOnlyKeys(item, new Set([
      'id', 'kind', 'question', 'rationale', 'dependsOn', 'factIds',
      'sourceReferenceDigests', 'decisionId', 'jurisdiction', 'asOfDate',
      'requiresUserInput'
    ]), 'LEGAL_CASE_PLAN_WORK_ITEM_FIELD_UNSUPPORTED');
    if (!ID.test(item.id || '') || ids.has(item.id)) fail('LEGAL_CASE_PLAN_WORK_ITEM_ID_INVALID');
    ids.add(item.id);
    if (!KINDS.has(item.kind) || !text(item.question, 1200) || !text(item.rationale, 800) ||\n        (item.requiresUserInput !== undefined && typeof item.requiresUserInput !== 'boolean')) {
      fail('LEGAL_CASE_PLAN_WORK_ITEM_INVALID');
    }
    const dependsOn = stringList(item.dependsOn ?? [], 'LEGAL_CASE_PLAN_DEPENDENCIES_INVALID', 8, 64);
    if (dependsOn.includes(item.id)) fail('LEGAL_CASE_PLAN_SELF_DEPENDENCY');
    const factIds = stringList(item.factIds ?? [], 'LEGAL_CASE_PLAN_FACT_REFERENCES_INVALID', 24);
    const sourceReferenceDigests = stringList(item.sourceReferenceDigests ?? [],
      'LEGAL_CASE_PLAN_SOURCE_REFERENCES_INVALID', 24, 64);
    if (!factIds.every(id => factSet.has(id))) fail('LEGAL_CASE_PLAN_UNKNOWN_FACT');
    if (!sourceReferenceDigests.every(value => DIGEST.test(value) && sourceSet.has(value))) {
      fail('LEGAL_CASE_PLAN_UNKNOWN_SOURCE');
    }

    const decisionId = item.decisionId ?? null;
    if (decisionId !== null && (!text(decisionId, 200) || !decisionSet.has(decisionId))) {
      fail('LEGAL_CASE_PLAN_UNKNOWN_DECISION');
    }
    const jurisdiction = item.jurisdiction == null ? input.jurisdiction.trim().toUpperCase() :
      (text(item.jurisdiction, 40) ? item.jurisdiction.trim().toUpperCase() : null);
    if (!jurisdiction) fail('LEGAL_CASE_PLAN_JURISDICTION_INVALID');
    const asOfDate = item.asOfDate ?? input.asOfDate;
    if (!isoDate(asOfDate)) fail('LEGAL_CASE_PLAN_DATE_INVALID');

    if (item.kind === 'missing_fact' && item.requiresUserInput !== true) {
      fail('LEGAL_CASE_PLAN_MISSING_FACT_MUST_ASK_USER');
    }
    if (item.kind === 'official_source_retrieval' && !text(item.question, 1200)) {
      fail('LEGAL_CASE_PLAN_SOURCE_QUERY_REQUIRED');
    }
    if (item.kind === 'date_version_resolution' && sourceReferenceDigests.length === 0) {
      fail('LEGAL_CASE_PLAN_TEMPORAL_SOURCE_REQUIRED');
    }
    if (item.kind === 'decision_examination' && !decisionId) {
      fail('LEGAL_CASE_PLAN_DECISION_REQUIRED');
    }
    if (item.kind === 'contradiction_review' && factIds.length < 2) {
      fail('LEGAL_CASE_PLAN_CONTRADICTION_FACTS_REQUIRED');
    }
    if (item.kind === 'draft_preparation' && (factIds.length === 0 || sourceReferenceDigests.length === 0)) {
      fail('LEGAL_CASE_PLAN_DRAFT_EVIDENCE_REQUIRED');
    }
    if (item.kind === 'next_step_options' && factIds.length + sourceReferenceDigests.length === 0) {
      fail('LEGAL_CASE_PLAN_STRATEGY_EVIDENCE_REQUIRED');
    }

    return {
      id: item.id,
      kind: item.kind,
      question: item.question.trim(),
      rationale: item.rationale.trim(),
      dependsOn,
      factIds,
      sourceReferenceDigests,
      decisionId,
      jurisdiction,
      asOfDate,
      requiresUserInput: item.kind === 'missing_fact' || item.requiresUserInput === true,
      outputSchema: OUTPUTS[item.kind],
      status: 'proposed',
      executionMode: 'read_only'
    };
  });

  for (const item of normalized) {
    if (!item.dependsOn.every(id => ids.has(id))) fail('LEGAL_CASE_PLAN_DEPENDENCY_UNKNOWN');
  }

  const byId = new Map(normalized.map(item => [item.id, item]));
  const indegree = new Map(normalized.map(item => [item.id, item.dependsOn.length]));
  const dependents = new Map(normalized.map(item => [item.id, []]));
  for (const item of normalized) {
    for (const dependency of item.dependsOn) dependents.get(dependency).push(item.id);
  }
  const ready = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id).sort();
  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const child of dependents.get(id).sort()) {
      const next = indegree.get(child) - 1;
      indegree.set(child, next);
      if (next === 0) {
        ready.push(child);
        ready.sort();
      }
    }
  }
  if (order.length !== normalized.length) fail('LEGAL_CASE_PLAN_CYCLE');

  const body = {
    schema: LEGAL_CASE_QUESTION_PLAN_SCHEMA,
    tenantId: input.tenantId.trim(),
    missionId: input.missionId.trim(),
    caseId: input.caseId.trim(),
    userObjective: input.userObjective.trim(),
    asOfDate: input.asOfDate,
    jurisdiction: input.jurisdiction.trim().toUpperCase(),
    limits: Object.freeze({ maxWorkItems: MAX_WORK_ITEMS, maxParallelism: MAX_PARALLELISM }),
    workItems: order.map(id => byId.get(id))
  };
  return deepFreeze({ ...body, planDigest: digest(body) });
}
