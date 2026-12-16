const EPSILON = 1e-12;
const MAX_HYPOTHESES = 32;
const MAX_TRIALS = 10000;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function fail(code) { throw new Error(code); }
function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function probability(value, code = 'PERCEPTION_PROBABILITY_INVALID') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) fail(code);
  return value;
}
function distribution(value, keys, code) {
  if (!isRecord(value)) fail(code);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) fail(code);
  const result = {};
  let total = 0;
  for (const key of expected) {
    result[key] = probability(value[key], code);
    total += result[key];
  }
  if (!(total > 0) || Math.abs(total - 1) > 1e-9) fail(code);
  return Object.fromEntries(expected.map(key => [key, result[key] / total]));
}
function likelihoods(value, keys) {
  if (!isRecord(value)) fail('PERCEPTION_LIKELIHOOD_INVALID');
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) fail('PERCEPTION_LIKELIHOOD_INVALID');
  // Likelihoods are P(observation | hypothesis), not a distribution over hypotheses.
  // They need not sum to one; renormalizing them would corrupt the marginal evidence.
  return Object.fromEntries(expected.map(key => [key, probability(value[key], 'PERCEPTION_LIKELIHOOD_INVALID')]));
}
function validateTrial(trial) {
  if (!isRecord(trial) || typeof trial.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(trial.id)) fail('PERCEPTION_TRIAL_INVALID');
  if (!Array.isArray(trial.hypotheses) || trial.hypotheses.length < 2 || trial.hypotheses.length > MAX_HYPOTHESES) fail('PERCEPTION_HYPOTHESES_INVALID');
  const keys = trial.hypotheses;
  if (keys.some(key => typeof key !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/.test(key)) || new Set(keys).size !== keys.length) fail('PERCEPTION_HYPOTHESES_INVALID');
  if (!keys.includes(trial.truth)) fail('PERCEPTION_TRUTH_INVALID');
  return {
    id: trial.id,
    hypotheses: [...keys],
    truth: trial.truth,
    prior: distribution(trial.prior, keys, 'PERCEPTION_PRIOR_INVALID'),
    likelihood: likelihoods(trial.likelihood, keys)
  };
}

/** Transparent Bayesian update for a finite, named hypothesis space. */
export function bayesianPosterior({ prior, likelihood } = {}) {
  if (!isRecord(prior) || !isRecord(likelihood)) fail('PERCEPTION_INPUT_INVALID');
  const keys = Object.keys(prior).sort();
  if (keys.length < 2 || keys.length > MAX_HYPOTHESES) fail('PERCEPTION_HYPOTHESES_INVALID');
  const normalizedPrior = distribution(prior, keys, 'PERCEPTION_PRIOR_INVALID');
  const normalizedLikelihood = likelihoods(likelihood, keys);
  const weights = keys.map(key => normalizedPrior[key] * normalizedLikelihood[key]);
  const evidence = weights.reduce((sum, value) => sum + value, 0);
  if (!(evidence > 0) || !Number.isFinite(evidence)) fail('PERCEPTION_EVIDENCE_ZERO');
  const posterior = Object.fromEntries(keys.map((key, index) => [key, weights[index] / evidence]));
  return Object.freeze({
    posterior: Object.freeze(posterior),
    evidence,
    predictionError: -Math.log(Math.max(evidence, EPSILON)),
    entropy: -keys.reduce((sum, key) => sum + (posterior[key] > 0 ? posterior[key] * Math.log(posterior[key]) : 0), 0)
  });
}

function argmax(distributionValue, keys) {
  return [...keys].sort((a, b) => distributionValue[b] - distributionValue[a] || a.localeCompare(b))[0];
}
function brierScore(probabilities, truth, keys) {
  return keys.reduce((sum, key) => sum + (probabilities[key] - (key === truth ? 1 : 0)) ** 2, 0);
}
function calibrationError(rows, bins = 10) {
  const groups = Array.from({ length: bins }, () => []);
  for (const row of rows) {
    const confidence = Math.max(0, Math.min(1, row.confidence));
    groups[Math.min(bins - 1, Math.floor(confidence * bins))].push(row);
  }
  return groups.reduce((sum, group) => {
    if (!group.length) return sum;
    const confidence = group.reduce((total, row) => total + row.confidence, 0) / group.length;
    const accuracy = group.filter(row => row.correct).length / group.length;
    return sum + (group.length / rows.length) * Math.abs(confidence - accuracy);
  }, 0);
}

