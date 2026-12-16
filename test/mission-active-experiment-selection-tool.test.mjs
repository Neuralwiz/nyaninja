import test from 'node:test';
import assert from 'node:assert/strict';
import { createActiveResearchSelectionTool } from '../src/core/mission-active-experiment-selection-tool.mjs';
import { planAutonomousResearch } from '../src/reality/autonomous-research-loop.mjs';

const prior = [
  { hypothesisId: 'hypothesis_a', probability: 0.5 },
  { hypothesisId: 'hypothesis_b', probability: 0.5 }
];
const experiments = [{
  id: 'discriminating_test', costUnits: 2, discriminates: ['hypothesis_a', 'hypothesis_b'], outcomes: [
    { id: 'outcome_a', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0.9 }, { hypothesisId: 'hypothesis_b', probability: 0.1 }] },
    { id: 'outcome_b', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0.1 }, { hypothesisId: 'hypothesis_b', probability: 0.9 }] }
  ]
}];
const plan = planAutonomousResearch({
  question: 'Which of two hypotheses better explains the synthetic observation?',
  hypotheses: [
    { id: 'hypothesis_a', claim: 'A explains the observation', rationale: 'Declared model A',
      predictions: ['A predicts outcome A'], falsifiers: ['Outcome B contradicts A'], evidenceRefs: [] },
    { id: 'hypothesis_b', claim: 'B explains the observation', rationale: 'Declared model B',
      predictions: ['B predicts outcome B'], falsifiers: ['Outcome A contradicts B'], evidenceRefs: [] }
  ],
  experiments: [{
    id: 'discriminating_test', question: 'Which outcome occurs?', discriminates: ['hypothesis_a', 'hypothesis_b'],
    method: 'Run the bounded synthetic comparison', requiredEvidence: [],
    acceptanceCriteria: [{ metric: 'score_a', operator: 'gte', threshold: 0.5, unit: 'ratio' }],
    falsification: 'A result below threshold falsifies the declared criterion',
    costUnits: 2, executionClass: 'offline'
  }],
  budget: { maxExperiments: 1, maxCostUnits: 3 }
});

test('Mission adapter emits a replay-verified selection bound to its research plan', async () => {
  const events = [];
  const tool = createActiveResearchSelectionTool({ emit: event => events.push(event) });
  assert.equal(tool.name, 'mission_active_experiment_select');
  assert.equal(tool.risk, 'read');
  const result = await tool.execute({ plan, prior, experiments, maxCostUnits: 3 });
  assert.equal(result.selection.selectedExperimentId, 'discriminating_test');
  assert.equal(result.researchPlanSha256, plan.receiptSha256);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'mission.active_experiment_selected');
  assert.equal(events[0].selectionSha256, result.selection.selectionSha256);
  assert.equal(events[0].researchPlanSha256, plan.receiptSha256);
});

test('Mission adapter rejects candidates that are not in the verified plan', async () => {
  const tool = createActiveResearchSelectionTool({ emit: () => {} });
  await assert.rejects(() => tool.execute({ plan, prior,
    experiments: [{ ...experiments[0], id: 'invented_candidate' }], maxCostUnits: 3 }),
  /ACTIVE_RESEARCH_PLAN_CANDIDATE_MISMATCH/);
});

test('Mission adapter rejects a prior that omits a plan hypothesis', async () => {
  const tool = createActiveResearchSelectionTool({ emit: () => {} });
  await assert.rejects(() => tool.execute({ plan, prior: [prior[0]],
    experiments, maxCostUnits: 3 }), /ACTIVE_RESEARCH_PLAN_HYPOTHESES_MISMATCH/);
});

test('Mission adapter rejects a budget larger than the plan budget', async () => {
  const tool = createActiveResearchSelectionTool({ emit: () => {} });
  await assert.rejects(() => tool.execute({ plan, prior, experiments, maxCostUnits: 4 }),
    /ACTIVE_RESEARCH_PLAN_BINDING_INVALID/);
});

test('Mission adapter requires its journal emitter', () => {
  assert.throws(() => createActiveResearchSelectionTool(), /ACTIVE_RESEARCH_SELECTION_EMITTER_REQUIRED/);
});
