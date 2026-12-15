import { createHash } from 'node:crypto';

const HASH = /^[a-f0-9]{64}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const partitions = ['development', 'holdout'];
const arms = ['baseline', 'candidate'];

function validateRun(run, label) {
  if (!run || !arms.includes(run.arm) || !partitions.includes(run.partition) ||
      !HASH.test(run.environmentDigest ?? '') || !HASH.test(run.taskSetDigest ?? '') ||
      !Array.isArray(run.outcomes) || run.outcomes.length < 1 ||
      run.outcomes.some(item => !item || typeof item.taskId !== 'string' ||
        !HASH.test(item.caseDigest ?? '') || typeof item.ok !== 'boolean' ||
        !HASH.test(item.evidenceDigest ?? '') ||
        (item.costUnits != null && (!Number.isFinite(item.costUnits) || item.costUnits < 0)) ||
        (item.latencyMs != null && (!Number.isFinite(item.latencyMs) || item.latencyMs < 0)) ||
        !Number.isInteger(item.regressions) || item.regressions < 0)) {
    throw new Error('CAPABILITY_PAIRED_RUN_INVALID:' + label);
  }
  const ids = run.outcomes.map(item => item.taskId);
  if (new Set(ids).size !== ids.length) throw new Error('CAPABILITY_PAIRED_TASK_DUPLICATE:' + label);
  return run;
}

/**
 * Compare baseline and candidate on identical task identities in each partition.
 * The holdout task-set commitment must be created before candidate evaluation.
 * This is evidence comparison only: it never accepts or promotes a candidate.
 */
