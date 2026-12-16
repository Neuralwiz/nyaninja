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
const discoveryScenarios = [
  { id: 'nominal', events: [] },
  { id: 'dust-season', events: [{ day: 12, type: 'dust', severity: 0.65 }, { day: 13, type: 'dust', severity: 0.8 }] },
  { id: 'water-loss', events: [{ day: 18, type: 'water_leak', severity: 0.3 }] },
  { id: 'oxygen-fault', events: [{ day: 25, type: 'oxygen_fault', severity: 0.5 }] },
  { id: 'food-fault', events: [{ day: 32, type: 'food_fault', severity: 0.4 }] },
  { id: 'thermal-fault', events: [{ day: 40, type: 'thermal_fault', severity: 0.45 }] }
];
const holdoutScenarios = [
  { id: 'holdout-nominal', events: [] },
  { id: 'holdout-dust', events: [{ day: 15, type: 'dust', severity: 0.75 }] },
  { id: 'holdout-combined', events: [{ day: 22, type: 'water_leak', severity: 0.2 }, { day: 23, type: 'oxygen_fault', severity: 0.25 }] }
];

test('habitat experiment is deterministic, matched and digest-verifiable', () => {
  const input = { baseline: habitat, candidates: [{ id: 'improved', config: improved }], discoveryScenarios, holdoutScenarios, days: 60 };
  const first = runHabitatExperiment(input);
  const second = runHabitatExperiment(input);
  assert.deepEqual(first, second);
  assert.equal(verifyHabitatExperiment(first), true);
  assert.equal(first.discovery.length, 2);
  assert.equal(first.holdout.length, 2);
  assert.equal(first.discovery[0].runs.length, discoveryScenarios.length);
  assert.equal(first.holdout[0].runs.length, holdoutScenarios.length);
  assert.equal(first.holdout[0].id, 'baseline');
  assert.equal(first.holdout[1].id, first.selection.selectedCandidateId);
  assert.match(first.experimentSha256, /^[a-f0-9]{64}$/);
  assert.equal(first.admission, 'simulation_evidence_only');
});

test('tampered experiment and duplicate scenario identifiers are rejected', () => {
  const result = runHabitatExperiment({ baseline: habitat, candidates: [{ id: 'improved', config: improved }], discoveryScenarios, holdoutScenarios, days: 30 });
  assert.equal(verifyHabitatExperiment({ ...result, days: 31 }), false);
  assert.throws(() => runHabitatExperiment({
    baseline: habitat, candidates: [{ id: 'improved', config: improved }],
    discoveryScenarios: [discoveryScenarios[0], discoveryScenarios[0]], holdoutScenarios, days: 60
  }), /HABITAT_SCENARIO_LEAKAGE/);
  assert.throws(() => runHabitatExperiment({
    baseline: habitat, candidates: [{ id: 'improved', config: improved }],
    discoveryScenarios: [{ id: 'bad', events: [{ day: 31, type: 'dust', severity: 0.5 }] }, { id: 'other', events: [] }], holdoutScenarios, days: 30
  }), /HABITAT_EVENT_INVALID/);
});

test('Mission adapter requires a journal emitter and records verified evidence', async () => {
  assert.throws(() => createHabitatExperimentTool(), /HABITAT_EXPERIMENT_EMITTER_REQUIRED/);
  const events = [];
  const tool = createHabitatExperimentTool({ emit: event => events.push(event) });
  const receipt = await tool.execute({ baseline: habitat, candidates: [{ id: 'improved', config: improved }], discoveryScenarios, holdoutScenarios, days: 45 });
  assert.match(receipt.experimentSha256, /^[a-f0-9]{64}$/);
  assert.equal(events[0].type, 'mission.habitat_experiment_observed');
  assert.equal(events[0].experimentSha256, receipt.experimentSha256);
});

test('habitat v2 combines independent same-day faults and canonicalizes event order', () => {
  const compound = {
    id: 'compound-fault-day',
    events: [
      { day: 12, type: 'dust', severity: 0.5 },
      { day: 12, type: 'water_leak', severity: 0.25 },
      { day: 12, type: 'oxygen_fault', severity: 0.4 }
    ]
  };
  const input = {
    baseline: habitat,
    candidates: [{ id: 'improved', config: improved }],
    discoveryScenarios: [discoveryScenarios[0], compound],
    holdoutScenarios,
    days: 30
  };
  const first = runHabitatExperiment(input);
  const reordered = runHabitatExperiment({
    ...input,
    discoveryScenarios: [discoveryScenarios[0], { ...compound, events: [...compound.events].reverse() }]
  });
  assert.equal(first.model, 'nyaninja/reality/mars-habitat/v2');
  assert.equal(first.protocol, 'discovery-selection-sealed-holdout/v2');
  assert.deepEqual(first, reordered, 'same-day event order must not change the result');
  assert.equal(verifyHabitatExperiment(first), true);
  assert.throws(() => runHabitatExperiment({
    ...input,
    discoveryScenarios: [discoveryScenarios[0], {
      id: 'duplicate-fault-kind',
      events: [
        { day: 12, type: 'dust', severity: 0.2 },
        { day: 12, type: 'dust', severity: 0.8 }
      ]
    }]
  }), /HABITAT_EVENT_INVALID/);
});
