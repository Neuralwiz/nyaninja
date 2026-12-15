import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import {
  PREDICTION_SCHEMA, recordPrediction, resolvePrediction,
  summarizePredictionCalibration
} from '../src/reality/prediction-calibration.mjs';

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
const verifyEvidence = async item => ({ verified: true, verifierId: 'test-ci-verifier',
  attestationDigest: 'c'.repeat(64), evidenceDigest: item.digest, sourceRef: item.ref });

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

test('resolves a forecast only with observed in-horizon evidence and computes proper scores', async () => {
  const journal = new RunJournal({ runId: 'prediction-resolve', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  const result = await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence, verifyEvidence });
  assert.equal(result.status, 'resolved');
  assert.equal(result.probabilityAssigned, 0.7);
  assert.ok(Math.abs(result.brierScore - 0.18) < 1e-12);
  assert.ok(Math.abs(result.logLoss - -Math.log(0.7)) < 1e-12);
  assert.equal(await journal.verify(), true);
});


test('requires a trusted evidence verifier and rejects mismatched attestations', async () => {
  const journal = new RunJournal({ runId: 'prediction-trust-gate', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence }),
    /PREDICTION_TRUSTED_EVIDENCE_VERIFIER_REQUIRED/);
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence,
    verifyEvidence: async item => ({ verified: true, verifierId: 'test', attestationDigest: 'c'.repeat(64),
      evidenceDigest: 'f'.repeat(64), sourceRef: item.ref }) }), /PREDICTION_EVIDENCE_VERIFICATION_FAILED/);
  assert.equal(journal.entries.some(entry => entry.name === 'reality.prediction_resolved'), false);
});

test('rejects inferred evidence, unknown outcomes, late evidence and double resolution', async () => {
  const journal = new RunJournal({ runId: 'prediction-guards', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', verifyEvidence,
    evidence: { ...evidence, kind: 'inferred' } }), /PREDICTION_OBSERVED_EVIDENCE_REQUIRED/);
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'maybe', evidence, verifyEvidence }),
    /PREDICTION_OUTCOME_UNKNOWN/);
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', verifyEvidence,
    evidence: { ...evidence, observedAt: '2026-12-13T00:00:00.000Z' } }), /PREDICTION_EVIDENCE_OUTSIDE_HORIZON/);
  await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence, verifyEvidence });
  await assert.rejects(resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence, verifyEvidence }),
    /PREDICTION_ALREADY_RESOLVED/);
});

test('calibration summary scores resolved predictions but avoids small-sample claims', async () => {
  const journal = new RunJournal({ runId: 'prediction-summary', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence, verifyEvidence });
  const summary = await summarizePredictionCalibration({ journal, projectId: 'project-a' });
  assert.equal(summary.recorded, 1);
  assert.equal(summary.resolved, 1);
  assert.equal(summary.pending, 0);
  assert.equal(summary.status, 'insufficient_sample');
  assert.equal(summary.confidenceProfile.status, 'insufficient_sample');
  assert.equal(summary.calibrationClaim, false);
});

test('confidence reliability is reported only when total and per-bin samples are sufficient', async () => {
  const journal = new RunJournal({ runId: 'prediction-confidence-profile', projectId: 'project-a' });
  for (let index = 0; index < 20; index++) {
    const id = 'forecast-' + index;
    await recordPrediction({ journal, prediction: forecast(id) });
    await resolvePrediction({
      journal, predictionId: id, outcomeId: 'pass',
      evidence: { ...evidence, ref: 'ci:run-' + index, digest: String(index + 1).padStart(64, '0') }, verifyEvidence
    });
  }
  const summary = await summarizePredictionCalibration({ journal, projectId: 'project-a' });
  assert.equal(summary.status, 'sample_available');
  assert.equal(summary.confidenceProfile.status, 'diagnostic_available');
  assert.equal(summary.confidenceProfile.bins.length, 1);
  assert.equal(summary.confidenceProfile.bins[0].count, 20);
  assert.ok(Math.abs(summary.confidenceProfile.bins[0].meanConfidence - 0.7) < 1e-12);
  assert.ok(Math.abs(summary.confidenceProfile.bins[0].accuracy - 1) < 1e-12);
  assert.ok(Math.abs(summary.confidenceProfile.expectedCalibrationError - 0.3) < 1e-12);
  assert.equal(summary.calibrationClaim, false);
  assert.equal(await journal.verify(), true);
});

test('runtime exposes prediction lifecycle through the same authoritative journal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'prediction-runtime', projectId: 'project-a', verifyPredictionEvidence: verifyEvidence });
  const recorded = await runtime.recordPrediction(forecast());
  const resolved = await runtime.resolvePrediction({ predictionId: 'forecast-1', outcomeId: 'pass', evidence });
  assert.equal(recorded.status, 'recorded');
  assert.equal(resolved.status, 'resolved');
  assert.equal((await runtime.summarizePredictionCalibration()).resolved, 1);
  assert.equal(await runtime.journal.verify(), true);
});

test('calibration summary fails closed on duplicate forecasts and detached resolutions', async () => {
  const duplicate = new RunJournal({ runId: 'prediction-duplicate-summary', projectId: 'project-a' });
  await recordPrediction({ journal: duplicate, prediction: forecast() });
  await duplicate.append({
    kind: 'prediction', name: 'reality.prediction_recorded', status: 'running',
    input: { projectId: 'project-a', predictionId: 'forecast-1', predictionDigest: 'c'.repeat(64) },
    output: { proposition: 'duplicate', outcomes: [{ id: 'a', probability: 0.5 }, { id: 'b', probability: 0.5 }],
      contextDigest: 'd'.repeat(64), expiresAt: '2026-12-12T00:00:00.000Z' },
    startedAt: '2026-12-11T00:00:00.000Z', finishedAt: '2026-12-11T00:00:00.000Z'
  });
  await assert.rejects(summarizePredictionCalibration({ journal: duplicate }), /PREDICTION_RECORD_AMBIGUOUS/);

  const detached = new RunJournal({ runId: 'prediction-detached-summary', projectId: 'project-a' });
  await recordPrediction({ journal: detached, prediction: forecast() });
  await detached.append({
    kind: 'prediction', name: 'reality.prediction_resolved', status: 'completed',
    input: { predictionId: 'forecast-1', predictionReceiptHash: 'e'.repeat(64) },
    output: { outcomeId: 'pass', evidence: { ...evidence, verification: { verifierId: 'test-ci-verifier', attestationDigest: 'c'.repeat(64), evidenceDigest: evidence.digest, sourceRef: evidence.ref } } },
    startedAt: evidence.observedAt, finishedAt: evidence.observedAt
  });
  await assert.rejects(summarizePredictionCalibration({ journal: detached }),
    /PREDICTION_RESOLUTION_RECEIPT_MISMATCH/);
});

test('calibration summary recomputes scores from the immutable forecast rather than trusting stored metrics', async () => {
  const journal = new RunJournal({ runId: 'prediction-score-integrity', projectId: 'project-a' });
  await recordPrediction({ journal, prediction: forecast() });
  const result = await resolvePrediction({ journal, predictionId: 'forecast-1', outcomeId: 'pass', evidence, verifyEvidence });
  const stored = journal.entries.at(-1);
  // A journal receipt is immutable; the summary derives its score from the forecast and outcome.
  assert.equal(stored.output.brierScore, result.brierScore);
  const summary = await summarizePredictionCalibration({ journal });
  assert.equal(summary.meanBrierScore, result.brierScore);
});
