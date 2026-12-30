/**
 * General multi-objective geometry optimization on the existing construction path.
 * Parameters are discovered from compiled primitives. Objectives come from the
 * requirement contract and measured receipts. This is not a creature recipe.
 */
import { createHash } from 'node:crypto';

const round3 = value => Math.round(value * 1000) / 1000;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function discoverGeometryParameters(operations = []) {
  const mesh = (Array.isArray(operations) ? operations : []).find(item => item?.op === 'add_sdf_mesh');
  const primitives = Array.isArray(mesh?.args?.primitives) ? mesh.args.primitives : [];
  return primitives.flatMap((primitive, index) => {
    if (!Array.isArray(primitive?.radii) || primitive.radii.length === 0) return [];
    if (primitive.radii.some(radius => !Number.isFinite(radius) || radius <= 0)) return [];
    return [{
      id: 'p' + index + '.radiusScale',
      primitiveIndex: index,
      kind: 'radiusScale',
      value: 1,
      min: 0.72,
      max: 1.28
    }];
  });
}

export function applyGeometryParameters(operations, values = {}, { mutableIds = null } = {}) {
  const allowed = mutableIds ? new Set(mutableIds) : null;
  return (Array.isArray(operations) ? operations : []).map(operation => {
    if (operation?.op !== 'add_sdf_mesh' || !Array.isArray(operation.args?.primitives)) {
      return structuredClone(operation);
    }
    const primitives = operation.args.primitives.map((primitive, index) => {
      const id = 'p' + index + '.radiusScale';
      const scale = values[id];
      if ((allowed && !allowed.has(id)) || !Number.isFinite(scale) || !Array.isArray(primitive.radii)) {
        return structuredClone(primitive);
      }
      return {
        ...structuredClone(primitive),
        radii: primitive.radii.map(radius => round3(radius * scale))
      };
    });
    return { ...structuredClone(operation), args: { ...structuredClone(operation.args), primitives } };
  });
}

function measuredRoots(measurement) {
  const roots = measurement?.transitions?.appendageRoots;
  if (roots?.status !== 'measured') return null;
  return roots;
}

export function deriveGeometryObjectives(measurement = {}, requirements = '') {
  const text = String(requirements ?? '');
  const mandatory = [];
  if (/\bconnected\b/i.test(text) || measurement.connected != null) {
    mandatory.push({
      id: 'connected',
      direction: 'maximize',
      value: measurement.connected === true || measurement.connected?.connected === true ? 1 : 0,
      role: 'mandatory'
    });
  }
  if (Number.isFinite(measurement.components)) {
    mandatory.push({
      id: 'components',
      direction: 'minimize',
      value: measurement.components,
      role: 'mandatory'
    });
  }
  const roots = measuredRoots(measurement);
  if (roots) {
    mandatory.push(
      { id: 'minFlareRatio', direction: 'maximize', value: roots.minFlareRatio, role: 'mandatory' },
      { id: 'minNeckRatio', direction: 'maximize', value: roots.minNeckRatio, role: 'mandatory' },
      { id: 'maxJunctionCurvature', direction: 'minimize', value: roots.maxJunctionCurvature, role: 'mandatory' }
    );
  }
  const optional = [];
  const hierarchy = measurement?.transitions?.formHierarchy;
  if (hierarchy?.status === 'measured') {
    optional.push(
      { id: 'hierarchyMargin', direction: 'maximize', value: hierarchy.minPrimarySilhouette - hierarchy.maxSecondarySilhouette, role: 'optional' },
      { id: 'secondaryVolumeRatio', direction: 'minimize', value: hierarchy.secondaryVolumeRatio, role: 'optional' }
    );
  }
  const surface = measurement?.transitions?.surfaceQuality;
  if (Number.isFinite(surface?.maxDihedral)) {
    optional.push({ id: 'maxDihedral', direction: 'minimize', value: surface.maxDihedral, role: 'optional' });
  }
  if (Number.isFinite(measurement.vertices)) {
    optional.push({ id: 'vertices', direction: 'minimize', value: measurement.vertices, role: 'optional' });
  }
  return Object.freeze({
    mandatory: Object.freeze(mandatory.filter(item => Number.isFinite(item.value))),
    optional: Object.freeze(optional.filter(item => Number.isFinite(item.value)))
  });
}

function metricMap(objectives) {
  return Object.fromEntries([...objectives.mandatory, ...objectives.optional].map(item => [item.id, item.value]));
}

function dominates(left, right, objectives) {
  let better = false;
  for (const objective of objectives) {
    const a = left[objective.id];
    const b = right[objective.id];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (objective.direction === 'maximize') {
      if (a < b) return false;
      if (a > b) better = true;
    } else {
      if (a > b) return false;
      if (a < b) better = true;
    }
  }
  return better;
}

export function paretoGeometryCandidates(rows = [], objectives = []) {
  const feasible = rows.filter(row => row?.feasible === true);
  return feasible.filter(row => !feasible.some(other => other !== row && dominates(other.metrics, row.metrics, objectives)));
}

export function mandatoryRegression(baseline, candidate, mandatory = []) {
  const regressions = [];
  for (const objective of mandatory) {
    const before = baseline[objective.id];
    const after = candidate[objective.id];
    if (!Number.isFinite(before) || !Number.isFinite(after)) {
      regressions.push({ id: objective.id, reason: 'UNMEASURED' });
      continue;
    }
    const regressed = objective.direction === 'maximize' ? after < before : after > before;
    if (regressed) regressions.push({ id: objective.id, before, after });
  }
  return regressions;
}

