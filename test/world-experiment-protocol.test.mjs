import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runWorldExperiment,
  verifyWorldExperiment
} from '../src/reality/world-experiment-protocol.mjs';

const fixture = () => ({
  experimentId: 'forest-balance-v1',
  metric: 'boss_health_remaining',
  maxTicks: 24,
  baseline: { strategy: 'rush', ignitionRule: 'legacy' },
  candidates: [
    { id: 'guard-single-use', config: { strategy: 'guard', ignitionRule: 'single-use' } },
    { id: 'sidestep-edge', config: { strategy: 'sidestep', ignitionRule: 'edge-triggered' } }
  ],
  scenarios: [
    { id: 'rapid-ignite', actions: [{ type: 'ignite' }, { type: 'ignite' }, { type: 'ignite' }, { type: 'strike' }] },
    { id: 'cooldown-attack', actions: [{ type: 'ignite' }, { type: 'wait' }, { type: 'wait' }, { type: 'ignite' }, { type: 'strike' }] }
  ],
  discoverySeeds: [11, 12, 13],
  holdoutSeeds: [101, 102]
});

test('world experiment runs matched, reproducible baseline and candidate arms on disjoint holdouts', () => {
  const result = runWorldExperiment(fixture());
  assert.equal(result.schema, 'nyaninja/world-experiment/v1');
  assert.equal(result.status, 'observed');
  assert.equal(result.admission, 'simulation_evidence_only');
  assert.equal(result.causalLesson, 'not_admitted');
  assert.equal(result.arms.length, 20);
  assert.equal(result.arms.every(row => row.reproducible), true);
  assert.equal(result.arms.every(row => row.baseline.seed === row.treatment.seed), true);
  assert.equal(result.arms.every(row => row.baseline.actions === row.treatment.actions), false);
  assert.equal(result.candidatesSummary.length, 2);
  assert.equal(verifyWorldExperiment(result), true);
});

test('world experiment verifier rejects changed metrics and changed evidence digests', () => {
  const result = runWorldExperiment(fixture());
  const changedMetric = structuredClone(result);
  changedMetric.arms[0].treatment.metric += 1;
  assert.equal(verifyWorldExperiment(changedMetric), false);

  const changedDelta = structuredClone(result);
  changedDelta.arms[0].delta += 1;
  assert.equal(verifyWorldExperiment(changedDelta), false);
});

test('world experiment refuses seed leakage, invalid actions and unbounded plans', () => {
  const overlap = fixture();
  overlap.holdoutSeeds[0] = overlap.discoverySeeds[0];
  assert.throws(() => runWorldExperiment(overlap), /WORLD_EXPERIMENT_SEED_SPLIT_INVALID/);

  const badAction = fixture();
  badAction.scenarios[0].actions[0] = { type: 'teleport' };
  assert.throws(() => runWorldExperiment(badAction), /WORLD_EXPERIMENT_ACTION_INVALID/);

  const tooMany = fixture();
  tooMany.scenarios = Array.from({ length: 13 }, (_, index) => ({
    id: 'scenario-' + index, actions: [{ type: 'wait' }]
  }));
  assert.throws(() => runWorldExperiment(tooMany), /WORLD_EXPERIMENT_INPUT_INVALID/);
});

test('world experiment refuses unchanged candidates and duplicate identities', () => {
  const unchanged = fixture();
  unchanged.candidates[0].config = { ...unchanged.baseline };
  assert.throws(() => runWorldExperiment(unchanged), /WORLD_EXPERIMENT_CANDIDATE_DUPLICATE_OR_UNCHANGED/);

  const duplicate = fixture();
  duplicate.discoverySeeds = [11, 11, 13];
  assert.throws(() => runWorldExperiment(duplicate), /WORLD_EXPERIMENT_SEED_SPLIT_INVALID/);
});
