/**
 * Measure and rank construction candidates built in isolated Blender trials.
 * Selection uses measured geometry and declared criteria; it is not visual quality.
 */
const AXES = { x: 0, y: 1, z: 2 };
const TOPOLOGY_FIELDS = new Set(['vertices', 'faces', 'boundaryEdges', 'nonManifoldEdges', 'looseVertices', 'degenerateFaces',
  'inconsistentNormalEdges', 'closed', 'surfaceArea', 'signedVolume', 'normalsOutward', 'components']);
const DEVIATION_FIELDS = new Set(['p95', 'max', 'mean']);
const COST_FIELDS = new Set(['vertices', 'peakMemoryBytes', 'meshingElapsedMs', 'estimatedExportBytes']);
const COVERAGE_FIELDS = new Set(['percent', 'missP95', 'missMax']);
const FEATURE_FIELDS = new Set(['lost', 'preserved']);

const fail = code => { throw new Error(code); };

export function parseCandidateMetric(metric) {
  const [kind, a, b, extra] = String(metric ?? '').split(':');
  if (extra !== undefined) fail('CANDIDATE_METRIC_INVALID');
  const valid = (kind === 'topology' && a && TOPOLOGY_FIELDS.has(b)) ||
    ((kind === 'size' || kind === 'position') && a && Object.hasOwn(AXES, b)) ||
    (kind === 'distance' && a && b && a !== b) ||
    (kind === 'result' && a && b === undefined) ||
    (kind === 'structure' && a === 'unsatisfied' && b === undefined) ||
    (kind === 'visual' && a === 'defects' && b === undefined) ||
    (kind === 'deviation' && a && DEVIATION_FIELDS.has(b)) ||
    (kind === 'cost' && a && COST_FIELDS.has(b)) ||
    (kind === 'coverage' && a && COVERAGE_FIELDS.has(b)) ||
    (kind === 'feature' && a && FEATURE_FIELDS.has(b));
  if (!valid) fail('CANDIDATE_METRIC_INVALID');
  return { metric, kind, a, b };
}

function parseTieBreakers(tieBreakers) {
  if (tieBreakers == null) return [];
  if (!Array.isArray(tieBreakers) || tieBreakers.length > 3) fail('CANDIDATE_TIEBREAK_INVALID');
  return tieBreakers.map(item => {
    if (!['minimize', 'maximize'].includes(item?.direction)) fail('CANDIDATE_TIEBREAK_INVALID');
    return { metric: parseCandidateMetric(item.metric).metric, direction: item.direction };
  });
}

export function normalizeConstructionExperiment(experiment) {
  const candidates = experiment?.candidates;
  if (!Array.isArray(candidates) || candidates.length < 2 || candidates.length > 4) fail('CANDIDATES_INVALID');
  const ids = new Set();
  for (const item of candidates) {
    if (!/^[a-z0-9_-]{1,24}$/.test(item?.id ?? '') || ids.has(item.id) || !item.parameters || typeof item.parameters !== 'object' ||
        Array.isArray(item.parameters) || Object.keys(item.parameters).length < 1 || Object.keys(item.parameters).length > 8 ||
        Object.values(item.parameters).some(value => !(Number.isFinite(value) || typeof value === 'boolean' ||
          (typeof value === 'string' && value.length > 0 && value.length <= 120)))) fail('CANDIDATES_INVALID');
    ids.add(item.id);
  }
  if (!['minimize', 'maximize'].includes(experiment.objective?.direction)) fail('CANDIDATE_OBJECTIVE_INVALID');
  const invariants = experiment.invariants ?? [];
  if (invariants.some(rule => !['lte', 'gte', 'eq'].includes(rule?.op) || !Number.isFinite(rule.value))) fail('CANDIDATE_INVARIANT_INVALID');
  const tieBreakers = parseTieBreakers(experiment.tieBreakers);
  const metrics = [...new Set([
    experiment.objective.metric,
    ...invariants.map(rule => rule.metric),
    ...tieBreakers.map(item => item.metric)
  ])].map(parseCandidateMetric);
  const views = experiment.views ?? [];
  if (metrics.some(item => item.kind === 'visual') && !views.length) fail('CANDIDATE_VISUAL_METRIC_REQUIRES_VIEWS');
  return {
    candidates: candidates.map(item => ({ id: item.id, parameters: { ...item.parameters } })),
    objective: { metric: experiment.objective.metric, direction: experiment.objective.direction },
    invariants: invariants.map(({ metric, op, value }) => ({ metric, op, value })),
    tieBreakers,
    metrics,
    views,
    commit: experiment.commit !== false,
    topologyObjects: [...new Set(metrics.filter(item => item.kind === 'topology').map(item => item.a))]
  };
}

function substitute(value, parameters) {
  if (typeof value === 'string' && value.startsWith('$') && Object.hasOwn(parameters, value.slice(1))) return parameters[value.slice(1)];
  if (Array.isArray(value)) return value.map(item => substitute(item, parameters));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, parameters)]));
  return value;
}

