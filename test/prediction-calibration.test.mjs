import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import {
  PREDICTION_SCHEMA, predictionDigest, recordPrediction, resolvePrediction,
  summarizePredictionCalibration
} from '../src/reality/prediction-calibration.mjs';

const d = value => predictionDigest({
  schema: PREDICTION_SCHEMA, id: 'digest-only', projectId: 'p',
  proposition: 'Will it happen?', outcomes: [{ id: 'yes', probability: 0.5 }, { id: 'no', probability: 0.5 }],
  contextDigest: 'a'.repeat(64), createdAt: '2026-12-11T00:00:00.000Z',
  expiresAt: '2026-12-12T00:00:00.000Z'
}) && (awaitlessHash(value));
function awaitlessHash(value) {
  return import('node:crypto').then(({ createHash }) => createHash('sha256').update(value).digest('hex'));
}
function forecast(id = 'forecast-1') {
  return {
    schema: PREDICTION_SCHEMA, id, projectId: 'project-a',
    proposition: 'The build will pass after the patch.',
    outcomes: [{ id: 'pass', probability: 0.7 }, { id: 'fail', probability: 0.3 }],
    contextDigest: 'a'.repeat(64),
    createdAt: '2026-12-11T00:00:00.000Z',
    expiresAt: '2026-12-12T00:00:00.000Z'
  };
}
const evidence = {
  kind: 'observed', ref: 'ci:run-42', digest: 'b'.repeat(64),
  observedAt: '2026-12-11T01:00:00.000Z'
};

test('records forecasts as forecasts, not facts, in the existing journal', async () => {
  const journal = new RunJournal({ runId: 'prediction-record', projectId: 'project-a' });
  const result = await recordPrediction({ journal, prediction: forecast() });
  assert.equal(result.status, 'recorded');
  assert.match(result.predictionDigest, /^[a-f0-9]{64}$/);
  assert.equal(journal.entries.at(-1).status, 'running');
  assert.equal(journal.entries.at(-1).name, 'reality.prediction_recorded');
  assert.equal(await journal.verify(), true);
});

test('rejects malformed probability distributions and duplicate prediction IDs', async () => {
  const journal = new RunJournal({ runId: 'prediction-invalid', projectId: 'project-a' });
  await assert.rejects(recordPrediction({ journal, prediction: {
    ...forecast(), outcomes: [{ id: 'pass', probability: 0.8 }, { id: 'fail', probability: 0.3 }]
  } }), /PREDICTION_PROBABILITIES_MUST_SUM_TO_ONE/);
  await recordPrediction({ journal, prediction: forecast() });
  await assert.rejects(recordPrediction({ journal, prediction: forecast() }), /PREDICTION_ID_DUPLICATE/);
});

test('resolves a forecast only with observed in-horizon evidence and computes Brier score', async () => {
  const journal = new RunJournal({ runId: 'prediction-resolve', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  const result = await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence });
  assert.equal(result.status, 'resolved');
  assert.equal(result.probabilityAssigned, 0.7);
  assert.ok(Math.abs(result.brierScore - 0.18) < 1e-12);
  assert.equal(await journal.verify(), true);
});

test('rejects inferred evidence, unknown outcomes, late evidence and double resolution', async () => {
  const journal = new RunJournal({ runId: 'prediction-guards', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass',
    evidence: { ...evidence, kind: 'inferred' } }), /PREDICTION_OBSERVED_EVIDENCE_REQUIRED/);
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'maybe', evidence }),
    /PREDICTION_OUTCOME_UNKNOWN/);
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass',
    evidence: { ...evidence, observedAt: '2026-12-13T00:00:00.000Z' } }), /PREDICTION_EVIDENCE_OUTSIDE_HORIZON/);
  await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence });
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence }),
    /PREDICTION_ALREADY_RESOLVED/);
});

test('calibration summary scores resolved predictions but avoids small-sample claims', async () => {
  const journal = new RunJournal({ runId: 'prediction-summary', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence });
  const summary = await summarizePredictionCalibration({ journal, projectId: 'project-a' });
  assert.equal(summary.recorded, 1);
  assert.equal(summary.resolved, 1);
  assert.equal(summary.pending, 0);
  assert.equal(summary.status, 'insufficient_sample');
  assert.equal(summary.calibrationClaim, false);
});

test('runtime exposes prediction lifecycle through the same authoritative journal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'prediction-runtime', projectId: 'project-a' });
  const recorded = await runtime.recordPrediction(forecast());
  const resolved = await runtime.resolvePrediction({ predictionId: 'forecast-1', outcomeId: 'pass', evidence });
  assert.equal(recorded.status, 'recorded');
  assert.equal(resolved.status, 'resolved');
  assert.equal((await runtime.summarizePredictionCalibration()).resolved, 1);
  assert.equal(await runtime.journal.verify(), true);
});
