import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldModel } from '../src/worldforge/world-model.mjs';
import { createWorldBreakPlan } from '../src/worldforge/world-breaker.mjs';
import { replicateWorldComparison, verifyWorldReplication } from '../src/worldforge/world-replication.mjs';

function model(id, production) {
  return createWorldModel({ id, seed: 17, horizon: 8,
    resources: [{ id: 'energy', unit: 'kWh', storageLossPerTick: 0.01 }],
    nodes: [
      { id: 'plant', stocks: { energy: 2 }, production: { energy: production }, productionVolatility: { energy: 0.2 }, demand: {}, capacity: { energy: 100 } },
      { id: 'town', stocks: {}, production: {}, demand: { energy: 4 }, capacity: { energy: 100 } }
    ],
    flows: [{ id: 'grid', from: 'plant', to: 'town', resource: 'energy', rate: 10, efficiency: 0.9 }]
  });
}

test('paired replications compare baseline and candidate over identical seeds and scenarios', () => {
  const baseline = model('baseline', 5);
  const candidate = model('candidate', 7);
  const plan = createWorldBreakPlan({ model: baseline, maxScenarios: 3 });
  const result = replicateWorldComparison({ baseline, candidate, breakPlan: plan, seeds: [11, 12, 13] });
  assert.equal(verifyWorldReplication(result), true);
  assert.equal(result.runCount, 3 * (plan.scenarios.length + 1) * 2);
  assert.equal(result.evidence.sameSeedsPairedAcrossWorlds, true);
  assert.equal(result.evidence.confidenceIntervalsClaimed, false);
  assert.equal(result.authority.candidatePromoted, false);
  assert.equal(result.scenarioRows.length, plan.scenarios.length + 1);
});

test('replication output is deterministic and tamper evident', () => {
  const baseline = model('baseline', 5);
  const candidate = model('candidate', 7);
  const breakPlan = createWorldBreakPlan({ model: baseline, maxScenarios: 2 });
  const args = { baseline, candidate, breakPlan, seeds: [100, 200] };
  const first = replicateWorldComparison(args);
  const second = replicateWorldComparison(args);
  assert.equal(first.digest, second.digest);
  assert.equal(verifyWorldReplication({ ...first, runCount: first.runCount + 1 }), false);
});

test('replication budget, duplicate seeds and invalid seed values fail closed', () => {
  const baseline = model('baseline', 5);
  const candidate = model('candidate', 7);
  const breakPlan = createWorldBreakPlan({ model: baseline, maxScenarios: 5 });
  const deterministicBaseline = createWorldModel({ id: 'deterministic-base', seed: 1, horizon: 8,
    resources: [{ id: 'energy', unit: 'kWh' }],
    nodes: [{ id: 'plant', stocks: {}, production: { energy: 5 }, demand: {}, capacity: { energy: 100 } }],
    flows: [] });
  const deterministicCandidate = createWorldModel({ id: 'deterministic-candidate', seed: 1, horizon: 8,
    resources: [{ id: 'energy', unit: 'kWh' }],
    nodes: [{ id: 'plant', stocks: {}, production: { energy: 6 }, demand: {}, capacity: { energy: 100 } }],
    flows: [] });
  const deterministicPlan = createWorldBreakPlan({ model: deterministicBaseline, maxScenarios: 1 });
  assert.throws(() => replicateWorldComparison({
    baseline: deterministicBaseline, candidate: deterministicCandidate,
    breakPlan: deterministicPlan, seeds: [1, 2]
  }), /WORLDFORGE_REPLICATION_VARIABILITY_NOT_CONFIGURED/);
  assert.throws(() => replicateWorldComparison({ baseline, candidate, breakPlan, seeds: [1, 1] }),
    /WORLDFORGE_REPLICATION_SEEDS_INVALID/);
  assert.throws(() => replicateWorldComparison({ baseline, candidate, breakPlan, seeds: [1, -1] }),
    /WORLDFORGE_REPLICATION_SEEDS_INVALID/);
  assert.throws(() => replicateWorldComparison({ baseline, candidate, breakPlan, seeds: [1, 2], maxRuns: 2 }),
    /WORLDFORGE_REPLICATION_SEEDS_INVALID/);
});
