import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import {
  createWorldPlayerActionScenario, verifyWorldPlayerActionScenario
} from '../src/worldforge/world-player-action.mjs';

const worldInput = {
  id: 'player-action-world', seed: 91, horizon: 8,
  resources: [{ id: 'energy', unit: 'kWh', storageLossPerTick: 0.01 }],
  nodes: [
    { id: 'solar-plant', stocks: { energy: 20 }, production: { energy: 8 },
      demand: {}, capacity: { energy: 100 } },
    { id: 'village', stocks: { energy: 4 }, production: {},
      demand: { energy: 3 }, capacity: { energy: 40 } }
  ],
  flows: [{ id: 'main-grid', from: 'solar-plant', to: 'village',
    resource: 'energy', rate: 6, efficiency: 0.9 }]
};

test('player controls become bounded replayable scenario events, not world mutations', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-player-action-test' });
  const model = await runtime.createWorldModel(worldInput);
  const action = createWorldPlayerActionScenario({
    model, controlId: 'production-solar-plant', value: 0.5, tick: 2
  });
  assert.equal(verifyWorldPlayerActionScenario(action, model), true);
  assert.equal(action.event.kind, 'production_multiplier');
  assert.equal(action.event.targetId, 'solar-plant');
  assert.equal(action.scenario.events[0].value, 0.5);
  assert.equal(action.authority.worldModelMutation, false);

  const applied = await runtime.applyWorldPlayerAction({
    model, controlId: 'production-solar-plant', value: 0.5, tick: 2
  });
  assert.equal(applied.run.evidence.perResourceConservationChecked, true);
  assert.equal(applied.run.ledger[2].eventIds.length, 1);
  assert.equal(applied.run.ledger[2].eventIds[0], action.event.id);
  assert.equal(applied.run.evidence.realWorldValidated, false);
  assert.equal(applied.authority.worldModelMutation, false);
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'cognition.worldforge_player_action_applied' &&
    entry.output?.simulationDigest === applied.run.digest));
});

test('player action adapter rejects unknown, ambiguous, out-of-range and mistimed actions', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-player-action-invalid-test' });
  const model = await runtime.createWorldModel(worldInput);
  assert.throws(() => createWorldPlayerActionScenario({
    model, controlId: 'production-missing', value: 1
  }), /WORLDFORGE_PLAYER_ACTION_CONTROL_UNKNOWN_OR_AMBIGUOUS/);
  assert.throws(() => createWorldPlayerActionScenario({
    model, controlId: 'production-solar-plant', value: 3
  }), /WORLDFORGE_PLAYER_ACTION_VALUE_OUT_OF_RANGE/);
  assert.throws(() => createWorldPlayerActionScenario({
    model, controlId: 'flow-main-grid', value: 'disabled'
  }), /WORLDFORGE_PLAYER_ACTION_VALUE_OUT_OF_RANGE/);
  assert.throws(() => createWorldPlayerActionScenario({
    model, controlId: 'flow-main-grid', value: true, tick: model.horizon
  }), /WORLDFORGE_PLAYER_ACTION_INPUT_INVALID/);
  await assert.rejects(() => runtime.applyWorldPlayerAction({
    model: { ...model, digest: '0'.repeat(64) },
    controlId: 'production-solar-plant', value: 1
  }), /WORLDFORGE_MODEL_NOT_BOUND_TO_MISSION/);
});

test('flow interruption is replayed through the same conservation-checked engine', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-player-flow-test' });
  const model = await runtime.createWorldModel(worldInput);
  const applied = await runtime.applyWorldPlayerAction({
    model, controlId: 'flow-main-grid', value: true, tick: 1
  });
  assert.equal(applied.event.kind, 'flow_disabled');
  assert.equal(applied.run.evidence.perResourceConservationChecked, true);
  assert.equal(applied.run.ledger[1].eventIds.length, 1);
  assert.ok(applied.run.metrics.unmetDemand > 0);
});
