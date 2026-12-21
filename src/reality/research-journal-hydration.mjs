import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { compileResearchMemory, verifyResearchMemory } from './research-memory.mjs';
import {
  recoverPlanIdentity,
  recoverVerificationReceipt
} from './research-journal-capsule.mjs';

export const RESEARCH_JOURNAL_HYDRATION_SCHEMA = 'nyaninja/research/journal-hydration/v1';
const HASH = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

function cycleIdFor(planSha256, index) {
  return ('cycle-' + planSha256.slice(0, 12) + '-' + String(index + 1).padStart(2, '0')).slice(0, 48);
}

/**
 * Recover independently verified research history from the existing RunJournal.
 * Truncated, unbound or contradictory receipts stay dropped; they are never
 * reconstructed from model prose.
 */
export async function hydrateResearchMemoryFromJournal({
  journal, question, knowledgeGaps = [], candidates = [], budget
} = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) {
    fail('RESEARCH_JOURNAL_HYDRATION_JOURNAL_INVALID');
  }
  if (!await journal.verify()) fail('RESEARCH_JOURNAL_HYDRATION_JOURNAL_INTEGRITY_FAILED');
  if (typeof question !== 'string' || !question.trim() || question.length > 1200) {
    fail('RESEARCH_JOURNAL_HYDRATION_QUESTION_INVALID');
  }

  const dropped = [];
  const plans = new Map();
  const receiptsByPlan = new Map();

  for (const entry of journal.entries) {
    if (!isRecord(entry) || entry.kind !== 'tool' || entry.status !== 'ok') continue;
    if (entry.name === 'mission_autonomous_research_plan' || entry.name === 'mission_research_role_run') {
      const planOutput = entry.name === 'mission_research_role_run' ? entry.output?.plan ?? entry.output : entry.output;
      const identity = recoverPlanIdentity(planOutput);
      if (!identity) {
        dropped.push({ receiptId: entry.id, reason: 'plan_unrecoverable', name: entry.name });
        continue;
      }
      if (identity.truncated) {
        dropped.push({ receiptId: entry.id, reason: 'plan_truncated', name: entry.name, receiptSha256: identity.receiptSha256 });
      }
      plans.set(identity.receiptSha256, identity);
      continue;
    }
    if (entry.name !== 'mission_research_independent_verify') continue;
    const receipt = recoverVerificationReceipt(entry.output);
    if (!receipt) {
      dropped.push({ receiptId: entry.id, reason: 'verification_unrecoverable', name: entry.name });
      continue;
    }
    const list = receiptsByPlan.get(receipt.planSha256) ?? [];
    if (list.some(item => item.experimentId === receipt.experimentId &&
        item.verificationSha256 === receipt.verificationSha256)) continue;
    list.push(receipt);
    receiptsByPlan.set(receipt.planSha256, list);
  }

  const cycles = [];
  for (const [planSha256, receipts] of receiptsByPlan) {
    if (!HASH.test(planSha256) || receipts.length < 1) continue;
    cycles.push({
      cycleId: cycleIdFor(planSha256, cycles.length),
      planSha256,
      verificationReceipts: receipts
    });
  }
  if (cycles.length > 12) fail('RESEARCH_JOURNAL_HYDRATION_CYCLE_LIMIT');

  const memory = compileResearchMemory({
    question, cycles, knowledgeGaps, candidates, budget
  });
  if (!verifyResearchMemory(memory)) fail('RESEARCH_JOURNAL_HYDRATION_MEMORY_INVALID');

  const recoveredVerifiedOutcomes = memory.history.outcomes.length;
  const body = {
    schema: RESEARCH_JOURNAL_HYDRATION_SCHEMA,
    question,
    recoveredPlanCount: plans.size,
    recoveredVerifiedOutcomes,
    truncatedPlanCount: dropped.filter(item => item.reason === 'plan_truncated').length,
    dropped,
    cycles: cycles.map(cycle => ({
      cycleId: cycle.cycleId,
      planSha256: cycle.planSha256,
      verificationSha256s: cycle.verificationReceipts.map(receipt => receipt.verificationSha256)
    })),
    memorySha256: memory.memorySha256,
    outcomeCounts: memory.history.counts,
    unresolvedGapIds: memory.knowledgeGaps.map(gap => gap.id),
    selectedNextExperiments: memory.nextIteration.selected
  };
  return Object.freeze({
    ...body,
    hydrationSha256: digest(body),
    memory
  });
}

export function verifyResearchJournalHydration(hydration) {
  try {
    if (!isRecord(hydration) || hydration.schema !== RESEARCH_JOURNAL_HYDRATION_SCHEMA ||
        !HASH.test(hydration.hydrationSha256 ?? '') || !verifyResearchMemory(hydration.memory) ||
        hydration.memorySha256 !== hydration.memory.memorySha256) return false;
    const { hydrationSha256, memory, ...body } = hydration;
    return digest(body) === hydrationSha256;
  } catch {
    return false;
  }
}
