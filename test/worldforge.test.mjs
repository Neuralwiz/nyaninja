import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorldModel, verifyWorldModel } from '../src/worldforge/world-model.mjs';
import { simulateWorld } from '../src/worldforge/world-engine.mjs';
import { createWorldBreakPlan, verifyWorldBreakPlan } from '../src/worldforge/world-breaker.mjs';
import { compareWorlds, createWorldTransferHypothesis } from '../src/worldforge/world-comparison.mjs';

function fixture(id = 'eco-a', production = 8) {
  return createWorldModel({
    id, seed: 17, horizon: 12,
    resources: [{ id: 'energy', unit: 'kWh', storageLossPerTick: 0.01 },
      { id: 'water', unit: 'm3', storageLossPerTick: 0 }],
    nodes: [
      { id: 'source', stocks: { energy: 5, water: 0 }, production: { energy: production, water: 4 },
        demand: {}, capacity: { energy: 100, water: 100 } },
      { id: 'town', stocks: { energy: 0, water: 0 }, production: {},
        demand: { energy: 4, water: 2 }, capacity: { energy: 100, water: 100 } }
    ],
    flows: [
      { id: 'power-line', from: 'source', to: 'town', resource: 'energy', rate: 10, efficiency: 0.9 },
      { id: 'water-pipe', from: 'source', to: 'town', resource: 'water', rate: 10, efficiency: 0.98 }
    ]
  });
}

test('WorldForge model is immutable-by-contract and digest verifiable', () => {
  const model = fixture();
  assert.equal(verifyWorldModel(model), true);
  assert.equal(verifyWorldModel({ ...model, horizon: 999 }), false);
  const malformed = structuredClone(model);
  malformed.nodes[0].production.energy = -1;
  const { digest: _digest, ...payload } = malformed;
  malformed.digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  assert.equal(verifyWorldModel(malformed), false);
  assert.throws(() => createWorldModel({ ...model, resources: [] }), /WORLDFORGE_MODEL_INPUT_INVALID/);
});

test('world simulation is deterministic and conserves each resource per tick', () => {
  const model = fixture();
  const first = simulateWorld({ model });
  const second = simulateWorld({ model });
  assert.equal(first.digest, second.digest);
  assert.equal(first.evidence.perResourceConservationChecked, true);
  assert.equal(first.evidence.realWorldValidated, false);
  assert.throws(() => simulateWorld({ model, scenario: { events: [{ id: 'bad', tick: 0,
    kind: 'flow_disabled', targetId: 'missing-flow', value: true }] } }), /WORLDFORGE_SCENARIO_EVENT_INVALID/);
  assert.throws(() => simulateWorld({ model, scenario: { events: [
    { id: 'same-a', tick: 1, kind: 'demand_multiplier', targetId: 'town', value: 2 },
    { id: 'same-b', tick: 1, kind: 'demand_multiplier', targetId: 'town', value: 0.5 }
  ] } }), /WORLDFORGE_SCENARIO_TARGET_CONFLICT/);
  for (const tick of first.ledger) {
    for (const [resource, row] of Object.entries(tick.accounting)) {
      const accounted = row.before + row.produced - row.consumed - row.transferLoss - row.storageLoss - row.spilled;
      assert.ok(Math.abs(accounted - row.after) < 1e-7, resource);
    }
  }
});

test('World breaker generates bounded declarative attacks and paired comparison', () => {
  const baseline = fixture();
  const candidate = fixture('eco-b', 10);
  const plan = createWorldBreakPlan({ model: baseline, maxScenarios: 5 });
  assert.equal(verifyWorldBreakPlan(plan), true);
  assert.ok(plan.scenarios.length <= 5);
  const comparison = compareWorlds({ baseline, candidate, breakPlan: plan });
  assert.equal(comparison.evidence.sameScenarioSet, true);
  assert.equal(comparison.evidence.includesNoChangeBaseline, true);
  assert.equal(comparison.evidence.realWorldValidated, false);
  assert.equal(comparison.authority.candidatePromoted, false);
  assert.equal(comparison.evidence.holdoutUnseenIndependentlyProven, false);
  assert.throws(() => compareWorlds({ baseline, candidate: createWorldModel({
    id: 'wrong-topology', seed: 1, horizon: 12, resources: baseline.resources,
    nodes: [{ id: 'different-node', stocks: {}, production: {}, demand: {}, capacity: {} }], flows: []
  }), breakPlan: plan }), /WORLDFORGE_COMPARISON_INPUT_INVALID/);
  assert.equal(comparison.rows.length, plan.scenarios.length + 1);
});

test('cross-world transfer remains a hypothesis and never mutates target', () => {
  const baseline = fixture();
  const plan = createWorldBreakPlan({ model: baseline, maxScenarios: 2 });
  const comparison = compareWorlds({ baseline, candidate: fixture('eco-b', 9), breakPlan: plan });
  const hypothesis = createWorldTransferHypothesis({
    sourceComparison: comparison, sourceWorldDigest: fixture('eco-b', 9).digest,
    targetWorldDigest: fixture('eco-c').digest,
    principle: 'Distributed reserve capacity may improve recovery.',
    expectedEffect: 'Reduce unmet demand after a source outage.'
  });
  assert.equal(hypothesis.status, 'hypothesis_requires_target_world_test');
  assert.equal(hypothesis.authority.targetWorldChanged, false);
  assert.equal(hypothesis.authority.permissionsTransferred, false);
});

test('seeded variability is reproducible per seed and changes outcomes across seeds', () => {
  const base = fixture();
  const stochastic = createWorldModel({ ...base, nodes: base.nodes.map(node => ({
    ...node,
    productionVolatility: node.production.energy ? { energy: 0.35 } : {},
    demandVolatility: node.demand.energy ? { energy: 0.2 } : {}
  })) });
  const sameSeed = simulateWorld({ model: stochastic });
  const sameSeedAgain = simulateWorld({ model: stochastic });
  const otherSeedModel = createWorldModel({ ...stochastic, seed: stochastic.seed + 1 });
  const otherSeed = simulateWorld({ model: otherSeedModel });
  assert.equal(sameSeed.digest, sameSeedAgain.digest);
  assert.notDeepEqual(sameSeed.metrics, otherSeed.metrics);
  assert.equal(sameSeed.evidence.seededVariabilityConfigured, true);
  assert.throws(() => createWorldModel({ ...base, nodes: base.nodes.map(node => ({
    ...node, productionVolatility: node.production.energy ? { energy: 1.1 } : {}
  })) }), /WORLDFORGE_PRODUCTION_VOLATILITY_INVALID/);
});

test('paired world comparison refuses different random seeds', () => {
  const baseline = fixture('seeded-baseline', 8);
  const candidate = createWorldModel({
    id: 'seeded-candidate', seed: 18, horizon: baseline.horizon,
    resources: baseline.resources, nodes: baseline.nodes, flows: baseline.flows
  });
  const plan = createWorldBreakPlan({ model: baseline, maxScenarios: 2 });
  assert.throws(() => compareWorlds({ baseline, candidate, breakPlan: plan }),
    /WORLDFORGE_COMPARISON_INPUT_INVALID/);
});
