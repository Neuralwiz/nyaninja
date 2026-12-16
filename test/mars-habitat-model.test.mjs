import test from 'node:test';
import assert from 'node:assert/strict';
import { runHabitatExperiment, verifyHabitatExperiment } from '../src/reality/mars-habitat-model.mjs';
import { createHabitatExperimentTool } from '../src/core/mission-habitat-experiment-tool.mjs';

const habitat = {
  crew: 4,
  power: { capacity: 240, initial: 160, dailyGeneration: 48 },
  water: { capacity: 300, initial: 180, dailyRecovery: 18, recoveryPower: 5, recoveryEfficiency: 0.8, dailyCrewUse: 2.5 },
  oxygen: { capacity: 180, initial: 120, dailyGeneration: 4.5, generationPower: 3, generationEfficiency: 0.9, dailyCrewUse: 0.8 },
  food: { capacity: 240, initial: 150, dailyProduction: 10, productionPower: 4, productionEfficiency: 0.8, dailyCrewUse: 1.8 },
  thermal: { powerDemand: 8, powerEfficiency: 0.95 }
};
const improved = {
  ...habitat,
  power: { ...habitat.power, dailyGeneration: 56 },
  water: { ...habitat.water, dailyRecovery: 20 },
  oxygen: { ...habitat.oxygen, dailyGeneration: 5.2 },
  food: { ...habitat.food, dailyProduction: 11 }
};
const scenarios = [
  { id: 'nominal', events: [] },
  { id: 'dust-season', events: [{ day: 12, type: 'dust', severity: 0.65 }, { day: 13, type: 'dust', severity: 0.8 }] },
  { id: 'water-loss', events: [{ day: 18, type: 'water_leak', severity: 0.3 }] },
  { id: 'oxygen-fault', events: [{ day: 25, type: 'oxygen_fault', severity: 0.5 }] },
  { id: 'food-fault', events: [{ day: 32, type: 'food_fault', severity: 0.4 }] }
];

test('habitat experiment is deterministic, matched and digest-verifiable', () => {
  const input = { baseline: habitat, candidates: [{ id: 'improved', config: improved }], scenarios, days: 60 };
  const first = runHabitatExperiment(input);
  const second = runHabitatExperiment(input);
  assert.deepEqual(first, second);
  assert.equal(verifyHabitatExperiment(first), true);
  assert.equal(first.arms.length, 2);
  assert.equal(first.arms[0].runs.length, scenarios.length);
  assert.equal(first.arms[1].runs.length, scenarios.length);
  assert.match(first.experimentSha256, /^[a-f0-9]{64}$/);
  assert.equal(first.admission, 'simulation_evidence_only');
});

test('tampered experiment and duplicate scenario identifiers are rejected', () => {
  const result = runHabitatExperiment({ baseline: habitat, candidates: [{ id: 'improved', config: improved }], scenarios, days: 30 });
  assert.equal(verifyHabitatExperiment({ ...result, days: 31 }), false);
  assert.throws(() => runHabitatExperiment({
    baseline: habitat, candidates: [{ id: 'improved', config: improved }],
    scenarios: [scenarios[0], scenarios[0]], days: 30
  }), /HABITAT_SCENARIO_ID_DUPLICATE/);
  assert.throws(() => runHabitatExperiment({
    baseline: habitat, candidates: [{ id: 'improved', config: improved }],
    scenarios: [{ id: 'bad', events: [{ day: 31, type: 'dust', severity: 0.5 }] }], days: 30
  }), /HABITAT_EVENT_INVALID/);
});

test('Mission adapter requires a journal emitter and records verified evidence', async () => {
  assert.throws(() => createHabitatExperimentTool(), /HABITAT_EXPERIMENT_EMITTER_REQUIRED/);
  const events = [];
  const tool = createHabitatExperimentTool({ emit: event => events.push(event) });
  const receipt = await tool.execute({ baseline: habitat, candidates: [{ id: 'improved', config: improved }], scenarios, days: 45 });
  assert.match(receipt.experimentSha256, /^[a-f0-9]{64}$/);
  assert.equal(events[0].type, 'mission.habitat_experiment_observed');
  assert.equal(events[0].experimentSha256, receipt.experimentSha256);
});
