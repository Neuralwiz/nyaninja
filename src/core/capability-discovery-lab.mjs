import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/capability-discovery/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,119}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const finite = value => Number.isFinite(value) && value >= 0;
const boundedText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function validateMeasurement(value, label) {
  if (!value || !['baseline', 'candidate', 'no_change'].includes(value.arm) ||
      !['development', 'holdout'].includes(value.partition) ||
      !HASH.test(value.environmentDigest ?? '') || !HASH.test(value.evaluatorDigest ?? '') ||
      !HASH.test(value.evidenceDigest ?? '') || !Number.isInteger(value.attempts) ||
      value.attempts < 1 || value.attempts > 10000 ||
      !Number.isInteger(value.verifiedSuccesses) || value.verifiedSuccesses < 0 ||
      value.verifiedSuccesses > value.attempts ||
      !finite(value.costUnits) || !finite(value.latencyMs) ||
      !Number.isInteger(value.regressions) || value.regressions < 0 ||
      value.regressions > value.attempts) {
    throw new Error('CAPABILITY_MEASUREMENT_INVALID:' + label);
  }
  return {
    arm: value.arm, partition: value.partition, environmentDigest: value.environmentDigest,
    evaluatorDigest: value.evaluatorDigest, evidenceDigest: value.evidenceDigest,
    attempts: value.attempts, verifiedSuccesses: value.verifiedSuccesses,
    costUnits: value.costUnits, latencyMs: value.latencyMs, regressions: value.regressions
  };
}

