import { createHash } from 'node:crypto';
import { boundedPayload, canonicalJson } from '../core/journal.mjs';
import { verifyAutonomousResearchPlan } from './autonomous-research-loop.mjs';
import { verifyResearchVerificationReceipt } from './research-result-verifier.mjs';
import { verifyResearchMemory } from './research-memory.mjs';

export const RESEARCH_PLAN_CAPSULE_SCHEMA = 'nyaninja/research/plan-capsule/v1';
export const RESEARCH_VERIFICATION_CAPSULE_SCHEMA = 'nyaninja/research/verification-capsule/v1';
export const RESEARCH_MEMORY_CAPSULE_SCHEMA = 'nyaninja/research/memory-capsule/v1';

const HASH = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export function survivesJournalBounds(value) {
  try {
    return canonicalJson(boundedPayload(value)) === canonicalJson(value);
  } catch {
    return false;
  }
}

function freeze(value) {
  return Object.freeze(value);
}

/** Compact, digest-bound plan identity that survives RunJournal boundedPayload. */
export function compactResearchPlanReceipt(plan) {
  if (!verifyAutonomousResearchPlan(plan)) throw new Error('RESEARCH_PLAN_CAPSULE_PLAN_INVALID');
  const body = {
    schema: RESEARCH_PLAN_CAPSULE_SCHEMA,
    receiptSha256: plan.receiptSha256,
    question: plan.question,
    hypothesisIds: plan.hypotheses.map(item => item.id),
    selectedExperimentIds: [...plan.experimentPlan.selected],
    evidence: plan.knowledgeState.evidence.map(item => ({
      id: item.id, kind: item.kind, status: item.status, sourceRef: item.sourceRef ?? null
    })),
    experiments: plan.experimentPlan.ranked.map(item => ({
      id: item.id,
      costUnits: item.costUnits,
      executionClass: item.executionClass,
      discriminates: [...item.discriminates],
      acceptanceCriteria: item.acceptanceCriteria.map(criteria => ({
        metric: criteria.metric, operator: criteria.operator,
        threshold: criteria.threshold, unit: criteria.unit
      }))
    })),
    budget: {
      maxExperiments: plan.experimentPlan.budget.maxExperiments,
      maxCostUnits: plan.experimentPlan.budget.maxCostUnits
    }
  };
  const capsule = freeze({ ...body, capsuleSha256: digest(body) });
  if (!survivesJournalBounds(capsule)) throw new Error('RESEARCH_PLAN_CAPSULE_EXCEEDS_JOURNAL_BOUNDS');
  return capsule;
}

export function verifyResearchPlanCapsule(capsule) {
  try {
    if (!isRecord(capsule) || capsule.schema !== RESEARCH_PLAN_CAPSULE_SCHEMA ||
        !HASH.test(capsule.receiptSha256 ?? '') || !HASH.test(capsule.capsuleSha256 ?? '') ||
        typeof capsule.question !== 'string' || !capsule.question.trim() ||
        !Array.isArray(capsule.hypothesisIds) || capsule.hypothesisIds.length < 2 ||
        !Array.isArray(capsule.selectedExperimentIds) || !Array.isArray(capsule.evidence) ||
        !Array.isArray(capsule.experiments) || !isRecord(capsule.budget)) return false;
    const { capsuleSha256, ...body } = capsule;
    return digest(body) === capsuleSha256 && survivesJournalBounds(capsule);
  } catch {
    return false;
  }
}

export function compactResearchVerificationReceipt(receipt) {
  if (!verifyResearchVerificationReceipt(receipt)) throw new Error('RESEARCH_VERIFICATION_CAPSULE_RECEIPT_INVALID');
  const body = {
    schema: RESEARCH_VERIFICATION_CAPSULE_SCHEMA,
    planSha256: receipt.planSha256,
    experimentId: receipt.experimentId,
    evaluatorId: receipt.evaluatorId,
    verdict: receipt.verdict,
    verificationSha256: receipt.verificationSha256,
    checks: receipt.checks.map(check => ({
      metric: check.metric, status: check.status,
      ...(check.status === 'unknown' ? { reason: check.reason } : {
        operator: check.operator, threshold: check.threshold,
        observed: check.observed, unit: check.unit, evidenceRef: check.evidenceRef
      })
    })),
    receipt
  };
  const capsule = freeze({ ...body, capsuleSha256: digest({ ...body, receipt: receipt.verificationSha256 }) });
  if (!survivesJournalBounds(capsule) || !survivesJournalBounds(receipt)) {
    throw new Error('RESEARCH_VERIFICATION_CAPSULE_EXCEEDS_JOURNAL_BOUNDS');
  }
  return capsule;
}

export function verifyResearchVerificationCapsule(capsule) {
  try {
    if (!isRecord(capsule) || capsule.schema !== RESEARCH_VERIFICATION_CAPSULE_SCHEMA ||
        !verifyResearchVerificationReceipt(capsule.receipt) ||
        capsule.verificationSha256 !== capsule.receipt.verificationSha256 ||
        capsule.planSha256 !== capsule.receipt.planSha256 ||
        capsule.experimentId !== capsule.receipt.experimentId ||
        capsule.verdict !== capsule.receipt.verdict) return false;
    const { capsuleSha256, ...body } = capsule;
    return digest({ ...body, receipt: capsule.receipt.verificationSha256 }) === capsuleSha256 &&
      survivesJournalBounds(capsule);
  } catch {
    return false;
  }
}

export function compactResearchMemoryReceipt(memory) {
  if (!verifyResearchMemory(memory)) throw new Error('RESEARCH_MEMORY_CAPSULE_INVALID');
  const body = {
    schema: RESEARCH_MEMORY_CAPSULE_SCHEMA,
    memorySha256: memory.memorySha256,
    question: memory.question,
    cycleIds: [...memory.history.cycles],
    outcomeCounts: { ...memory.history.counts },
    unresolvedGapIds: memory.knowledgeGaps.map(gap => gap.id),
    selectedNextExperiments: [...memory.nextIteration.selected]
  };
  const capsule = freeze({ ...body, capsuleSha256: digest(body) });
  if (!survivesJournalBounds(capsule)) throw new Error('RESEARCH_MEMORY_CAPSULE_EXCEEDS_JOURNAL_BOUNDS');
  return capsule;
}

export function recoverVerificationReceipt(output) {
  if (verifyResearchVerificationReceipt(output)) return output;
  if (verifyResearchVerificationCapsule(output)) return output.receipt;
  return null;
}

export function recoverPlanIdentity(output) {
  if (verifyAutonomousResearchPlan(output)) {
    return { receiptSha256: output.receiptSha256, question: output.question, recoverable: true, truncated: false };
  }
  if (verifyResearchPlanCapsule(output)) {
    return { receiptSha256: output.receiptSha256, question: output.question, recoverable: true, truncated: false };
  }
  if (isRecord(output) && HASH.test(output.receiptSha256 ?? '') && typeof output.question === 'string') {
    return { receiptSha256: output.receiptSha256, question: output.question, recoverable: false, truncated: true };
  }
  return null;
}