/** Bind candidate parameters into isolated script inputs and "$name" argument values. */
export function bindCandidateOperations(operations, parameters) {
  return operations.map(item => {
    if (item.op === 'run_isolated_script') {
      return { op: item.op, args: { ...item.args, inputs: { ...(item.args.inputs ?? {}), ...parameters } } };
    }
    return { op: item.op, args: substitute(item.args ?? {}, parameters) };
  });
}

const numeric = value => typeof value === 'boolean' ? Number(value) : Number.isFinite(value) ? value : null;

function constructionReceipt(receipts, name) {
  return receipts.findLast(item =>
    (item.op === 'add_sdf_mesh' || item.op === 'edit_sdf_mesh' || item.op === 'refine_local' ||
      item.op === 'measure_coverage' || item.op === 'measure_features') &&
    (!name || item.output?.name === name))?.output ?? null;
}

export function measureCandidate(metrics, { receipts = [], observation, geometry, verification, visual }) {
  const object = name => observation?.objects?.find(item => item.name === name);
  const output = (op, name) => receipts.findLast(item => item.op === op && (!name || item.output?.name === name))?.output;
  return Object.fromEntries(metrics.map(({ metric, kind, a, b }) => {
    let value = null;
    if (kind === 'topology') value = output('analyze_topology', a)?.[b];
    else if (kind === 'size') value = object(a)?.worldBounds?.size?.[AXES[b]];
    else if (kind === 'position') value = object(a)?.worldBounds?.center?.[AXES[b]];
    else if (kind === 'distance') {
      value = geometry?.pairs?.find(row => row.kind === 'non_penetration' && ((row.a === a && row.b === b) || (row.a === b && row.b === a)))?.distance;
    } else if (kind === 'result') value = output('run_isolated_script')?.result?.[a];
    else if (kind === 'structure') {
      value = verification && ['passed', 'failed'].includes(verification.status) &&
        Array.isArray(verification.unsatisfied) && Array.isArray(verification.missing)
        ? verification.unsatisfied.length + verification.missing.length : null;
    } else if (kind === 'visual') value = visual?.status === 'measured' && Array.isArray(visual.defects) ? visual.defects.length : null;
    else if (kind === 'deviation') {
      const receipt = constructionReceipt(receipts, a);
      value = receipt?.deviation?.[b] ?? (b === 'p95' ? receipt?.tradeoff?.deviationP95 : null);
    } else if (kind === 'cost') {
      const receipt = constructionReceipt(receipts, a);
      if (b === 'vertices') value = receipt?.tradeoff?.vertices ?? receipt?.vertices ?? receipt?.verticesAfter;
      else value = receipt?.tradeoff?.[b] ?? receipt?.[b];
    } else if (kind === 'coverage') {
      const receipt = constructionReceipt(receipts, a);
      if (b === 'percent') value = receipt?.coverage?.percent ?? receipt?.tradeoff?.coveragePercent;
      else value = receipt?.coverage?.[b];
    } else if (kind === 'feature') {
      const receipt = constructionReceipt(receipts, a);
      const lost = receipt?.featureReport?.lostFeatures;
      if (b === 'lost') value = Array.isArray(lost) ? lost.length : null;
      else value = receipt?.featureReport?.preserved;
    }
    return [metric, numeric(value)];
  }));
}

export function judgeCandidate(experiment, metrics) {
  const missingMetrics = [...new Set([experiment.objective.metric, ...experiment.invariants.map(rule => rule.metric)])]
    .filter(metric => !Number.isFinite(metrics[metric]));
  if (!Number.isFinite(metrics[experiment.objective.metric])) return { feasible: false, reason: 'OBJECTIVE_UNMEASURED', missingMetrics };
  if (missingMetrics.length) return { feasible: false, reason: 'INVARIANT_UNMEASURED', missingMetrics };
  const violated = experiment.invariants.filter(rule => {
    const value = metrics[rule.metric];
    if (!Number.isFinite(value)) return true;
    return !(rule.op === 'lte' ? value <= rule.value : rule.op === 'gte' ? value >= rule.value : value === rule.value);
  }).map(rule => rule.metric);
  return violated.length ? { feasible: false, reason: 'INVARIANT_VIOLATED:' + violated.join(',') } : { feasible: true, reason: null };
}

export function selectCandidate(experiment, rows) {
  const ranked = [
    { metric: experiment.objective.metric, direction: experiment.objective.direction },
    ...(experiment.tieBreakers ?? [])
  ];
  // A declared ranking metric is part of the comparison contract.
  // Never silently skip missing evidence or commit an order-dependent winner.
  const feasible = rows.filter(row => row.feasible);
  if (feasible.some(row => ranked.some(rule => !Number.isFinite(row.metrics?.[rule.metric])))) return null;
  return feasible.sort((left, right) => {
    for (const rule of ranked) {
      const leftValue = left.metrics[rule.metric];
      const rightValue = right.metrics[rule.metric];
      if (leftValue === rightValue) continue;
      return (rule.direction === 'minimize' ? 1 : -1) * (leftValue - rightValue);
    }
    // Equal measured outcomes do not establish superiority. Use a stable
    // identifier only for reproducible selection, not as quality evidence.
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  })[0] ?? null;
}
