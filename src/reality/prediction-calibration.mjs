import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const PREDICTION_SCHEMA = 'nyaninja/prediction/v1';
const digestPattern = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = (value, max = 240) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isDigest = value => typeof value === 'string' && digestPattern.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');

function validatePrediction(input) {
  if (!isRecord(input) || input.schema !== PREDICTION_SCHEMA ||
      !validText(input.id, 120) || !validText(input.projectId, 120) ||
      !validText(input.proposition, 600) || !validText(input.createdAt, 64) ||
      !Number.isFinite(Date.parse(input.createdAt)) ||
      !validText(input.expiresAt, 64) || !Number.isFinite(Date.parse(input.expiresAt)) ||
      Date.parse(input.expiresAt) <= Date.parse(input.createdAt) ||
      !isDigest(input.contextDigest) || !Array.isArray(input.outcomes) ||
      input.outcomes.length < 2 || input.outcomes.length > 8) fail('PREDICTION_INPUT_INVALID');
  const seen = new Set();
  let total = 0;
  for (const outcome of input.outcomes) {
    if (!isRecord(outcome) || !validText(outcome.id, 80) || seen.has(outcome.id) ||
        !Number.isFinite(outcome.probability) || outcome.probability < 0 || outcome.probability > 1) {
      fail('PREDICTION_OUTCOME_INVALID');
    }
    seen.add(outcome.id);
    total += outcome.probability;
  }
  if (Math.abs(total - 1) > 1e-9) fail('PREDICTION_PROBABILITIES_MUST_SUM_TO_ONE');
  return input;
}

function predictionBody(input) {
  return {
    schema: input.schema, id: input.id, projectId: input.projectId,
    proposition: input.proposition, outcomes: input.outcomes,
    contextDigest: input.contextDigest, createdAt: input.createdAt,
    expiresAt: input.expiresAt
  };
}

export function predictionDigest(input) {
  validatePrediction(input);
  return hash(canonicalJson(predictionBody(input)));
}

/** Record a forecast without treating it as a fact or changing agent policy. */
export async function recordPrediction({ journal, prediction } = {}) {
  if (!journal || typeof journal.append !== 'function' || !Array.isArray(journal.entries)) fail('PREDICTION_JOURNAL_REQUIRED');
  validatePrediction(prediction);
  if (journal.projectId && journal.projectId !== prediction.projectId) fail('PREDICTION_PROJECT_MISMATCH');
  if (journal.entries.some(entry => entry.name === 'reality.prediction_recorded' &&
      entry.input?.predictionId === prediction.id)) fail('PREDICTION_ID_DUPLICATE');
  const digest = predictionDigest(prediction);
  const receipt = await journal.append({
    kind: 'prediction', name: 'reality.prediction_recorded', status: 'running',
    input: { projectId: prediction.projectId, predictionId: prediction.id, predictionDigest: digest },
    output: {
      proposition: prediction.proposition, outcomes: prediction.outcomes,
      contextDigest: prediction.contextDigest, expiresAt: prediction.expiresAt
    },
    startedAt: prediction.createdAt, finishedAt: prediction.createdAt
  });
  return Object.freeze({ status: 'recorded', predictionId: prediction.id, predictionDigest: digest,
    journalReceipt: { id: receipt.id, hash: receipt.hash } });
}

/** Resolve only against explicit observed evidence; one immutable resolution per forecast. */
export async function resolvePrediction({ journal, predictionId, outcomeId, evidence } = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function' ||
      !Array.isArray(journal.entries)) fail('PREDICTION_JOURNAL_REQUIRED');
  if (!await journal.verify()) fail('PREDICTION_JOURNAL_INTEGRITY_INVALID');
  if (!validText(predictionId, 120) || !validText(outcomeId, 80) ||
      !isRecord(evidence) || evidence.kind !== 'observed' ||
      !validText(evidence.ref, 240) || !isDigest(evidence.digest) ||
      !validText(evidence.observedAt, 64) || !Number.isFinite(Date.parse(evidence.observedAt))) {
    fail('PREDICTION_OBSERVED_EVIDENCE_REQUIRED');
  }
  const recorded = journal.entries.filter(entry => entry.name === 'reality.prediction_recorded' &&
    entry.input?.predictionId === predictionId);
  if (recorded.length !== 1) fail(recorded.length ? 'PREDICTION_ID_AMBIGUOUS' : 'PREDICTION_NOT_FOUND');
  if (journal.entries.some(entry => entry.name === 'reality.prediction_resolved' &&
      entry.input?.predictionId === predictionId)) fail('PREDICTION_ALREADY_RESOLVED');
  const forecast = recorded[0];
  const outcomes = forecast.output?.outcomes;
  if (!Array.isArray(outcomes) || !outcomes.some(item => item.id === outcomeId)) fail('PREDICTION_OUTCOME_UNKNOWN');
  if (Date.parse(evidence.observedAt) < Date.parse(forecast.startedAt) ||
      Date.parse(evidence.observedAt) > Date.parse(forecast.output.expiresAt)) fail('PREDICTION_EVIDENCE_OUTSIDE_HORIZON');
  const probability = outcomes.find(item => item.id === outcomeId).probability;
  const predictedOutcomeId = [...outcomes].sort((a, b) => b.probability - a.probability || a.id.localeCompare(b.id))[0].id;
  const correct = predictedOutcomeId === outcomeId;
  const brierScore = outcomes.reduce((sum, item) =>
    sum + (item.probability - (item.id === outcomeId ? 1 : 0)) ** 2, 0);
  const logLoss = -Math.log(Math.max(probability, Number.EPSILON));
  const receipt = await journal.append({
    kind: 'prediction', name: 'reality.prediction_resolved', status: 'completed',
    input: { predictionId, predictionReceiptHash: forecast.hash },
    output: {
      outcomeId, predictedOutcomeId, correct, probabilityAssigned: probability, brierScore, logLoss,
      evidence: { kind: 'observed', ref: evidence.ref, digest: evidence.digest, observedAt: evidence.observedAt }
    },
    startedAt: evidence.observedAt, finishedAt: evidence.observedAt
  });
  return Object.freeze({
    status: 'resolved', predictionId, outcomeId, predictedOutcomeId, correct, probabilityAssigned: probability,
    brierScore, logLoss, journalReceipt: { id: receipt.id, hash: receipt.hash }
  });
}

