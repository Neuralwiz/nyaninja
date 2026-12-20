// Pure comparison; callers must authenticate and bind observations to artifacts.
export function compareExperiment({ objectives, baseline, candidate }) {
  if (!Array.isArray(objectives) || !objectives.length) throw new TypeError('objectives required');
  const ids = new Set();
  const results = objectives.map(({ id, direction, tolerance = 0 }) => {
    if (typeof id !== 'string' || !id || ids.has(id) || !['min','max'].includes(direction) || !Number.isFinite(tolerance) || tolerance < 0) throw new TypeError('invalid objective');
    ids.add(id);
    const a = Object.hasOwn(baseline ?? {}, id) ? baseline[id] : undefined;
    const b = Object.hasOwn(candidate ?? {}, id) ? candidate[id] : undefined;
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { id, status: 'inconclusive' };
    const delta = (b-a) * (direction === 'max' ? 1 : -1);
    return { id, status: !Number.isFinite(delta) ? 'inconclusive' : delta < -tolerance ? 'regression' : delta > tolerance ? 'improvement' : 'unchanged' };
  });
  const has = status => results.some(r => r.status === status);
  return { results, recommendation: has('regression') ? 'retain_baseline' : has('inconclusive') ? 'collect_evidence' : has('improvement') ? 'review_candidate' : 'retain_baseline' };
}
