// Pure comparison; callers must authenticate and bind observations to artifacts.
export function compareExperiment({ objectives, baseline, candidate }) {
  if (!Array.isArray(objectives) || !objectives.length) throw new TypeError('objectives required');
  const ids = new Set();
  const results = Array.from(objectives, objective => {
    if (!objective || typeof objective !== 'object') throw new TypeError('invalid objective');
    const { id, direction, tolerance = 0 } = objective;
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

/** Validate comparable runtime receipts; authenticity must be checked upstream. */
export function compareRuntimeExperiment({ objectives, baseline, candidate }) {
  const digest = /^[a-f0-9]{64}$/;
  for (const receipt of [baseline, candidate]) {
    if (!receipt || typeof receipt.projectId !== 'string' || !receipt.projectId.trim() ||
        typeof receipt.artifactDigest !== 'string' || !digest.test(receipt.artifactDigest) ||
        typeof receipt.environmentDigest !== 'string' || !digest.test(receipt.environmentDigest) ||
        typeof receipt.scenarioDigest !== 'string' || !digest.test(receipt.scenarioDigest) ||
        receipt.status !== 'observed') throw new TypeError('invalid runtime receipt');
  }
  if (baseline.projectId !== candidate.projectId ||
      baseline.environmentDigest !== candidate.environmentDigest ||
      baseline.scenarioDigest !== candidate.scenarioDigest ||
      baseline.artifactDigest === candidate.artifactDigest) throw new TypeError('incomparable runtime receipts');
  return { ...compareExperiment({ objectives, baseline: baseline.metrics, candidate: candidate.metrics }),
    projectId: baseline.projectId, environmentDigest: baseline.environmentDigest, scenarioDigest: baseline.scenarioDigest,
    baselineDigest: baseline.artifactDigest, candidateDigest: candidate.artifactDigest };
}
