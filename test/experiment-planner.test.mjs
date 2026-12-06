import test from 'node:test';
import assert from 'node:assert/strict';
import { selectRepairExperiment } from '../src/repair/experiment-planner.mjs';

const hypothesis = (id, kind, risk, expectedIfTrue, expectedIfFalse, supportingSignals = []) => ({
  id, supportingSignals, contradictorySignals: [],
  discriminatingExperiment: { kind, risk, action: 'Run a fixed diagnostic.', expectedIfTrue, expectedIfFalse }
});

test('planner deterministically prefers falsifiable read-only diagnostics over bounded execution', () => {
  const hypotheses = [
    hypothesis('timeout-cause', 'bounded_reproduction', 'bounded_execution', 'Timeout repeats.', 'Both runs complete.'),
    hypothesis('evaluator-cause', 'verify_evaluator_binding', 'read_only', 'Digest differs.', 'Digests match.')
  ];
  const first = selectRepairExperiment({ hypotheses });
  const second = selectRepairExperiment({ hypotheses: [...hypotheses].reverse() });
  assert.equal(first.status, 'selected');
  assert.equal(first.selected.kind, 'verify_evaluator_binding');
  assert.deepEqual(first, second);
  assert.equal(first.selected.falsifiable, true);
  assert.equal(first.selected.executionStatus, 'planned_not_run');
  assert.equal(first.selected.executionReason, 'AWAITING_TRUSTED_EXECUTOR_DISPATCH');
  assert.equal(first.ranking.length, 2);
});

test('planner never spends a higher-risk experiment when a falsifiable lower-risk probe exists', () => {
  const hypotheses = [
    { ...hypothesis('expensive', 'reproduce_external_failure', 'bounded_execution', 'Observed change.', 'No change.'), supportingSignals: ['A', 'B', 'C', 'D', 'E'] },
    hypothesis('safe', 'verify_evaluator_binding', 'read_only', 'Digest mismatch.', 'Digests match.')
  ];
  const result = selectRepairExperiment({ hypotheses });
  assert.equal(result.selected.kind, 'verify_evaluator_binding');
  assert.equal(result.ranking[0].risk, 'read_only');
});

test('planner skips already attempted experiment kinds and reports inconclusive when exhausted', () => {
  const hypotheses = [
    hypothesis('one', 'repeat_boundary_probe', 'read_only', 'A', 'B'),
    hypothesis('two', 'bounded_reproduction', 'bounded_execution', 'C', 'D')
  ];
  assert.equal(selectRepairExperiment({ hypotheses, attemptedKinds: ['repeat_boundary_probe'] }).selected.kind, 'bounded_reproduction');
  const exhausted = selectRepairExperiment({ hypotheses, attemptedKinds: ['repeat_boundary_probe', 'bounded_reproduction'] });
  assert.equal(exhausted.status, 'inconclusive');
  assert.equal(exhausted.reason, 'ALL_DIAGNOSTIC_EXPERIMENTS_ALREADY_ATTEMPTED');
  assert.equal(exhausted.selected, null);
});

test('planner refuses malformed or missing experiment definitions', () => {
  const result = selectRepairExperiment({ hypotheses: [
    { id: 'bad', discriminatingExperiment: { kind: '../shell', action: 'run arbitrary command' } },
    { id: 'missing' }
  ] });
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.reason, 'NO_VALID_FALSIFIABLE_EXPERIMENT');
  assert.equal(result.selected, null);
});

test('planner refuses to select experiments without distinct predicted outcomes', () => {
  const result = selectRepairExperiment({ hypotheses: [
    hypothesis('vague', 'repeatability_check', 'bounded_execution', 'The check may fail.', 'The check may fail.')
  ] });
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.reason, 'NO_VALID_FALSIFIABLE_EXPERIMENT');
  assert.equal(result.selected, null);
  assert.deepEqual(result.ranking, []);
});

test('planner rejects oversized or malformed experiment history', () => {
  assert.throws(() => selectRepairExperiment({ hypotheses: Array(13).fill({}) }), /REPAIR_EXPERIMENT_HYPOTHESES_INVALID/);
  assert.throws(() => selectRepairExperiment({ attemptedKinds: [1] }), /REPAIR_EXPERIMENT_HISTORY_INVALID/);
});
