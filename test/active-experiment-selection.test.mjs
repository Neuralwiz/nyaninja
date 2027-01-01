import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyResearchDecisionValue, evaluateResearchDecisionValue, selectActiveResearchExperiment, verifyActiveResearchSelection, updateActiveResearchPosterior, verifyActiveResearchPosterior } from '../src/reality/active-experiment-selection.mjs';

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

test('conditional posterior feeds the next selection and retains evidence identity', () => {
  const selection = selectActiveResearchExperiment({prior, experiments:[weak]});
  const updated = updateActiveResearchPosterior({selection,outcomeId:'outcome_a',evidenceDigest:'a'.repeat(64)});
  assert.deepEqual(updated.posterior,[{hypothesisId:'hypothesis_a',probability:0.6},{hypothesisId:'hypothesis_b',probability:0.4}]);
  assert.equal(updated.selectionSha256,selection.selectionSha256);
  assert.equal(updated.evidenceAuthentication,'caller_required');
  assert.equal(verifyActiveResearchSelection(selectActiveResearchExperiment({prior:updated.posterior,experiments:[perfect]})),true);
  assert.throws(()=>updateActiveResearchPosterior({selection,outcomeId:'unknown',evidenceDigest:'a'.repeat(64)}),/OUTCOME_UNKNOWN/);
  assert.throws(()=>updateActiveResearchPosterior({selection,outcomeId:'outcome_a',evidenceDigest:'fake'}),/BINDING_INVALID/);
});
test('impossible observed outcome requires model revision instead of invented probabilities',()=>{
  const experiment = { ...perfect, outcomes: [...perfect.outcomes, { id: 'impossible_outcome', likelihoods: prior.map(item => ({ hypothesisId: item.hypothesisId, probability: 0 })) }] };
  const selection = selectActiveResearchExperiment({ prior, experiments: [experiment] });
  assert.equal(selection.status, 'selected');
  assert.throws(() => updateActiveResearchPosterior({ selection, outcomeId: 'impossible_outcome', evidenceDigest: 'b'.repeat(64) }), /MODEL_CONTRADICTION/);
  const certain = selectActiveResearchExperiment({ prior: [{ hypothesisId: 'hypothesis_a', probability: 1 }, { hypothesisId: 'hypothesis_b', probability: 0 }], experiments: [perfect] });
  assert.equal(certain.status, 'no_information_gain');
});


test('does not select affordable experiments that cannot reduce uncertainty', () => {
  const uninformative = { ...weak, outcomes: weak.outcomes.map(outcome => ({ ...outcome, likelihoods: outcome.likelihoods.map(item => ({ ...item, probability: 0.5 })) })) };
  const selection = selectActiveResearchExperiment({ prior, experiments: [uninformative, perfect], maxCostUnits: 0 });
  assert.equal(selection.status, 'no_information_gain');
  assert.equal(selection.selectedExperimentId, null);
  assert.equal(verifyActiveResearchSelection(selection), true);
});


test('posterior replay detects changed evidence, outcome and probability', () => {
  const selection = selectActiveResearchExperiment({ prior, experiments: [weak] });
  const receipt = updateActiveResearchPosterior({ selection, outcomeId: 'outcome_a', evidenceDigest: 'a'.repeat(64) });
  assert.equal(verifyActiveResearchPosterior(receipt, selection), true);
  assert.equal(verifyActiveResearchPosterior({ ...receipt, evidenceDigest: 'b'.repeat(64) }, selection), false);
  assert.equal(verifyActiveResearchPosterior({ ...receipt, outcomeId: 'outcome_b' }, selection), false);
  assert.equal(verifyActiveResearchPosterior({ ...receipt, posterior: prior }, selection), false);
  assert.equal(verifyActiveResearchPosterior(receipt, selectActiveResearchExperiment({ prior, experiments: [perfect] })), false);
});

test('decision value distinguishes information from actionable improvement', () => {
  const actions = [
    { id: 'action_a', utilities: { hypothesis_a: 1, hypothesis_b: 0 } },
    { id: 'action_b', utilities: { hypothesis_a: 0, hypothesis_b: 1 } }
  ];
  const selection = selectActiveResearchExperiment({ prior, experiments: [weak, perfect] });
  const result = evaluateResearchDecisionValue({ selection, actions });
  assert.equal(result.selectedExperimentId, 'perfect_test');
  assert.equal(result.ranked[0].decisionGain, 0.5);
  assert.equal(result.changesAuthorized, false);
  const dominant = [{ id: 'action_a', utilities: { hypothesis_a: 2, hypothesis_b: 2 } }, actions[1]];
  assert.equal(evaluateResearchDecisionValue({ selection, actions: dominant }).selectedExperimentId, null);
  const bounded = selectActiveResearchExperiment({ prior, experiments: [weak, perfect], maxCostUnits: 0 });
  assert.equal(evaluateResearchDecisionValue({ selection: bounded, actions }).selectedExperimentId, 'weak_test');
  assert.throws(() => evaluateResearchDecisionValue({ selection, actions: [actions[0], actions[0]] }), /DECISION_INVALID/);
  assert.throws(() => evaluateResearchDecisionValue({ selection: { ...selection, maxCostUnits: 0 }, actions }), /DECISION_INVALID/);
});

test('decision receipt survives serialization and rejects altered evidence or utility', () => {
  const selection = selectActiveResearchExperiment({ prior, experiments: [weak, perfect] });
  const actions = [
    { id: 'action_a', utilities: { hypothesis_a: 1, hypothesis_b: 0 } },
    { id: 'action_b', utilities: { hypothesis_a: 0, hypothesis_b: 1 } }
  ];
  const receipt = evaluateResearchDecisionValue({ selection, actions });
  actions[0].utilities.hypothesis_a = 99;
  assert.equal(receipt.actions[0].utilities.hypothesis_a, 1);
  assert.equal(verifyResearchDecisionValue(JSON.parse(JSON.stringify(receipt)), selection), true);
  assert.equal(verifyResearchDecisionValue({ ...receipt, changesAuthorized: true }, selection), false);
  assert.equal(verifyResearchDecisionValue({ ...receipt, actions }, selection), false);
  assert.equal(verifyResearchDecisionValue(receipt, selectActiveResearchExperiment({ prior, experiments: [weak] })), false);
});
