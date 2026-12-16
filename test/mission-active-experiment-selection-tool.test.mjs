import test from 'node:test';
import assert from 'node:assert/strict';
import { createActiveResearchSelectionTool } from '../src/core/mission-active-experiment-selection-tool.mjs';

const prior = [
  { hypothesisId: 'hypothesis_a', probability: 0.5 },
  { hypothesisId: 'hypothesis_b', probability: 0.5 }
];
const experiments = [{
  id: 'discriminating_test', costUnits: 2, outcomes: [
    { id: 'outcome_a', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0.9 }, { hypothesisId: 'hypothesis_b', probability: 0.1 }] },
    { id: 'outcome_b', likelihoods: [{ hypothesisId: 'hypothesis_a', probability: 0.1 }, { hypothesisId: 'hypothesis_b', probability: 0.9 }] }
  ]
}];

test('Mission adapter emits a replay-verified selection receipt', async () => {
  const events = [];
  const tool = createActiveResearchSelectionTool({ emit: event => events.push(event) });
  assert.equal(tool.name, 'mission_active_experiment_select');
  assert.equal(tool.risk, 'read');
  const result = await tool.execute({ prior, experiments, maxCostUnits: 3 });
  assert.equal(result.selectedExperimentId, 'discriminating_test');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'mission.active_experiment_selected');
  assert.equal(events[0].selectionSha256, result.selectionSha256);
});

test('Mission adapter requires its journal emitter', () => {
  assert.throws(() => createActiveResearchSelectionTool(), /ACTIVE_RESEARCH_SELECTION_EMITTER_REQUIRED/);
});
