/**
 * Measure and rank construction candidates built in isolated Blender trials.
 * Selection uses measured geometry and declared criteria; it is not visual quality.
 */
const AXES = { x: 0, y: 1, z: 2 };
const TOPOLOGY_FIELDS = new Set(['vertices', 'faces', 'boundaryEdges', 'nonManifoldEdges', 'looseVertices', 'degenerateFaces',
  'inconsistentNormalEdges', 'closed', 'surfaceArea', 'signedVolume', 'normalsOutward', 'components']);

const fail = code => { throw new Error(code); };

export function parseCandidateMetric(metric) {
  const [kind, a, b, extra] = String(metric ?? '').split(':');
  if (extra !== undefined) fail('CANDIDATE_METRIC_INVALID');
  const valid = (kind === 'topology' && a && TOPOLOGY_FIELDS.has(b)) ||
    ((kind === 'size' || kind === 'position') && a && Object.hasOwn(AXES, b)) ||
    (kind === 'distance' && a && b) ||
    (kind === 'result' && a && b === undefined) ||
    (kind === 'structure' && a === 'unsatisfied' && b === undefined) ||
    (kind === 'visual' && a === 'defects' && b === undefined);
  if (!valid) fail('CANDIDATE_METRIC_INVALID');
  return { metric, kind, a, b };
}

export function normalizeConstructionExperiment(experiment) {
  const candidates = experiment?.candidates;
  if (!Array.isArray(candidates) || candidates.length < 2 || candidates.length > 4) fail('CANDIDATES_INVALID');
  const ids = new Set();
  for (const item of candidates) {
    if (!/^[a-z0-9_-]{1,24}$/.test(item?.id ?? '') || ids.has(item.id) || !item.parameters || typeof item.parameters !== 'object' ||
        Array.isArray(item.parameters) || Object.values(item.parameters).some(value => !Number.isFinite(value))) fail('CANDIDATES_INVALID');
    ids.add(item.id);
  }
  if (!['minimize', 'maximize'].includes(experiment.objective?.direction)) fail('CANDIDATE_OBJECTIVE_INVALID');
  const invariants = experiment.invariants ?? [];
  if (invariants.some(rule => !['lte', 'gte', 'eq'].includes(rule?.op) || !Number.isFinite(rule.value))) fail('CANDIDATE_INVARIANT_INVALID');
  const metrics = [...new Set([experiment.objective.metric, ...invariants.map(rule => rule.metric)])].map(parseCandidateMetric);
  const views = experiment.views ?? [];
  if (metrics.some(item => item.kind === 'visual') && !views.length) fail('CANDIDATE_VISUAL_METRIC_REQUIRES_VIEWS');
  return {
    candidates: candidates.map(item => ({ id: item.id, parameters: { ...item.parameters } })),
    objective: { metric: experiment.objective.metric, direction: experiment.objective.direction },
    invariants: invariants.map(({ metric, op, value }) => ({ metric, op, value })),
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

export function measureCandidate(metrics, { receipts = [], observation, geometry, verification, visual }) {
  const object = name => observation?.objects?.find(item => item.name === name);
  const output = (op, name) => receipts.findLast(item => item.op === op && (!name || item.output?.name === name))?.output;
  return Object.fromEntries(metrics.map(({ metric, kind, a, b }) => {
    let value = null;
    if (kind === 'topology') value = output('analyze_topology', a)?.[b];
    else if (kind === 'size') value = object(a)?.worldBounds?.size?.[AXES[b]];
    else if (kind === 'position') value = object(a)?.worldBounds?.center?.[AXES[b]];
    else if (kind === 'distance') {
      value = geometry?.pairs?.find(row => row.kind === 'non_penetration' && [row.a, row.b].includes(a) && [row.a, row.b].includes(b))?.distance;
    } else if (kind === 'result') value = output('run_isolated_script')?.result?.[a];
    else if (kind === 'structure') {
      value = verification && ['passed', 'failed'].includes(verification.status)
        ? (verification.unsatisfied?.length ?? 0) + (verification.missing?.length ?? 0) : null;
    } else if (kind === 'visual') value = visual?.status === 'measured' ? (visual.defects?.length ?? 0) : null;
    return [metric, numeric(value)];
  }));
}

export function judgeCandidate(experiment, metrics) {
  if (!Number.isFinite(metrics[experiment.objective.metric])) return { feasible: false, reason: 'OBJECTIVE_UNMEASURED' };
  const violated = experiment.invariants.filter(rule => {
    const value = metrics[rule.metric];
    if (!Number.isFinite(value)) return true;
    return !(rule.op === 'lte' ? value <= rule.value : rule.op === 'gte' ? value >= rule.value : value === rule.value);
  }).map(rule => rule.metric);
  return violated.length ? { feasible: false, reason: 'INVARIANT_VIOLATED:' + violated.join(',') } : { feasible: true, reason: null };
}

export function selectCandidate(experiment, rows) {
  const key = experiment.objective.metric;
  const sign = experiment.objective.direction === 'minimize' ? 1 : -1;
  return rows.filter(row => row.feasible).sort((left, right) => sign * (left.metrics[key] - right.metrics[key]))[0] ?? null;
}
