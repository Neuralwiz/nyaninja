import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bayesianPosterior,
  runPerceptionExperiment,
  scorePerceptionTrials,
  verifyPerceptionExperiment
} from '../src/research/perception-lab.mjs';

const trials = [
  { id: 'ambiguous-neutral', hypotheses: ['cat', 'dog'], truth: 'cat', prior: { cat: 0.5, dog: 0.5 }, likelihood: { cat: 0.6, dog: 0.4 } },
  { id: 'prior-trap', hypotheses: ['cat', 'dog'], truth: 'dog', prior: { cat: 0.9, dog: 0.1 }, likelihood: { cat: 0.2, dog: 0.8 } },
  { id: 'reliable-evidence', hypotheses: ['left', 'right'], truth: 'right', prior: { left: 0.5, right: 0.5 }, likelihood: { left: 0.05, right: 0.95 } }
];

test('Bayesian observer normalizes posterior and exposes evidence surprise', () => {
  const result = bayesianPosterior({ prior: { a: 0.5, b: 0.5 }, likelihood: { a: 0.9, b: 0.1 } });
  assert.ok(Math.abs(result.posterior.a - 0.9) < 1e-12);
  assert.ok(Math.abs(result.posterior.a + result.posterior.b - 1) < 1e-12);
  assert.ok(result.predictionError > 0);
});

test('likelihoods retain their observation-model scale instead of being normalized as a distribution', () => {
  const result = bayesianPosterior({ prior: { a: 0.5, b: 0.5 }, likelihood: { a: 0.8, b: 0.4 } });
  assert.ok(Math.abs(result.evidence - 0.6) < 1e-12);
  assert.ok(Math.abs(result.posterior.a - (2 / 3)) < 1e-12);
});

test('deterministic experiment returns independently verifiable metrics', () => {
  const experiment = runPerceptionExperiment({ experimentId: 'p01-smoke', trials });
  assert.equal(experiment.status, 'observed');
  assert.equal(experiment.metrics.trialCount, 3);
  assert.equal(verifyPerceptionExperiment({ experiment, trials }).status, 'verified');
});

test('verifier rejects model-authored metric tampering', () => {
  const experiment = runPerceptionExperiment({ experimentId: 'p02-tamper', trials });
  const tampered = { ...experiment, metrics: { ...experiment.metrics, accuracy: 1 } };
  assert.deepEqual(verifyPerceptionExperiment({ experiment: tampered, trials }), { status: 'not_verified', reason: 'RECEIPT_METRICS_MISMATCH' });
});

test('verifier rejects altered posterior even when reported metrics are retained', () => {
  const experiment = runPerceptionExperiment({ experimentId: 'p03-posterior', trials });
  const predictions = experiment.predictions.map((item, index) => index ? item : { ...item, posterior: { cat: 0.01, dog: 0.99 } });
  const tampered = { ...experiment, predictions };
  assert.equal(verifyPerceptionExperiment({ experiment: tampered, trials }).status, 'not_verified');
});

test('input validation rejects malformed probability distributions and duplicate trial ids', () => {
  assert.throws(() => bayesianPosterior({ prior: { a: 0.2, b: 0.2 }, likelihood: { a: 0.5, b: 0.5 } }), /PERCEPTION_PRIOR_INVALID/);
  const duplicate = [trials[0], { ...trials[1], id: trials[0].id }];
  assert.throws(() => runPerceptionExperiment({ experimentId: 'bad-ids', trials: duplicate }), /PERCEPTION_TRIAL_ID_DUPLICATE/);
});

test('independent scoring refuses reordered predictions', () => {
  const experiment = runPerceptionExperiment({ experimentId: 'p04-order', trials });
  assert.throws(() => scorePerceptionTrials({ trials, predictions: [...experiment.predictions].reverse() }), /PERCEPTION_PREDICTION_ORDER_MISMATCH/);
});

test('confidently wrong outputs are measured as failures, not promoted as quality', () => {
  const wrong = [{ id: 'overconfident', hypotheses: ['x', 'y'], truth: 'y', prior: { x: 0.99, y: 0.01 }, likelihood: { x: 0.99, y: 0.01 } }];
  const experiment = runPerceptionExperiment({ experimentId: 'p05-overconfidence', trials: wrong });
  assert.equal(experiment.metrics.accuracy, 0);
  assert.equal(experiment.metrics.confidentWrongRate, 1);
});
