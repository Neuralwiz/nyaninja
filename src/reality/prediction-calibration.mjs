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
  const receipt = await journal.append({
    kind: 'prediction', name: 'reality.prediction_resolved', status: 'completed',
    input: { predictionId, predictionReceiptHash: forecast.hash },
    output: {
      outcomeId, predictedOutcomeId, correct, probabilityAssigned: probability, brierScore,
      evidence: { kind: 'observed', ref: evidence.ref, digest: evidence.digest, observedAt: evidence.observedAt }
    },
    startedAt: evidence.observedAt, finishedAt: evidence.observedAt
  });
  return Object.freeze({
    status: 'resolved', predictionId, outcomeId, predictedOutcomeId, correct, probabilityAssigned: probability,
    brierScore, journalReceipt: { id: receipt.id, hash: receipt.hash }
  });
}

/** Summarize resolved forecasts only; no calibration claim is made for small samples. */
export async function summarizePredictionCalibration({ journal, projectId = null } = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) fail('PREDICTION_JOURNAL_REQUIRED');
  if (!await journal.verify()) fail('PREDICTION_JOURNAL_INTEGRITY_INVALID');
  const forecasts = new Map(journal.entries
    .filter(entry => entry.name === 'reality.prediction_recorded' &&
      (!projectId || entry.input?.projectId === projectId))
    .map(entry => [entry.input.predictionId, entry]));
  const resolved = journal.entries.filter(entry => entry.name === 'reality.prediction_resolved' &&
    forecasts.has(entry.input?.predictionId));
  const scores = resolved.map(entry => entry.output.brierScore).filter(Number.isFinite);
  const meanBrierScore = scores.length
    ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
  const hitRate = resolved.length
    ? resolved.filter(entry => entry.output.correct === true).length / resolved.length : null;
  return Object.freeze({
    status: scores.length >= 20 ? 'sample_available' : 'insufficient_sample',
    recorded: forecasts.size, resolved: scores.length, pending: forecasts.size - scores.length,
    meanBrierScore, hitRate, calibrationClaim: false,
    note: 'Descriptive scoring only; no automatic policy, memory, or confidence update.'
  });
}