export function evaluatePairedCapabilityRuns({ experimentId, baselineDigest, candidateDigest,
  evaluatorDigest, holdoutCommitment, runs } = {}) {
  if (typeof experimentId !== 'string' || !HASH.test(baselineDigest ?? '') ||
      !HASH.test(candidateDigest ?? '') || baselineDigest === candidateDigest ||
      !HASH.test(evaluatorDigest ?? '') || !HASH.test(holdoutCommitment ?? '') ||
      !Array.isArray(runs) || runs.length !== 4) {
    throw new Error('CAPABILITY_PAIRED_EXPERIMENT_INVALID');
  }
  const normalized = runs.map((run, index) => validateRun(run, index));
  const keyed = new Map();
  for (const run of normalized) {
    if (run.arm === 'baseline' && run.environmentDigest !== baselineDigest) throw new Error('CAPABILITY_PAIRED_BASELINE_DIGEST_MISMATCH');
    if (run.arm === 'candidate' && run.environmentDigest !== candidateDigest) throw new Error('CAPABILITY_PAIRED_CANDIDATE_DIGEST_MISMATCH');
    const key = run.arm + ':' + run.partition;
    if (keyed.has(key)) throw new Error('CAPABILITY_PAIRED_RUN_DUPLICATE');
    keyed.set(key, run);
  }
  for (const arm of arms) for (const partition of partitions) {
    if (!keyed.has(arm + ':' + partition)) throw new Error('CAPABILITY_PAIRED_RUN_MISSING');
  }
  const comparisons = {};
  for (const partition of partitions) {
    const baseline = keyed.get('baseline:' + partition);
    const candidate = keyed.get('candidate:' + partition);
    if (baseline.taskSetDigest !== candidate.taskSetDigest) throw new Error('CAPABILITY_PAIRED_TASK_SET_MISMATCH');
    if (partition === 'holdout' && baseline.taskSetDigest !== holdoutCommitment) {
      throw new Error('CAPABILITY_HOLDOUT_COMMITMENT_MISMATCH');
    }
    const baselineById = new Map(baseline.outcomes.map(item => [item.taskId, item]));
    const candidateById = new Map(candidate.outcomes.map(item => [item.taskId, item]));
    if (baselineById.size !== candidateById.size ||
        [...baselineById.keys()].some(id => !candidateById.has(id))) {
      throw new Error('CAPABILITY_PAIRED_TASK_IDENTITY_MISMATCH');
    }
    const rows = [...baselineById.keys()].sort().map(taskId => {
      const before = baselineById.get(taskId), after = candidateById.get(taskId);
      if (before.caseDigest !== after.caseDigest) throw new Error('CAPABILITY_PAIRED_CASE_MISMATCH');
      return { taskId, caseDigest: before.caseDigest, baselineOk: before.ok, candidateOk: after.ok,
        baselineEvidenceDigest: before.evidenceDigest, candidateEvidenceDigest: after.evidenceDigest,
        baselineCostUnits: before.costUnits, candidateCostUnits: after.costUnits,
        baselineLatencyMs: before.latencyMs, candidateLatencyMs: after.latencyMs,
        baselineRegressions: before.regressions, candidateRegressions: after.regressions };
    });
    const successes = rows.reduce((sum, row) => sum + Number(row.candidateOk) - Number(row.baselineOk), 0);
    comparisons[partition] = {
      taskCount: rows.length, baselineSuccesses: rows.filter(row => row.baselineOk).length,
      candidateSuccesses: rows.filter(row => row.candidateOk).length,
      pairedSuccessDelta: successes,
      baselineRegressions: rows.reduce((sum, row) => sum + row.baselineRegressions, 0),
      candidateRegressions: rows.reduce((sum, row) => sum + row.candidateRegressions, 0),
      baselineCostUnits: rows.every(row => row.baselineCostUnits != null) ? rows.reduce((sum, row) => sum + row.baselineCostUnits, 0) : null,
      candidateCostUnits: rows.every(row => row.candidateCostUnits != null) ? rows.reduce((sum, row) => sum + row.candidateCostUnits, 0) : null,
      baselineMeanLatencyMs: rows.every(row => row.baselineLatencyMs != null) ? rows.reduce((sum, row) => sum + row.baselineLatencyMs, 0) / rows.length : null,
      candidateMeanLatencyMs: rows.every(row => row.candidateLatencyMs != null) ? rows.reduce((sum, row) => sum + row.candidateLatencyMs, 0) / rows.length : null,
      pairedEvidenceDigest: sha(rows)
    };
  }
  const dev = comparisons.development, holdout = comparisons.holdout;
  const verdict = holdout.candidateRegressions > holdout.baselineRegressions ? 'regression_detected'
    : holdout.pairedSuccessDelta > 0 && dev.pairedSuccessDelta > 0 ? 'capability_gain_supported'
    : holdout.pairedSuccessDelta < 0 ? 'candidate_underperforms' : 'inconclusive';
  const payload = {
    schema: 'nyaninja/capability-paired-evaluation/v1', experimentId,
    baselineDigest, candidateDigest, evaluatorDigest, holdoutCommitment,
    comparisons, verdict,
    evidence: { sameTaskIdentityPerArm: true, exactCaseDigestMatch: true,
      developmentAndHoldoutBothRequired: true, holdoutCommitmentMatched: true,
      holdoutUnseenIndependentlyProven: false, sealedHoldoutProviderRequiredForPromotion: true,
      hashesProveIntegrityNotAuthenticity: true, independentVerifierRequired: true },
    authority: { candidateAccepted: false, candidatePromoted: false,
      productionChanged: false, permissionsChanged: false, executionAuthority: 'none' }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyPairedCapabilityEvaluation(result) {
  if (!result || result.schema !== 'nyaninja/capability-paired-evaluation/v1' ||
      !HASH.test(result.digest ?? '') || result.authority?.candidateAccepted !== false ||
      result.authority?.candidatePromoted !== false || result.authority?.productionChanged !== false ||
      result.authority?.permissionsChanged !== false || result.authority?.executionAuthority !== 'none' ||
      !['capability_gain_supported', 'regression_detected', 'candidate_underperforms', 'inconclusive'].includes(result.verdict)) return false;
  const { digest, ...payload } = result;
  return sha(payload) === digest;
}
