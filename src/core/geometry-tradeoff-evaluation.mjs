/**
 * Evidence-bound multi-objective measurements for the existing creative revision loop.
 * Advisory only: never changes geometry, declares visual quality, or overrides a gate.
 * Quality objectives come from caller contracts, not asset names or archetypes.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const SHA = /^[a-f0-9]{64}$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
/** Hash the measured values together with their scene and execution environment. */
export function geometryMeasurementDigest({ sceneDigest, environmentDigest, metrics } = {}) {
  if (!SHA.test(sceneDigest ?? '') || !SHA.test(environmentDigest ?? '') ||
      !record(metrics) || !Object.values(metrics).every(Number.isFinite)) return null;
  return hash({ schema: 'nyaninja/geometry-measurement/v1', sceneDigest, environmentDigest, metrics });
}
const reject = reason => Object.freeze({ schema: 'nyaninja/geometry-tradeoffs/v1', status: 'not_run', reason, selected: null, frontier: [] });

function validObservation(row, names) {
  return record(row) && typeof row.id === 'string' && row.id.length > 0 &&
    SHA.test(row.sceneDigest ?? '') && SHA.test(row.environmentDigest ?? '') &&
    row.measurementDigest === geometryMeasurementDigest(row) &&
    record(row.metrics) && names.every(name => Number.isFinite(row.metrics[name]));
}

function validObjective(row) {
  return record(row) && typeof row.key === 'string' && /^[a-zA-Z][a-zA-Z0-9._-]{0,79}$/.test(row.key) &&
    ['minimize', 'maximize'].includes(row.direction) &&
    (row.constraintOnly === undefined || typeof row.constraintOnly === 'boolean') &&
    (row.constraintOnly !== true || Number.isFinite(row.lowerBound) || Number.isFinite(row.upperBound)) &&
    (row.lowerBound === undefined || Number.isFinite(row.lowerBound)) &&
    (row.upperBound === undefined || Number.isFinite(row.upperBound)) &&
    (row.lowerBound === undefined || row.upperBound === undefined || row.lowerBound <= row.upperBound) &&
    (row.maxRegression === undefined || Number.isFinite(row.maxRegression) && row.maxRegression >= 0);
}

/**
 * Evaluate observed candidates against the same objectives and a bound baseline.
 * `maxRegression` is an optional absolute bound versus baseline in metric units.
 * No regression allowance is silently inferred. Pareto trade-offs are review-only;
 * only a feasible candidate that does not regress any quality objective may be recommended.
 * Explicit constraintOnly metrics retain hard bounds and regression limits but do not rank quality.
 */
