import { REPAIR_DIAGNOSTIC_OPERATIONS } from './diagnostic-executor.mjs';

/**
 * Deterministic, fail-closed selection of a diagnostic experiment.
 * Only registered operation IDs can ever reach the trusted executor.
 */
const RISK_ORDER = Object.freeze({ read_only: 0, bounded_execution: 1, controlled_write: 2 });
const cleanText = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function normalizeExperiment(hypothesis) {
  const source = hypothesis?.discriminatingExperiment;
  if (!source || typeof source !== 'object') return null;
  const kind = cleanText(source.kind, 80);
  const action = cleanText(source.action);
  const expectedIfTrue = cleanText(source.expectedIfTrue);
  const expectedIfFalse = cleanText(source.expectedIfFalse);
  const registered = Object.hasOwn(REPAIR_DIAGNOSTIC_OPERATIONS, kind) ? REPAIR_DIAGNOSTIC_OPERATIONS[kind] : null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(kind) || !action || !registered) return null;
  const risk = registered.risk;
  return {
    hypothesisId: cleanText(hypothesis.id, 100) || 'unknown_hypothesis',
    kind, action, expectedIfTrue, expectedIfFalse, risk,
    falsifiable: Boolean(expectedIfTrue && expectedIfFalse && expectedIfTrue !== expectedIfFalse),
    supportingSignalCount: Array.isArray(hypothesis.supportingSignals)
      ? new Set(hypothesis.supportingSignals.filter(value => typeof value === 'string')).size : 0,
    contradictorySignalCount: Array.isArray(hypothesis.contradictorySignals)
      ? new Set(hypothesis.contradictorySignals.filter(value => typeof value === 'string')).size : 0
  };
}

/** Select at most one plan with stable tie-breaking and explicit execution status. */
export function selectRepairExperiment({ hypotheses = [], attemptedKinds = [], attemptedExperiments = [], diagnosticResults = [] } = {}) {
  if (!Array.isArray(hypotheses) || hypotheses.length > 12) throw new Error('REPAIR_EXPERIMENT_HYPOTHESES_INVALID');
  if (!Array.isArray(attemptedKinds) || attemptedKinds.length > 24 ||
      attemptedKinds.some(value => typeof value !== 'string')) throw new Error('REPAIR_EXPERIMENT_HISTORY_INVALID');

  if (!Array.isArray(attemptedExperiments) || attemptedExperiments.length > 24 ||
      attemptedExperiments.some(item => !item || typeof item !== 'object' ||
        typeof item.kind !== 'string' || typeof item.hypothesisId !== 'string')) {
    throw new Error('REPAIR_EXPERIMENT_HISTORY_INVALID');
  }
  if (!Array.isArray(diagnosticResults) || diagnosticResults.length > 8) {
    throw new Error('REPAIR_EXPERIMENT_HISTORY_INVALID');
  }

  const attempted = [...new Set(attemptedKinds)].sort();
  const attemptedPairs = new Set([
    ...attemptedExperiments.map(item => item.hypothesisId + ':' + item.kind),
    ...diagnosticResults
      .filter(item => item && typeof item.kind === 'string' && typeof item.hypothesisId === 'string' && item.status !== 'not_run')
      .map(item => item.hypothesisId + ':' + item.kind)
  ]);
  const normalized = hypotheses.map(normalizeExperiment).filter(Boolean);
  const unresolved = normalized.filter(item => {
    const hypothesis = hypotheses.find(candidate => candidate?.id === item.hypothesisId);
    return !['supported_by_trusted_diagnostic', 'refuted_by_trusted_diagnostic'].includes(hypothesis?.status);
  });
  const remaining = unresolved.filter(item =>
    !attempted.includes(item.kind) && !attemptedPairs.has(item.hypothesisId + ':' + item.kind)
  );
  // An experiment without two distinct predicted outcomes cannot discriminate
  // between hypotheses. Keep it visible as a rejected plan, never selectable.
  const ranking = remaining.filter(item => item.falsifiable).map(item => ({
    ...item,
    score: (item.falsifiable ? 100 : 0) +
      Math.min(item.supportingSignalCount, 5) * 5 -
      Math.min(item.contradictorySignalCount, 5) * 10,
    riskRank: RISK_ORDER[item.risk]
  })).sort((a, b) =>
    Number(b.falsifiable) - Number(a.falsifiable) || a.riskRank - b.riskRank ||
    b.score - a.score || a.kind.localeCompare(b.kind) || a.hypothesisId.localeCompare(b.hypothesisId)
  );

  if (!ranking.length) return Object.freeze({
    schema: 'nyaninja/repair-experiment-plan/v1',
    status: 'inconclusive',
    reason: unresolved.length === 0 && normalized.length > 0
      ? 'ALL_HYPOTHESES_RESOLVED_BY_TRUSTED_DIAGNOSTICS'
      : remaining.length === 0 && normalized.length > 0
        ? 'ALL_DIAGNOSTIC_EXPERIMENTS_ALREADY_ATTEMPTED'
        : 'NO_VALID_FALSIFIABLE_EXPERIMENT',
    selected: null, ranking: [], attemptedKinds: attempted
  });

  const [winner, ...rest] = ranking;
  return Object.freeze({
    schema: 'nyaninja/repair-experiment-plan/v1',
    status: 'selected',
    reason: 'BEST_REMAINING_DIAGNOSTIC',
    selected: {
      hypothesisId: winner.hypothesisId,
      kind: winner.kind,
      action: winner.action,
      expectedIfTrue: winner.expectedIfTrue,
      expectedIfFalse: winner.expectedIfFalse,
      risk: winner.risk,
      falsifiable: winner.falsifiable,
      executionStatus: 'planned_not_run',
      executionReason: 'AWAITING_TRUSTED_EXECUTOR_DISPATCH',
      rationale: winner.falsifiable
        ? 'Selected by deterministic falsifiability, evidence support, and risk ordering.'
        : 'Selected as the least-risk available diagnostic, but its predictions are not fully discriminating.'
    },
    ranking: [winner, ...rest].map(({ hypothesisId, kind, score, risk, falsifiable }) =>
      ({ hypothesisId, kind, score, risk, falsifiable })),
    attemptedKinds: attempted
  });
}