function buildConfidenceProfile(rows) {
  const bins = Array.from({ length: 10 }, (_, index) => ({
    lower: index / 10, upper: (index + 1) / 10, count: 0, confidenceTotal: 0, correct: 0
  }));
  for (const row of rows) {
    const index = Math.min(9, Math.floor(row.confidence * 10));
    const bin = bins[index];
    bin.count++;
    bin.confidenceTotal += row.confidence;
    if (row.correct) bin.correct++;
  }
  const populated = bins.filter(bin => bin.count > 0).map(bin => Object.freeze({
    lower: bin.lower, upper: bin.upper, count: bin.count,
    meanConfidence: bin.confidenceTotal / bin.count,
    accuracy: bin.correct / bin.count
  }));
  const sufficientlyPopulated = rows.length >= 20 && populated.every(bin => bin.count >= 5);
  const expectedCalibrationError = sufficientlyPopulated
    ? populated.reduce((sum, bin) => sum + bin.count / rows.length *
      Math.abs(bin.meanConfidence - bin.accuracy), 0)
    : null;
  return Object.freeze({
    bins: Object.freeze(populated),
    expectedCalibrationError,
    status: expectedCalibrationError === null ? 'insufficient_sample' : 'diagnostic_available',
    minimumBinCount: 5,
    minimumTotalCount: 20
  });
}

/**
 * Summarize forecast accuracy and confidence reliability. This is a diagnostic
 * self-model only: it never changes policy, memory, strategy or action authority.
 */
export async function summarizePredictionCalibration({ journal, projectId = null } = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) fail('PREDICTION_JOURNAL_REQUIRED');
  if (!await journal.verify()) fail('PREDICTION_JOURNAL_INTEGRITY_INVALID');
  const forecastEntries = journal.entries.filter(entry =>
    entry.name === 'reality.prediction_recorded' &&
    (!projectId || entry.input?.projectId === projectId));
  const forecasts = new Map();
  for (const entry of forecastEntries) {
    const id = entry.input?.predictionId;
    if (!validText(id, 120) || forecasts.has(id)) fail('PREDICTION_RECORD_AMBIGUOUS');
    if (!Array.isArray(entry.output?.outcomes) ||
        !isDigest(entry.input?.predictionDigest) ||
        predictionDigest({
          schema: PREDICTION_SCHEMA, id, projectId: entry.input.projectId,
          proposition: entry.output.proposition, outcomes: entry.output.outcomes,
          contextDigest: entry.output.contextDigest, createdAt: entry.startedAt,
          expiresAt: entry.output.expiresAt
        }) !== entry.input.predictionDigest) fail('PREDICTION_RECORD_DIGEST_MISMATCH');
    forecasts.set(id, entry);
  }
  const resolutions = new Map();
  for (const entry of journal.entries.filter(item => item.name === 'reality.prediction_resolved' &&
      forecasts.has(item.input?.predictionId))) {
    const id = entry.input.predictionId;
    if (resolutions.has(id)) fail('PREDICTION_RESOLUTION_AMBIGUOUS');
    resolutions.set(id, entry);
  }
  const rows = [...resolutions.entries()].flatMap(([id, entry]) => {
    const forecast = forecasts.get(id);
    const outcomes = forecast.output.outcomes;
    const outcomeId = entry.output?.outcomeId;
    const observed = entry.output?.evidence;
    if (entry.input?.predictionReceiptHash !== forecast.hash) fail('PREDICTION_RESOLUTION_RECEIPT_MISMATCH');
    if (!Array.isArray(outcomes) || !outcomes.some(item => item.id === outcomeId) ||
        observed?.kind !== 'observed' || !validText(observed.ref, 240) ||
        !isDigest(observed.digest) || !Number.isFinite(Date.parse(observed.observedAt)) ||
        Date.parse(observed.observedAt) < Date.parse(forecast.startedAt) ||
        Date.parse(observed.observedAt) > Date.parse(forecast.output.expiresAt)) {
      fail('PREDICTION_RESOLUTION_EVIDENCE_INVALID');
    }
    const top = [...outcomes].sort((a, b) => b.probability - a.probability || a.id.localeCompare(b.id))[0];
    const assigned = outcomes.find(item => item.id === outcomeId).probability;
    const brierScore = outcomes.reduce((sum, item) =>
      sum + (item.probability - (item.id === outcomeId ? 1 : 0)) ** 2, 0);
    return [{
      confidence: top.probability,
      correct: top.id === outcomeId,
      brierScore,
      logLoss: -Math.log(Math.max(assigned, Number.EPSILON))
    }];
  });
  const scores = rows.map(row => row.brierScore).filter(Number.isFinite);
  const meanBrierScore = scores.length
    ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
  const meanLogLoss = rows.length
    ? rows.reduce((sum, row) => sum + row.logLoss, 0) / rows.length : null;
  const hitRate = rows.length
    ? rows.filter(row => row.correct).length / rows.length : null;
  const confidenceProfile = buildConfidenceProfile(rows);
  return Object.freeze({
    status: rows.length >= 20 ? 'sample_available' : 'insufficient_sample',
    recorded: forecasts.size, resolved: rows.length, pending: Math.max(0, forecasts.size - rows.length),
    meanBrierScore, meanLogLoss, hitRate,
    confidenceProfile,
    calibrationClaim: false,
    note: 'Descriptive scoring only; confidence diagnostics never update policy, memory, strategy, or action authority.'
  });
}


