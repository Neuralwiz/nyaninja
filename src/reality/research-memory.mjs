import { createHash } from 'node:crypto';
import { verifyResearchVerificationReceipt } from './research-result-verifier.mjs';

export const RESEARCH_MEMORY_SCHEMA = 'nyaninja/research/memory/v1';
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const sha256 = value => createHash('sha256').update(canonical(value)).digest('hex');
const fail = code => { throw new Error(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{1,47}$/.test(value);
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonempty = (value, max = 800) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/**
 * Builds a replayable research-memory snapshot from independently verified results.
 * Memory records are bounded and evidence-scoped; it does not learn hidden facts.
 */
export function compileResearchMemory({ question, cycles, knowledgeGaps = [], candidates = [], budget } = {}) {
  if (!nonempty(question, 1200) || !Array.isArray(cycles) || cycles.length > 12 ||
      !Array.isArray(knowledgeGaps) || knowledgeGaps.length > 32 || !Array.isArray(candidates) ||
      candidates.length > 12 || !object(budget) || !Number.isSafeInteger(budget.maxCostUnits) ||
      budget.maxCostUnits < 0 || budget.maxCostUnits > 100000 || !Number.isSafeInteger(budget.maxExperiments) ||
      budget.maxExperiments < 0 || budget.maxExperiments > 12) fail('RESEARCH_MEMORY_INPUT_INVALID');

  const cycleIds = new Set();
  const outcomes = [];
  const verificationIds = new Set();
  for (const cycle of cycles) {
    if (!object(cycle) || !validId(cycle.cycleId) || !validDigest(cycle.planSha256) ||
        !Array.isArray(cycle.verificationReceipts) || cycle.verificationReceipts.length > 12) fail('RESEARCH_MEMORY_CYCLE_INVALID');
    if (cycleIds.has(cycle.cycleId)) fail('RESEARCH_MEMORY_CYCLE_DUPLICATE');
    cycleIds.add(cycle.cycleId);
    for (const receipt of cycle.verificationReceipts) {
      if (!verifyResearchVerificationReceipt(receipt) || receipt.planSha256 !== cycle.planSha256) fail('RESEARCH_MEMORY_RECEIPT_INVALID');
      if (verificationIds.has(receipt.verificationSha256)) fail('RESEARCH_MEMORY_RECEIPT_DUPLICATE');
      verificationIds.add(receipt.verificationSha256);
      outcomes.push({ cycleId: cycle.cycleId, planSha256: cycle.planSha256, experimentId: receipt.experimentId,
        verdict: receipt.verdict, checks: receipt.checks, verificationSha256: receipt.verificationSha256 });
    }
  }
  if (new Set(outcomes.map(v => v.cycleId + ':' + v.experimentId)).size !== outcomes.length) fail('RESEARCH_MEMORY_OUTCOME_DUPLICATE');

  const gaps = knowledgeGaps.map(gap => {
    if (!object(gap) || !validId(gap.id) || !nonempty(gap.question) || !nonempty(gap.reason) ||
        !Array.isArray(gap.requiredEvidence) || gap.requiredEvidence.length > 8 ||
        gap.requiredEvidence.some(v => !nonempty(v, 200)) || !Number.isInteger(gap.priority) ||
        gap.priority < 1 || gap.priority > 5 ||
        (gap.resolvesOnMetrics !== undefined && !Array.isArray(gap.resolvesOnMetrics))) fail('RESEARCH_MEMORY_GAP_INVALID');
    return { id: gap.id, question: gap.question, reason: gap.reason,
      requiredEvidence: [...new Set(gap.requiredEvidence)],
      resolvesOnMetrics: Array.isArray(gap.resolvesOnMetrics) ? [...new Set(gap.resolvesOnMetrics)] : [], priority: gap.priority };
  }).map(gap => {
    if (gap.resolvesOnMetrics.some(metric => !validId(metric)) || gap.resolvesOnMetrics.length > 12) fail('RESEARCH_MEMORY_GAP_INVALID');
    return gap;
  });
  if (new Set(gaps.map(gap => gap.id)).size !== gaps.length) fail('RESEARCH_MEMORY_GAP_DUPLICATE');
  for (const outcome of outcomes) {
    for (const check of outcome.checks) {
      if (check.status === 'unknown') {
        const id = 'gap_' + outcome.experimentId + '_' + check.metric;
        if (!gaps.some(gap => gap.id === id)) gaps.push({ id, question: 'What observation is needed to evaluate ' + check.metric + '?',
          reason: check.reason === 'unit_mismatch' ? 'The observed unit did not match the predeclared criterion unit.'
            : 'The required metric observation was absent from the verification packet.',
          requiredEvidence: ['independent observation for ' + check.metric + ' with declared unit'], resolvesOnMetrics: [check.metric], priority: 5 });
      } else if (check.status === 'fail') {
        const id = 'gap_' + outcome.experimentId + '_' + check.metric + '_counterexample';
        if (!gaps.some(gap => gap.id === id)) gaps.push({ id, question: 'Which mechanism explains the failed ' + check.metric + ' criterion?',
          reason: 'A source-linked observation contradicted the predeclared acceptance criterion; mechanism remains unresolved.',
          requiredEvidence: ['replicated measurement', 'mechanism-discriminating observation'], resolvesOnMetrics: [], priority: 4 });
      }
    }
  }

  const resolvedGaps = [];
  const unresolvedGaps = gaps.filter(gap => {
    const resolution = outcomes.find(outcome => outcome.verdict === 'criteria_satisfied' &&
      gap.resolvesOnMetrics.length > 0 && gap.resolvesOnMetrics.every(metric =>
        outcome.checks.some(check => check.metric === metric && check.status === 'pass')));
    if (!resolution) return true;
    resolvedGaps.push({ id: gap.id, verificationSha256: resolution.verificationSha256,
      cycleId: resolution.cycleId, resolvedMetrics: gap.resolvesOnMetrics });
    return false;
  });

  const normalizedCandidates = candidates.map(candidate => {
    if (!object(candidate) || !validId(candidate.id) || !nonempty(candidate.question) || !nonempty(candidate.method, 1200) ||
        !Array.isArray(candidate.targetsGapIds) || candidate.targetsGapIds.length < 1 ||
        candidate.targetsGapIds.some(id => !gaps.some(gap => gap.id === id)) ||
        !Array.isArray(candidate.discriminates) || candidate.discriminates.length > 6 ||
        !Number.isSafeInteger(candidate.costUnits) || candidate.costUnits < 0 || candidate.costUnits > 100000 ||
        !['offline','external_data','physical'].includes(candidate.executionClass) ||
        (candidate.replicationRationale !== undefined && !nonempty(candidate.replicationRationale, 500))) fail('RESEARCH_MEMORY_CANDIDATE_INVALID');
    const previouslyExecuted = outcomes.some(outcome => outcome.experimentId === candidate.id) &&
      !nonempty(candidate.replicationRationale, 500);
    return { id: candidate.id, question: candidate.question, method: candidate.method,
      targetsGapIds: [...new Set(candidate.targetsGapIds)], discriminates: [...new Set(candidate.discriminates)],
      costUnits: candidate.costUnits, executionClass: candidate.executionClass,
      replicationRationale: candidate.replicationRationale ?? null, previouslyExecuted };
  });
  if (new Set(normalizedCandidates.map(v => v.id)).size !== normalizedCandidates.length) fail('RESEARCH_MEMORY_CANDIDATE_DUPLICATE');

  const ranked = normalizedCandidates.map(candidate => {
    const covered = unresolvedGaps.filter(gap => candidate.targetsGapIds.includes(gap.id));
    const gapPriority = covered.reduce((sum, gap) => sum + gap.priority, 0);
    const withinBudget = candidate.costUnits <= budget.maxCostUnits;
    return { ...candidate, gapCoverage: covered.length, gapPriority, withinBudget,
      admission: !withinBudget ? 'blocked_budget' : candidate.previouslyExecuted ? 'blocked_repeat'
        : candidate.executionClass === 'offline' ? 'proposed' : 'approval_required',
      selectionReason: candidate.previouslyExecuted ? 'already_executed_in_prior_cycles'
        : covered.length ? 'targets_explicit_unresolved_knowledge_gaps' : 'no_gap_coverage' };
  }).sort((a,b) => Number(b.withinBudget)-Number(a.withinBudget) || b.gapPriority-a.gapPriority ||
    b.gapCoverage-a.gapCoverage || a.costUnits-b.costUnits || a.id.localeCompare(b.id));
  const selected = [];
  let remainingCostUnits = budget.maxCostUnits;
  for (const item of ranked) {
    if (selected.length >= budget.maxExperiments) break;
    if (!item.withinBudget || item.previouslyExecuted || item.gapCoverage === 0 ||
        item.costUnits > remainingCostUnits) continue;
    selected.push(item);
    remainingCostUnits -= item.costUnits;
  }
  const successful = outcomes.filter(item => item.verdict === 'criteria_satisfied').length;
  const falsified = outcomes.filter(item => item.verdict === 'falsified').length;
  const inconclusive = outcomes.filter(item => item.verdict === 'inconclusive').length;
  const body = { schema: RESEARCH_MEMORY_SCHEMA, question,
    history: { cycles: [...cycleIds], outcomes, counts: { criteriaSatisfied: successful, falsified, inconclusive } },
    knowledgeGaps: unresolvedGaps.sort((a,b) => b.priority-a.priority || a.id.localeCompare(b.id)),
    resolvedKnowledgeGaps: resolvedGaps,
    nextIteration: { ranked, selected: selected.map(item => item.id),
      designBrief: selected.length ? null : { reason: unresolvedGaps.length ? 'No affordable, non-repeated candidate currently covers an unresolved gap.'
        : 'No unresolved knowledge gaps remain after the verified outcomes; no further experiment is selected.',
        requiredDesignFeatures: unresolvedGaps.flatMap(gap => gap.requiredEvidence).slice(0, 16),
        unresolvedGapIds: unresolvedGaps.map(gap => gap.id) } },
    interpretation: { successMeans: 'Only the declared numeric criteria were satisfied for the supplied source-linked observations.',
      falsificationMeans: 'At least one declared criterion was contradicted; this is useful evidence, not a failed research process.',
      inconclusiveMeans: 'The available observations could not evaluate all declared criteria; missing or incompatible measurements become explicit gaps.',
      rankingMeans: 'Deterministic gap-coverage prioritization, not a statistical information-gain estimate.' },
    budget: { ...budget } };
  return { ...body, memorySha256: sha256(body) };
}

export function verifyResearchMemory(memory) {
  try {
    if (!object(memory) || memory.schema !== RESEARCH_MEMORY_SCHEMA || !validDigest(memory.memorySha256)) return false;
    const { memorySha256, ...body } = memory;
    return sha256(body) === memorySha256;
  } catch { return false; }
}