/** Define a falsifiable capability experiment; task classes and criteria come from the caller. */
export function createCapabilityExperiment({
  experimentId, capability, taskClass, hypothesis, counterHypothesis,
  baselineDigest, candidateDigest, evaluatorDigest, successCriteria,
  resourceBudget = {}, safetyBoundary = 'isolated_no_production_mutation'
} = {}) {
  if (!ID.test(experimentId ?? '') || !boundedText(capability, 120) ||
      !boundedText(taskClass, 160) || !boundedText(hypothesis, 1200) ||
      !boundedText(counterHypothesis, 1200) || !HASH.test(baselineDigest ?? '') ||
      !HASH.test(candidateDigest ?? '') || baselineDigest === candidateDigest ||
      !HASH.test(evaluatorDigest ?? '') || !Array.isArray(successCriteria) ||
      successCriteria.length < 1 || successCriteria.length > 12 ||
      !successCriteria.every(item => boundedText(item, 240)) ||
      !resourceBudget || typeof resourceBudget !== 'object' || Array.isArray(resourceBudget) ||
      Object.keys(resourceBudget).length > 3 ||
      Object.entries(resourceBudget).some(([key, value]) =>
        !['maxAttempts', 'maxCostUnits', 'maxLatencyMs'].includes(key) || !finite(value) ||
        (key === 'maxAttempts' && (!Number.isInteger(value) || value < 1 || value > 100000))) ||
      !boundedText(safetyBoundary, 120)) throw new Error('CAPABILITY_EXPERIMENT_INPUT_INVALID');

  const payload = {
    schema: SCHEMA, experimentId, capability: capability.trim(), taskClass: taskClass.trim(),
    hypothesis: hypothesis.trim(), counterHypothesis: counterHypothesis.trim(),
    baselineDigest, candidateDigest, evaluatorDigest,
    successCriteria: [...new Set(successCriteria.map(item => item.trim()))],
    resourceBudget: { ...resourceBudget }, safetyBoundary,
    protocol: {
      partitions: ['development', 'holdout'],
      requiredArms: ['baseline', 'candidate', 'no_change'],
      sameEvaluatorForAllArms: true, heldOutTasksRequired: true,
      independentEvidenceRequired: true, unknownAndNotRunAreNotPass: true,
      compareSuccessRateAndRegressionsAndCostAndLatency: true,
      noSingleIntelligenceScore: true
    },
    authority: {
      executable: false, productionMutation: false, permissionsChanged: false,
      selfApproval: false, promotionAllowed: false, executionAuthority: 'none'
    }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

export function verifyCapabilityExperiment(experiment) {
  if (!experiment || experiment.schema !== SCHEMA ||
      !HASH.test(experiment.digest ?? '') ||
      experiment.authority?.executable !== false ||
      experiment.authority?.productionMutation !== false ||
      experiment.authority?.permissionsChanged !== false ||
      experiment.authority?.selfApproval !== false ||
      experiment.authority?.promotionAllowed !== false ||
      experiment.authority?.executionAuthority !== 'none' ||
      experiment.protocol?.heldOutTasksRequired !== true ||
      experiment.protocol?.unknownAndNotRunAreNotPass !== true) return false;
  const { digest, ...payload } = experiment;
  return sha(payload) === digest;
}

/** Compare measured results; this assesses evidence and never promotes a candidate. */
export function evaluateCapabilityExperiment({ experiment, measurements = [] } = {}) {
  if (!verifyCapabilityExperiment(experiment)) throw new Error('CAPABILITY_EXPERIMENT_INVALID');
  if (!Array.isArray(measurements) || measurements.length < 6 || measurements.length > 18) {
    throw new Error('CAPABILITY_MEASUREMENTS_INCOMPLETE');
  }
  const normalized = measurements.map((item, index) => validateMeasurement(item, index));
  const totalAttempts = normalized.reduce((sum, item) => sum + item.attempts, 0);
  const totalCostUnits = normalized.reduce((sum, item) => sum + item.costUnits, 0);
  const maxObservedLatencyMs = normalized.reduce((max, item) => Math.max(max, item.latencyMs), 0);
  if ((Number.isFinite(experiment.resourceBudget.maxAttempts) && totalAttempts > experiment.resourceBudget.maxAttempts) ||
      (Number.isFinite(experiment.resourceBudget.maxCostUnits) && totalCostUnits > experiment.resourceBudget.maxCostUnits) ||
      (Number.isFinite(experiment.resourceBudget.maxLatencyMs) && maxObservedLatencyMs > experiment.resourceBudget.maxLatencyMs)) {
    throw new Error('CAPABILITY_EXPERIMENT_RESOURCE_BUDGET_EXCEEDED');
  }
  const keys = new Set();
  for (const item of normalized) {
    if (item.evaluatorDigest !== experiment.evaluatorDigest) throw new Error('CAPABILITY_EVALUATOR_MISMATCH');
    if (item.arm === 'baseline' && item.environmentDigest === experiment.candidateDigest) {
      throw new Error('CAPABILITY_BASELINE_ENVIRONMENT_MISMATCH');
    }
    if (item.arm === 'candidate' && item.environmentDigest !== experiment.candidateDigest) {
      throw new Error('CAPABILITY_CANDIDATE_ENVIRONMENT_MISMATCH');
    }
    if (item.arm === 'baseline' && item.environmentDigest !== experiment.baselineDigest) {
      throw new Error('CAPABILITY_BASELINE_ENVIRONMENT_MISMATCH');
    }
    if (item.arm === 'no_change' && item.environmentDigest !== experiment.baselineDigest) {
      throw new Error('CAPABILITY_NO_CHANGE_ENVIRONMENT_MISMATCH');
    }
    const key = item.arm + ':' + item.partition;
    if (keys.has(key)) throw new Error('CAPABILITY_DUPLICATE_ARM_PARTITION');
    keys.add(key);
  }
  for (const arm of ['baseline', 'candidate', 'no_change']) {
    for (const partition of ['development', 'holdout']) {
      if (!keys.has(arm + ':' + partition)) throw new Error('CAPABILITY_ARM_PARTITION_MISSING');
    }
  }
  const summary = arm => {
    const rows = normalized.filter(item => item.arm === arm);
    const attempts = rows.reduce((sum, item) => sum + item.attempts, 0);
    return {
      attempts,
      verifiedSuccesses: rows.reduce((sum, item) => sum + item.verifiedSuccesses, 0),
      successRate: rows.reduce((sum, item) => sum + item.verifiedSuccesses, 0) / attempts,
      regressions: rows.reduce((sum, item) => sum + item.regressions, 0),
      costUnits: rows.reduce((sum, item) => sum + item.costUnits, 0),
      meanLatencyMs: rows.reduce((sum, item) => sum + item.latencyMs * item.attempts, 0) / attempts,
      evidenceDigests: rows.map(item => item.evidenceDigest).sort()
    };
  };
  const baseline = summary('baseline');
  const candidate = summary('candidate');
  const noChange = summary('no_change');
  const holdout = arm => {
    const row = normalized.find(item => item.arm === arm && item.partition === 'holdout');
    return row.verifiedSuccesses / row.attempts;
  };
  const holdoutGain = holdout('candidate') - holdout('baseline');
  const developmentGain = (normalized.find(x => x.arm === 'candidate' && x.partition === 'development').verifiedSuccesses /
    normalized.find(x => x.arm === 'candidate' && x.partition === 'development').attempts) -
    (normalized.find(x => x.arm === 'baseline' && x.partition === 'development').verifiedSuccesses /
    normalized.find(x => x.arm === 'baseline' && x.partition === 'development').attempts);
  const controlDrift = Math.abs(noChange.successRate - baseline.successRate);
  const verdict = candidate.regressions > baseline.regressions ? 'regression_detected'
    : holdoutGain > 0 && developmentGain > 0 && holdoutGain > controlDrift ? 'capability_gain_supported'
    : holdoutGain < 0 ? 'candidate_underperforms'
    : 'inconclusive';
  const payload = {
    schema: 'nyaninja/capability-evaluation/v1', experimentId: experiment.experimentId,
    experimentDigest: experiment.digest, capability: experiment.capability, taskClass: experiment.taskClass,
    verdict, comparison: { baseline, candidate, noChange, holdoutGain, developmentGain, controlDrift },
    evidence: { measurementCount: normalized.length, totalAttempts, totalCostUnits,
      maxObservedLatencyMs, evaluatorDigest: experiment.evaluatorDigest,
      allArmsPresent: true, holdoutIncluded: true,
      evidenceDigests: normalized.map(item => item.evidenceDigest).sort(),
      hashesProveIntegrityNotAuthenticity: true },
    interpretation: {
      improvementIsNotGeneralIntelligenceProof: true,
      transferRequiresNewTaskClassExperiment: true,
      independentVerifierRequiredBeforeAnyPromotion: true
    },
    authority: { candidatePromoted: false, productionChanged: false,
      permissionsChanged: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

export function verifyCapabilityEvaluation(result) {
  if (!result || result.schema !== 'nyaninja/capability-evaluation/v1' ||
      !HASH.test(result.digest ?? '') || result.authority?.candidatePromoted !== false ||
      result.authority?.productionChanged !== false || result.authority?.permissionsChanged !== false ||
      result.authority?.executionAuthority !== 'none' ||
      result.interpretation?.improvementIsNotGeneralIntelligenceProof !== true ||
      !['capability_gain_supported', 'regression_detected', 'candidate_underperforms', 'inconclusive'].includes(result.verdict)) return false;
  const { digest, ...payload } = result;
  return sha(payload) === digest;
}