export function evaluateGeometryTradeoffs({ baseline, candidates = [], objectives = [] } = {}) {
  if (!Array.isArray(objectives) || !objectives.length || objectives.length > 32 ||
      !objectives.every(validObjective) || !objectives.some(row => row.constraintOnly !== true) || new Set(objectives.map(row => row.key)).size !== objectives.length) {
    return reject('OBJECTIVE_CONTRACT_INVALID');
  }
  const names = objectives.map(row => row.key);
  const qualityObjectives = objectives.filter(row => row.constraintOnly !== true);
  if (!validObservation(baseline, names)) return reject('BASELINE_MEASUREMENT_UNBOUND');
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 64 ||
      !candidates.every(row => validObservation(row, names) && row.id !== baseline.id && row.environmentDigest === baseline.environmentDigest) ||
      new Set(candidates.map(row => row.id)).size !== candidates.length) {
    return reject('CANDIDATE_MEASUREMENT_UNBOUND');
  }
  const tolerance = 1e-10;
  const delta = (row, objective) => {
    const sign = objective.direction === 'maximize' ? 1 : -1;
    return sign * (row.metrics[objective.key] - baseline.metrics[objective.key]);
  };
  const evaluated = candidates.map(candidate => {
    const failures = [];
    const regressions = [];
    let improves = false;
    for (const objective of objectives) {
      const value = candidate.metrics[objective.key];
      if (objective.lowerBound !== undefined && value < objective.lowerBound - tolerance) failures.push(objective.key + ':lower_bound');
      if (objective.upperBound !== undefined && value > objective.upperBound + tolerance) failures.push(objective.key + ':upper_bound');
      const change = delta(candidate, objective);
      if (objective.constraintOnly !== true && change < -tolerance) regressions.push(Object.freeze({ key: objective.key, amount: -change }));
      if (objective.constraintOnly !== true && change > tolerance) improves = true;
      if (objective.maxRegression !== undefined && change < -objective.maxRegression - tolerance) {
        failures.push(objective.key + ':regression_limit');
      }
    }
    return Object.freeze({
      id: candidate.id, sceneDigest: candidate.sceneDigest, measurementDigest: candidate.measurementDigest,
      feasible: failures.length === 0, failures: Object.freeze(failures), regressions: Object.freeze(regressions),
      dominatesBaseline: improves && regressions.length === 0,
      improvements: Object.freeze(Object.fromEntries(objectives.map(obj => [obj.key, delta(candidate, obj)])))
    });
  });
  const comparable = evaluated.filter(row => row.feasible);
  const dominates = (left, right) => {
    let better = false;
    for (const objective of qualityObjectives) {
      const l = left.improvements[objective.key], r = right.improvements[objective.key];
      if (l < r - tolerance) return false;
      if (l > r + tolerance) better = true;
    }
    return better;
  };
  const baselinePoint = { id: baseline.id, improvements: Object.fromEntries(names.map(name => [name, 0])) };
  const frontier = comparable.filter(row =>
    qualityObjectives.some(obj => Math.abs(row.improvements[obj.key]) > tolerance) &&
    !dominates(baselinePoint, row) &&
    !comparable.some(other => other.id !== row.id && dominates(other, row)));
  // A candidate with any regression is not automatic improvement even if Pareto-optimal.
  const safe = frontier.filter(row => row.dominatesBaseline).sort((a, b) => a.id.localeCompare(b.id));
  const selected = safe.length === 1 ? safe[0].id : null;
  const status = selected ? 'measured_improvement' : safe.length > 1 ? 'multiple_improvements_requires_review' : frontier.length ? 'tradeoff_requires_review' : comparable.length ? 'no_improving_candidate' : 'no_feasible_candidate';
  const evidence = { baseline: { id: baseline.id, sceneDigest: baseline.sceneDigest, measurementDigest: baseline.measurementDigest, environmentDigest: baseline.environmentDigest },
    objectives, evaluated, frontier: frontier.map(row => row.id), selected };
  return Object.freeze({
    schema: 'nyaninja/geometry-tradeoffs/v1', status, reason: selected ? null : 'NO_NONREGRESSING_IMPROVEMENT',
    selected, baselineSceneDigest: baseline.sceneDigest,
    selectedSceneDigest: selected ? evaluated.find(row => row.id === selected)?.sceneDigest ?? null : null,
    frontier: Object.freeze(frontier.map(row => row.id)), evaluated: Object.freeze(evaluated),
    evidenceDigest: hash(evidence), visualQuality: 'not_run', changesAuthorized: false
  });
}

/** Central difference for independent, evidence-bound measurements of one parameter. */
export function estimateGeometrySensitivity({ parameter, lower, upper, objectives = [] } = {}) {
  if (typeof parameter !== 'string' || !parameter || !Number.isFinite(lower?.parameterValue) ||
      !Number.isFinite(upper?.parameterValue) || lower.parameterValue === upper.parameterValue ||
      !Array.isArray(objectives) || !objectives.length || !objectives.every(validObjective) ||
      new Set(objectives.map(row => row.key)).size !== objectives.length ||
      !validObservation(lower, objectives.map(row => row.key)) ||
      !validObservation(upper, objectives.map(row => row.key)) ||
      lower.id === upper.id || lower.environmentDigest !== upper.environmentDigest) return Object.freeze({ status: 'not_run', reason: 'SENSITIVITY_EVIDENCE_INVALID' });
  const step = upper.parameterValue - lower.parameterValue;
  return Object.freeze({
    schema: 'nyaninja/geometry-sensitivity/v1', status: 'measured', parameter,
    derivatives: Object.freeze(Object.fromEntries(objectives.map(row =>
      [row.key, (upper.metrics[row.key] - lower.metrics[row.key]) / step]))),
    evidenceDigest: hash({ parameter, lower, upper, objectives }),
    visualQuality: 'not_run', changesAuthorized: false
  });
}
