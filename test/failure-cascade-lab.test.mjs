import test from 'node:test';
import assert from 'node:assert/strict';
import { runFailureCascadeExperiment, verifyFailureCascadeExperiment } from '../src/reality/failure-cascade-lab.mjs';
import { createFailureCascadeTool } from '../src/core/mission-failure-cascade-tool.mjs';

const config = {
  components: [
    { id: 'power_bus', criticality: 5, repairHours: 8, diagnosisDays: 1, sparePartId: 'controller' },
    { id: 'water_loop', criticality: 5, repairHours: 6, diagnosisDays: 0, sparePartId: 'pump' },
    { id: 'greenhouse', criticality: 3, repairHours: 4, diagnosisDays: 0, sparePartId: null },
    { id: 'science_rack', criticality: 1, repairHours: 2, diagnosisDays: 0, sparePartId: null }
  ],
  dependencies: [
    { from: 'power_bus', to: 'water_loop' },
    { from: 'power_bus', to: 'greenhouse' },
    { from: 'water_loop', to: 'greenhouse' },
    { from: 'power_bus', to: 'science_rack' }
  ],
  crewHoursPerDay: 5,
  spares: { controller: 1, pump: 1 }
};
const scenarios = [
  { id: 'single-power-fault', faults: [{ componentId: 'power_bus', day: 2 }] },
  { id: 'competing-faults', faults: [{ componentId: 'power_bus', day: 2 }, { componentId: 'water_loop', day: 2 }] },
  { id: 'water-only', faults: [{ componentId: 'water_loop', day: 4 }] }
];

test('failure cascade experiment is deterministic and independently replay-verifiable', () => {
  const first = runFailureCascadeExperiment({ config, scenarios, days: 20 });
  assert.deepEqual(runFailureCascadeExperiment({ config, scenarios, days: 20 }), first);
  assert.equal(verifyFailureCascadeExperiment(first), true);
  assert.equal(first.runs.length, scenarios.length);
  assert.equal(first.runs[0].summary.firstOutageDay, 2);
  assert.equal(first.runs[0].summary.unresolvedFaults.length, 0);
  assert.match(first.experimentSha256, /^[a-f0-9]{64}$/);
});

test('dependency cycles, duplicate fault targets and tampering fail closed', () => {
  assert.throws(() => runFailureCascadeExperiment({ config: { ...config,
    dependencies: [...config.dependencies, { from: 'greenhouse', to: 'power_bus' }] }, scenarios, days: 20 }),
  /CASCADE_DEPENDENCY_CYCLE/);
  assert.throws(() => runFailureCascadeExperiment({ config,
    scenarios: [{ id: 'duplicate', faults: [{ componentId: 'power_bus', day: 1 }, { componentId: 'power_bus', day: 2 }] }] }),
  /CASCADE_FAULT_INVALID/);
  const result = runFailureCascadeExperiment({ config, scenarios, days: 20 });
  assert.equal(verifyFailureCascadeExperiment({ ...result, days: 19 }), false);
});

test('Mission tool emits only a verified observation receipt', async () => {
  assert.throws(() => createFailureCascadeTool(), /CASCADE_EXPERIMENT_EMITTER_REQUIRED/);
  const events = [];
  const tool = createFailureCascadeTool({ emit: event => events.push(event) });
  const receipt = await tool.execute({ config, scenarios, days: 20 });
  assert.match(receipt.experimentSha256, /^[a-f0-9]{64}$/);
  assert.equal(events[0].type, 'mission.failure_cascade_experiment_observed');
  assert.equal(events[0].experimentSha256, receipt.experimentSha256);
});
