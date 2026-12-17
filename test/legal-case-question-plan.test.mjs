import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLegalCaseQuestionPlan,
  LEGAL_CASE_QUESTION_PLAN_SCHEMA
} from '../src/core/legal-case-question-plan.mjs';

const SOURCE = 'a'.repeat(64);
const base = () => ({
  schema: LEGAL_CASE_QUESTION_PLAN_SCHEMA,
  tenantId: 'tenant-1',
  missionId: 'mission-1',
  caseId: 'case-1',
  userObjective: 'Understand and respond to an agency decision.',
  asOfDate: '2026-12-17',
  jurisdiction: 'SE',
  knownFactIds: ['decision-received', 'decision-reason'],
  knownSourceReferenceDigests: [SOURCE],
  knownDecisionIds: ['decision-1'],
  workItems: [
    {
      id: 'retrieve-law',
      kind: 'official_source_retrieval',
      question: 'Find the official legal provisions governing the decision procedure.',
      rationale: 'The applicable legal basis has not yet been established.',
      dependsOn: [],
      factIds: ['decision-received'],
      sourceReferenceDigests: [],
      requiresUserInput: false
    },
    {
      id: 'resolve-version',
      kind: 'date_version_resolution',
      question: 'Resolve the exact source version effective on the decision date.',
      rationale: 'Legal applicability is time-dependent.',
      dependsOn: ['retrieve-law'],
      factIds: ['decision-received'],
      sourceReferenceDigests: [SOURCE],
      requiresUserInput: false
    },
    {
      id: 'examine-decision',
      kind: 'decision_examination',
      question: 'Compare the decision reasoning with the established facts and applicable rules.',
      rationale: 'Identify supported, unsupported and unassessed findings.',
      dependsOn: ['resolve-version'],
      factIds: ['decision-reason'],
      sourceReferenceDigests: [SOURCE],
      decisionId: 'decision-1',
      requiresUserInput: false
    }
  ]
});

test('compiles a bounded, read-only and deterministic work plan', () => {
  const input = base();
  const first = createLegalCaseQuestionPlan(input);
  const second = createLegalCaseQuestionPlan(base());
  assert.equal(first.planDigest, second.planDigest);
  assert.deepEqual(first.workItems.map(item => item.id),
    ['retrieve-law', 'resolve-version', 'examine-decision']);
  assert.ok(first.workItems.every(item =>
    item.status === 'proposed' && item.executionMode === 'read_only'));
  assert.equal(first.workItems[2].outputSchema, 'nyaninja/legal-decision-review/v1');
  assert.equal(first.limits.maxWorkItems, 12);
  assert.equal(first.limits.maxParallelism, 3);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.workItems));
  assert.ok(Object.isFrozen(first.workItems[0]));
});

test('does not trust model-proposed tool names, permissions or execution instructions', () => {
  const input = base();
  input.workItems[0].toolName = 'email.send';
  assert.throws(() => createLegalCaseQuestionPlan(input), {
    message: 'LEGAL_CASE_PLAN_WORK_ITEM_FIELD_UNSUPPORTED'
  });
});

test('rejects unknown fact, source and decision references', () => {
  const unknownFact = base();
  unknownFact.workItems[0].factIds = ['not-in-case'];
  assert.throws(() => createLegalCaseQuestionPlan(unknownFact), {
    message: 'LEGAL_CASE_PLAN_UNKNOWN_FACT'
  });

  const unknownSource = base();
  unknownSource.workItems[1].sourceReferenceDigests = ['b'.repeat(64)];
  assert.throws(() => createLegalCaseQuestionPlan(unknownSource), {
    message: 'LEGAL_CASE_PLAN_UNKNOWN_SOURCE'
  });

  const unknownDecision = base();
  unknownDecision.workItems[2].decisionId = 'decision-other';
  assert.throws(() => createLegalCaseQuestionPlan(unknownDecision), {
    message: 'LEGAL_CASE_PLAN_UNKNOWN_DECISION'
  });
});

test('requires a verified evidence path for temporal and decision work', () => {
  const noTemporalSource = base();
  noTemporalSource.workItems[1].sourceReferenceDigests = [];
  assert.throws(() => createLegalCaseQuestionPlan(noTemporalSource), {
    message: 'LEGAL_CASE_PLAN_TEMPORAL_SOURCE_REQUIRED'
  });

  const noDecision = base();
  noDecision.workItems[2].decisionId = null;
  assert.throws(() => createLegalCaseQuestionPlan(noDecision), {
    message: 'LEGAL_CASE_PLAN_DECISION_REQUIRED'
  });
});

