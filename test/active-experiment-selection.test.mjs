import test from 'node:test';
import assert from 'node:assert/strict';
import { selectActiveResearchExperiment, verifyActiveResearchSelection } from '../src/reality/active-experiment-selection.mjs';

const prior = [
  { hypothesisId: 'hypothesis_a', probability: 0.5 },
  { hypothesisId: 'hypothesis_b', probability: 0.5 }
];
const perfect = { id: 'perfect_test', costUnits: 1, outcomes: [
  { id: 'outcome_a', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 1 }, { hypothesisId: 'hypothesis_b', probability: 0 }] },
  { id: 'outcome_b', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0 }, { hypothesisId: 'hypothesis_b', probability: 1 }] }
] };
const weak = { id: 'weak_test', costUnits: 0, outcomes: [
  { id: 'outcome_a', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0.6 }, { hypothesisId: 'hypothesis_b', probability: 0.4 }] },
  { id: 'outcome_b', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0.4 }, { hypothesisId: 'hypothesis_b', probability: 0.6 }] }
] };

test('selects the experiment with greatest cost-adjusted expected information gain', () => {
  const result = selectActiveResearchExperiment({ prior, experiments: [weak, perfect], maxCostUnits: 5 });
  assert.equal(result.selectedExperimentId, 'perfect_test');
  assert.ok(result.ranked[0].informationGainBits > result.ranked[1].informationGainBits);
  assert.ok(Math.abs(result.ranked[0].informationGainBits - 1) < 1e-9);
  assert.equal(verifyActiveResearchSelection(result), true);
});

test('excludes experiments outside the declared budget without hiding them', () => {
  const result = selectActiveResearchExperiment({ prior, experiments: [perfect, weak], maxCostUnits: 0 });
  assert.equal(result.selectedExperimentId, 'weak_test');
  assert.equal(result.ranked.find(item => item.id === 'perfect_test').admission, 'blocked_budget');
  assert.equal(result.status, 'selected');
});

test('returns blocked when no candidate is affordable', () => {
  const result = selectActiveResearchExperiment({ prior, experiments: [perfect], maxCostUnits: 0 });
  assert.equal(result.status, 'blocked_budget');
  assert.equal(result.selectedExperimentId, null);
});

test('rejects invalid prior and non-normalized likelihood models', () => {
  assert.throws(() => selectActiveResearchExperiment({ prior: [
    { hypothesisId: 'hypothesis_a', probability: 0.7 },
    { hypothesisId: 'hypothesis_b', probability: 0.7 }
  ], experiments: [perfect] }), /ACTIVE_RESEARCH_DISTRIBUTION_NOT_NORMALIZED/);
  const invalid = structuredClone(perfect);
  invalid.outcomes[0].likelihoods[0].probability = 0.8;
  assert.throws(() => selectActiveResearchExperiment({ prior, experiments: [invalid] }), /ACTIVE_RESEARCH_LIKELIHOOD_NOT_NORMALIZED/);
});

test('detects tampering and rejects duplicate experiment ids', () => {
  const result = selectActiveResearchExperiment({ prior, experiments: [perfect] });
  assert.equal(verifyActiveResearchSelection(result), true);
  assert.equal(verifyActiveResearchSelection({ ...result, selectedExperimentId: 'other' }), false);
  assert.throws(() => selectActiveResearchExperiment({ prior, experiments: [perfect, perfect] }), /ACTIVE_RESEARCH_EXPERIMENT_DUPLICATE/);
});
