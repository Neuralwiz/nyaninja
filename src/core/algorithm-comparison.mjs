/**
 * Context-dependent algorithm comparison.
 * There is no single universal fitness score. Non-dominated candidates stay available.
 */
import { digestValue, fail, isRecord } from './capability-identity.mjs';
import { compareCapabilityVersions } from './capability-evolution.mjs';

export const ALGORITHM_COMPARISON_SCHEMA = 'nyaninja/algorithm-comparison/v1';

export const ALGORITHM_METRICS = Object.freeze([
  { id: 'correctness', direction: 'maximize' },
  { id: 'precision', direction: 'maximize' },
  { id: 'runtimeMs', direction: 'minimize' },
  { id: 'memoryBytes', direction: 'minimize' },
  { id: 'robustness', direction: 'maximize' },
  { id: 'generalization', direction: 'maximize' },
  { id: 'cost', direction: 'minimize' }
]);

function metricValue(row, id) {
  const value = row?.metrics?.[id];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function requiredMetricIds(baseline, metrics = ALGORITHM_METRICS) {
  return metrics.filter(metric => metricValue(baseline, metric.id) != null).map(metric => metric.id);
}

function hasRequiredMetrics(row, requiredIds) {
  return requiredIds.every(id => metricValue(row, id) != null);
}

export function dominates(left, right, metrics = ALGORITHM_METRICS) {
  let better = false;
  for (const metric of metrics) {
    const a = metricValue(left, metric.id);
    const b = metricValue(right, metric.id);
    if (a == null && b == null) continue;
    if (a == null || b == null) return false;
    if (metric.direction === 'maximize') {
      if (a < b) return false;
      if (a > b) better = true;
    } else {
      if (a > b) return false;
      if (a < b) better = true;
    }
  }
  return better;
}

export function paretoFront(candidates = [], metrics = ALGORITHM_METRICS) {
  const rows = (Array.isArray(candidates) ? candidates : []).filter(row => row && row.eligible === true);
  return rows.filter(row => !rows.some(other => other !== row && dominates(other, row, metrics)));
}

export function compareAlgorithmCandidates({ baseline, candidates = [], requirement = null } = {}) {
  if (!isRecord(baseline)) fail('ALGORITHM_BASELINE_REQUIRED');
  const requiredIds = requiredMetricIds(baseline);
  const evaluated = (Array.isArray(candidates) ? candidates : []).map(candidate => {
    const version = compareCapabilityVersions({
      baseline: {
        identity: baseline.identity ?? baseline.algorithmId,
        correctness: baseline.metrics?.correctness === 1 || baseline.metrics?.correctness === true,
        generalization: (baseline.metrics?.generalization ?? 0) >= 1,
        runtimeMs: baseline.metrics?.runtimeMs,
        modelCalls: 0,
        toolCalls: baseline.metrics?.toolCalls,
        settledCost: baseline.metrics?.cost,
        failureRate: baseline.metrics?.correctness === 1 ? 0 : 1,
        resourceUsage: baseline.metrics?.memoryBytes
      },
      candidate: {
        identity: candidate.identity ?? candidate.algorithmId,
        correctness: candidate.metrics?.correctness === 1,
        generalization: (candidate.metrics?.generalization ?? 0) >= 1,
        independentVerification: candidate.independentVerification === true,
        runtimeMs: candidate.metrics?.runtimeMs,
        modelCalls: 0,
        toolCalls: candidate.metrics?.toolCalls,
        settledCost: candidate.metrics?.cost,
        failureRate: candidate.metrics?.correctness === 1 ? 0 : 1,
        resourceUsage: candidate.metrics?.memoryBytes
      }
    });
    return Object.freeze({
      algorithmId: candidate.algorithmId,
      identity: candidate.identity ?? null,
      eligible: candidate.eligible === true && candidate.independentVerification === true &&
        hasRequiredMetrics(candidate, requiredIds),
      metrics: candidate.metrics ?? {},
      versionComparison: version,
      improvesBaseline: candidate.eligible === true && candidate.independentVerification === true &&
        hasRequiredMetrics(candidate, requiredIds) &&
        (candidate.metrics?.correctness ?? 0) > (baseline.metrics?.correctness ?? 0)
    });
  });
  const front = paretoFront([
    { ...baseline, eligible: true, algorithmId: baseline.algorithmId ?? 'baseline' },
    ...evaluated.filter(row => row.eligible).map(row => ({
      algorithmId: row.algorithmId,
      eligible: true,
      metrics: row.metrics
    }))
  ]);
  const improvers = evaluated.filter(row => row.improvesBaseline);
  const selected = selectAlgorithmForRequirement({
    requirement,
    candidates: improvers.length ? improvers : []
  });
  const body = {
    schema: ALGORITHM_COMPARISON_SCHEMA,
    baselineId: baseline.algorithmId ?? 'baseline',
    pareto: front.map(row => row.algorithmId),
    improvers: improvers.map(row => row.algorithmId),
    selectedAlgorithmId: selected?.algorithmId ?? null,
    outcome: improvers.length ? 'candidate_improved' : 'no_improvement',
    forcedWinner: false,
    productionPromoted: false
  };
  return Object.freeze({
    ...body,
    candidates: Object.freeze(evaluated),
    comparisonDigest: digestValue(body)
  });
}

export function selectAlgorithmForRequirement({ requirement = null, candidates = [] } = {}) {
  const rows = (Array.isArray(candidates) ? candidates : []).filter(row => row?.eligible !== false);
  if (!rows.length) return null;
  const prefer = requirement?.preferMetric;
  const metric = ALGORITHM_METRICS.find(item => item.id === prefer) ?? ALGORITHM_METRICS[0];
  const ranked = [...rows].sort((left, right) => {
    const a = metricValue(left, metric.id);
    const b = metricValue(right, metric.id);
    if (a != null && b != null && a !== b) {
      return metric.direction === 'maximize' ? b - a : a - b;
    }
    const correctness = (metricValue(right, 'correctness') ?? -1) - (metricValue(left, 'correctness') ?? -1);
    if (correctness) return correctness;
    return String(left.algorithmId).localeCompare(String(right.algorithmId));
  });
  return ranked[0] ?? null;
}