/**
 * Build a contingency brief from an unresolved, journaled forecast.
 * Outcome-to-preparation mappings are supplied explicitly by the caller.
 * This ranks possible preparations; it never runs them or treats a forecast as fact.
 */
export async function derivePredictionPreparation({ journal, predictionId, preparations, nowMs = Date.now() } = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) {
    fail('PREDICTION_JOURNAL_REQUIRED');
  }
  if (!await journal.verify()) fail('PREDICTION_JOURNAL_INTEGRITY_INVALID');
  if (!validText(predictionId, 120) || !Array.isArray(preparations) ||
      preparations.length < 1 || preparations.length > 8 ||
      !Number.isSafeInteger(nowMs) || nowMs < 1) fail('PREDICTION_PREPARATION_INPUT_INVALID');
  const records = journal.entries.filter(entry => entry.name === 'reality.prediction_recorded' &&
    entry.input?.predictionId === predictionId);
  if (records.length !== 1) fail(records.length ? 'PREDICTION_ID_AMBIGUOUS' : 'PREDICTION_NOT_FOUND');
  const forecast = records[0];
  const outcomes = forecast.output?.outcomes;
  if (!Array.isArray(outcomes) || !Number.isFinite(Date.parse(forecast.output?.expiresAt ?? ''))) {
    fail('PREDICTION_RECORD_INVALID');
  }
  if (journal.entries.some(entry => entry.name === 'reality.prediction_resolved' &&
      entry.input?.predictionId === predictionId)) fail('PREDICTION_ALREADY_RESOLVED');
  if (nowMs >= Date.parse(forecast.output.expiresAt)) {
    return Object.freeze({
      schema: 'nyaninja/prediction-preparation/v1', predictionId,
      status: 'expired', forecastDigest: forecast.input.predictionDigest,
      contingencies: [], execution: 'not_performed', authority: 'advisory_only'
    });
  }
  const byOutcome = new Map();
  for (const item of preparations) {
    if (!isRecord(item) || !validText(item.outcomeId, 80) || byOutcome.has(item.outcomeId) ||
        !outcomes.some(outcome => outcome.id === item.outcomeId) ||
        !Array.isArray(item.steps) || item.steps.length < 1 || item.steps.length > 5 ||
        item.steps.some(step => !validText(step, 240))) fail('PREDICTION_PREPARATION_MAPPING_INVALID');
    byOutcome.set(item.outcomeId, item.steps.map(step => step.trim()));
  }
  const contingencies = [...outcomes]
    .sort((a, b) => b.probability - a.probability || a.id.localeCompare(b.id))
    .map(outcome => Object.freeze({
      outcomeId: outcome.id,
      probability: outcome.probability,
      preparation: Object.freeze(byOutcome.get(outcome.id) ?? []),
      mapped: byOutcome.has(outcome.id)
    }));
  return Object.freeze({
    schema: 'nyaninja/prediction-preparation/v1',
    predictionId,
    status: 'prepared',
    proposition: forecast.output.proposition,
    forecastDigest: forecast.input.predictionDigest,
    expiresAt: forecast.output.expiresAt,
    contingencies: Object.freeze(contingencies),
    unresolvedOutcomes: contingencies.filter(item => !item.mapped).map(item => item.outcomeId),
    execution: 'not_performed',
    authority: 'advisory_only',
    caveat: 'Probabilities are forecasts, not facts. Preparation mappings are explicit and no step is executed.'
  });
}