export function measureSensitivity({ baselineMetrics, perturbations = [], objectives = [] }) {
  return perturbations.map(item => {
    const deltas = {};
    for (const objective of objectives) {
      const before = baselineMetrics[objective.id];
      const after = item.metrics?.[objective.id];
      deltas[objective.id] = Number.isFinite(before) && Number.isFinite(after) && item.delta
        ? round3((after - before) / item.delta)
        : null;
    }
    const magnitude = Object.values(deltas).filter(Number.isFinite).reduce((sum, value) => sum + Math.abs(value), 0);
    return { parameterId: item.parameterId, delta: item.delta, deltas, magnitude: round3(magnitude) };
  }).sort((left, right) => right.magnitude - left.magnitude);
}

function optionalGain(baseline, candidate, optional) {
  return optional.some(objective => {
    const before = baseline[objective.id];
    const after = candidate[objective.id];
    if (!Number.isFinite(before) || !Number.isFinite(after)) return false;
    return objective.direction === 'maximize' ? after > before : after < before;
  });
}

export async function optimizeGeometryConstruction({
  operations,
  requirements = '',
  evaluate,
  maxEvaluations = 6,
  step = 0.08
} = {}) {
  if (typeof evaluate !== 'function') {
    return { status: 'not_run', reason: 'EVALUATOR_REQUIRED', recovered: true };
  }
  const started = Date.now();
  const parameters = discoverGeometryParameters(operations);
  const baselineEval = await evaluate(operations);
  let evaluations = 1;
  if (baselineEval?.status !== 'ok' || !baselineEval.measurement) {
    return { status: 'not_run', reason: baselineEval?.reason ?? 'BASELINE_UNMEASURED', recovered: true, evaluations };
  }
  const baselineObjectives = deriveGeometryObjectives(baselineEval.measurement, requirements);
  const baselineMetrics = metricMap(baselineObjectives);
  const baselineDigest = digest(operations);
  const cache = new Map([[baselineDigest, baselineEval]]);
  const perturbations = [];
  const candidates = [{
    id: 'baseline',
    feasible: baselineObjectives.mandatory.every(item => item.id !== 'connected' || item.value === 1),
    metrics: baselineMetrics,
    operations,
    values: Object.fromEntries(parameters.map(item => [item.id, item.value]))
  }];

  for (const parameter of parameters) {
    if (evaluations >= maxEvaluations) break;
    const next = Math.min(parameter.max, round3(parameter.value + step));
    const values = { ...candidates[0].values, [parameter.id]: next };
    const trialOps = applyGeometryParameters(operations, values, { mutableIds: [parameter.id] });
    const trialDigest = digest(trialOps);
    let measured = cache.get(trialDigest);
    if (!measured) {
      measured = await evaluate(trialOps);
      cache.set(trialDigest, measured);
      evaluations += 1;
    }
    if (measured?.status !== 'ok' || !measured.measurement) continue;
    const objectives = deriveGeometryObjectives(measured.measurement, requirements);
    const metrics = metricMap(objectives);
    perturbations.push({ parameterId: parameter.id, delta: next - parameter.value, metrics });
    const regressions = mandatoryRegression(baselineMetrics, metrics, baselineObjectives.mandatory);
    candidates.push({
      id: parameter.id,
      feasible: regressions.length === 0 && objectives.mandatory.every(item => item.id !== 'connected' || item.value === 1),
      metrics,
      operations: trialOps,
      values,
      regressions
    });
  }

  const sensitivity = measureSensitivity({
    baselineMetrics,
    perturbations,
    objectives: [...baselineObjectives.mandatory, ...baselineObjectives.optional]
  });
  const objectiveList = [...baselineObjectives.mandatory, ...baselineObjectives.optional];
  const front = paretoGeometryCandidates(candidates, objectiveList);
  const ranked = front
    .filter(row => row.id !== 'baseline')
    .filter(row => optionalGain(baselineMetrics, row.metrics, baselineObjectives.optional))
    .sort((left, right) => {
      const leftGain = baselineObjectives.optional.reduce((sum, objective) => {
        const delta = (left.metrics[objective.id] - baselineMetrics[objective.id]) * (objective.direction === 'maximize' ? 1 : -1);
        return sum + (Number.isFinite(delta) ? delta : 0);
      }, 0);
      const rightGain = baselineObjectives.optional.reduce((sum, objective) => {
        const delta = (right.metrics[objective.id] - baselineMetrics[objective.id]) * (objective.direction === 'maximize' ? 1 : -1);
        return sum + (Number.isFinite(delta) ? delta : 0);
      }, 0);
      return rightGain - leftGain;
    });
  const selected = ranked[0] ?? candidates[0];
  const recovered = selected.id === 'baseline';
  const tradeoffs = candidates.filter(row => row.id !== 'baseline').map(row => ({
    id: row.id,
    accepted: row.id === selected.id,
    regressions: row.regressions ?? mandatoryRegression(baselineMetrics, row.metrics, baselineObjectives.mandatory),
    optionalGain: optionalGain(baselineMetrics, row.metrics, baselineObjectives.optional)
  }));
  return Object.freeze({
    schema: 'nyaninja/geometry-adaptive-optimization/v1',
    status: 'measured',
    baselineDigest,
    selectedDigest: digest(selected.operations),
    selectedId: selected.id,
    recovered,
    operations: selected.operations,
    parameters,
    sensitivity,
    pareto: front.map(row => row.id),
    tradeoffs,
    objectives: baselineObjectives,
    candidateMetrics: candidates.map(row => ({ id: row.id, feasible: row.feasible, metrics: row.metrics })),
    reusedEvaluations: Math.max(0, cache.size - evaluations),
    evaluations,
    elapsedMs: Date.now() - started,
    vertices: baselineEval.measurement.vertices ?? null,
    grantsPermission: false,
    visualQuality: 'not_run'
  });
}