test('missing-fact work must explicitly ask the user instead of inventing a value', () => {
  const input = base();
  input.workItems.push({
    id: 'ask-receipt-date',
    kind: 'missing_fact',
    question: 'On what date did you receive the decision?',
    rationale: 'The receipt date is required before a deadline can be verified.',
    dependsOn: [],
    factIds: [],
    sourceReferenceDigests: [],
    requiresUserInput: false
  });
  assert.throws(() => createLegalCaseQuestionPlan(input), {
    message: 'LEGAL_CASE_PLAN_MISSING_FACT_MUST_ASK_USER'
  });
  input.workItems.at(-1).requiresUserInput = true;
  const plan = createLegalCaseQuestionPlan(input);
  assert.equal(plan.workItems.find(item => item.id === 'ask-receipt-date').requiresUserInput, true);
});

test('contradiction review requires at least two known facts', () => {
  const input = base();
  input.workItems.push({
    id: 'compare-dates',
    kind: 'contradiction_review',
    question: 'Check whether the two receipt dates conflict.',
    rationale: 'Conflicting dates may affect the applicable procedure.',
    dependsOn: [],
    factIds: ['decision-received'],
    sourceReferenceDigests: [],
    requiresUserInput: false
  });
  assert.throws(() => createLegalCaseQuestionPlan(input), {
    message: 'LEGAL_CASE_PLAN_CONTRADICTION_FACTS_REQUIRED'
  });
});

test('draft preparation is only a local evidence-bound draft, never an outbound action', () => {
  const input = base();
  input.workItems.push({
    id: 'prepare-draft',
    kind: 'draft_preparation',
    question: 'Prepare a draft request for clarification.',
    rationale: 'A draft may help the owner review possible next steps.',
    dependsOn: ['examine-decision'],
    factIds: ['decision-reason'],
    sourceReferenceDigests: [SOURCE],
    requiresUserInput: false
  });
  const plan = createLegalCaseQuestionPlan(input);
  const draft = plan.workItems.find(item => item.id === 'prepare-draft');
  assert.equal(draft.status, 'proposed');
  assert.equal(draft.executionMode, 'read_only');
  assert.equal(draft.outputSchema, 'nyaninja/case-draft/v1');
  assert.equal(Object.hasOwn(draft, 'dispatch'), false);
  assert.equal(Object.hasOwn(draft, 'permitId'), false);
});

test('rejects dependency cycles and unknown dependencies', () => {
  const cycle = base();
  cycle.workItems[0].dependsOn = ['examine-decision'];
  assert.throws(() => createLegalCaseQuestionPlan(cycle), {
    message: 'LEGAL_CASE_PLAN_CYCLE'
  });

  const unknown = base();
  unknown.workItems[0].dependsOn = ['missing-task'];
  assert.throws(() => createLegalCaseQuestionPlan(unknown), {
    message: 'LEGAL_CASE_PLAN_DEPENDENCY_UNKNOWN'
  });
});

test('rejects excessive work, invalid dates and duplicate identifiers', () => {
  const tooMany = base();
  tooMany.workItems = Array.from({ length: 13 }, (_, index) => ({
    id: 'work-' + index,
    kind: 'official_source_retrieval',
    question: 'Retrieve official source ' + index,
    rationale: 'A bounded synthetic work item.',
    dependsOn: [],
    factIds: [],
    sourceReferenceDigests: [],
    requiresUserInput: false
  }));
  assert.throws(() => createLegalCaseQuestionPlan(tooMany), {
    message: 'LEGAL_CASE_QUESTION_PLAN_INVALID'
  });

  const invalidDate = base();
  invalidDate.asOfDate = '2026-02-30';
  assert.throws(() => createLegalCaseQuestionPlan(invalidDate), {
    message: 'LEGAL_CASE_QUESTION_PLAN_INVALID'
  });

  const duplicate = base();
  duplicate.workItems[1].id = duplicate.workItems[0].id;
  assert.throws(() => createLegalCaseQuestionPlan(duplicate), {
    message: 'LEGAL_CASE_PLAN_WORK_ITEM_ID_INVALID'
  });
});