/** Recompute metrics from raw trial definitions and posterior predictions. */
export function scorePerceptionTrials({ trials, predictions, calibrationBins = 10 } = {}) {
  if (!Array.isArray(trials) || trials.length < 1 || trials.length > MAX_TRIALS) fail('PERCEPTION_TRIALS_INVALID');
  if (!Array.isArray(predictions) || predictions.length !== trials.length) fail('PERCEPTION_PREDICTIONS_INVALID');
  if (!Number.isInteger(calibrationBins) || calibrationBins < 2 || calibrationBins > 20) fail('PERCEPTION_CALIBRATION_BINS_INVALID');
  const validated = trials.map(validateTrial);
  const ids = new Set();
  const rows = validated.map((trial, index) => {
    if (ids.has(trial.id)) fail('PERCEPTION_TRIAL_ID_DUPLICATE');
    ids.add(trial.id);
    const expected = bayesianPosterior({ prior: trial.prior, likelihood: trial.likelihood }).posterior;
    const supplied = distribution(predictions[index]?.posterior, trial.hypotheses, 'PERCEPTION_PREDICTION_INVALID');
    if (predictions[index]?.trialId !== trial.id) fail('PERCEPTION_PREDICTION_ORDER_MISMATCH');
    for (const key of trial.hypotheses) if (Math.abs(supplied[key] - expected[key]) > 1e-10) fail('PERCEPTION_PREDICTION_MISMATCH');
    const confidence = Math.max(...trial.hypotheses.map(key => supplied[key]));
    const predicted = argmax(supplied, trial.hypotheses);
    return { trial, confidence, correct: predicted === trial.truth, brier: brierScore(supplied, trial.truth, trial.hypotheses), logLoss: -Math.log(Math.max(supplied[trial.truth], EPSILON)), entropy: -trial.hypotheses.reduce((sum, key) => sum + (supplied[key] > 0 ? supplied[key] * Math.log(supplied[key]) : 0), 0), predictionError: bayesianPosterior({ prior: trial.prior, likelihood: trial.likelihood }).predictionError };
  });
  const count = rows.length;
  return Object.freeze({
    trialCount: count,
    accuracy: rows.filter(row => row.correct).length / count,
    meanBrierScore: rows.reduce((sum, row) => sum + row.brier, 0) / count,
    meanLogLoss: rows.reduce((sum, row) => sum + row.logLoss, 0) / count,
    meanEntropy: rows.reduce((sum, row) => sum + row.entropy, 0) / count,
    meanPredictionError: rows.reduce((sum, row) => sum + row.predictionError, 0) / count,
    confidentWrongRate: rows.filter(row => !row.correct && row.confidence >= 0.8).length / count,
    expectedCalibrationError: calibrationError(rows, calibrationBins)
  });
}

/** Run a deterministic observer; no model, network, filesystem or random source is used. */
export function runPerceptionExperiment({ experimentId, trials, calibrationBins = 10 } = {}) {
  if (typeof experimentId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(experimentId)) fail('PERCEPTION_EXPERIMENT_ID_INVALID');
  if (!Array.isArray(trials) || trials.length < 1 || trials.length > MAX_TRIALS) fail('PERCEPTION_TRIALS_INVALID');
  const frozenTrials = trials.map(validateTrial);
  const predictions = frozenTrials.map(trial => ({
    trialId: trial.id,
    posterior: bayesianPosterior({ prior: trial.prior, likelihood: trial.likelihood }).posterior
  }));
  const metrics = scorePerceptionTrials({ trials: frozenTrials, predictions, calibrationBins });
  return Object.freeze({
    schemaVersion: 'perception-lab/1',
    experimentId,
    status: 'observed',
    evidenceScope: 'deterministic_computational_simulation',
    claimBoundary: 'does_not_measure_subjective_experience_or_biological_perception',
    predictions,
    metrics
  });
}

/** Independently recompute the receipt; never trust its model-authored metrics. */
export function verifyPerceptionExperiment({ experiment, trials, calibrationBins = 10 } = {}) {
  if (!isRecord(experiment) || experiment.schemaVersion !== 'perception-lab/1' || experiment.status !== 'observed') return { status: 'not_verified', reason: 'RECEIPT_SCHEMA_INVALID' };
  try {
    const metrics = scorePerceptionTrials({ trials, predictions: experiment.predictions, calibrationBins });
    const supplied = experiment.metrics;
    if (!isRecord(supplied)) return { status: 'not_verified', reason: 'RECEIPT_METRICS_MISSING' };
    const metricKeys = Object.keys(metrics);
    if (metricKeys.some(key => typeof supplied[key] !== 'number' || !Number.isFinite(supplied[key]) || Math.abs(supplied[key] - metrics[key]) > 1e-12)) return { status: 'not_verified', reason: 'RECEIPT_METRICS_MISMATCH' };
    if (experiment.evidenceScope !== 'deterministic_computational_simulation' || experiment.claimBoundary !== 'does_not_measure_subjective_experience_or_biological_perception') return { status: 'not_verified', reason: 'CLAIM_BOUNDARY_INVALID' };
    return { status: 'verified', metrics };
  } catch (error) {
    return { status: 'not_verified', reason: error instanceof Error ? error.message : 'PERCEPTION_VERIFICATION_FAILED' };
  }
}
