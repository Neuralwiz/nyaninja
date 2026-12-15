import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const worldInput = (id, production = 6) => ({
  id, seed: 3, horizon: 4,
  resources: [{ id: 'energy', unit: 'kWh', storageLossPerTick: 0 }],
  nodes: [
    { id: 'plant', stocks: { energy: 0 }, production: { energy: production }, productionVolatility: { energy: 0.15 }, demand: {}, capacity: { energy: 100 } },
    { id: 'village', stocks: { energy: 0 }, production: {}, demand: { energy: 2 }, capacity: { energy: 100 } }
  ],
  flows: [{ id: 'grid', from: 'plant', to: 'village', resource: 'energy', rate: 10, efficiency: 0.9 }]
});

test('WorldForge uses one Mission journal for models, simulations, break plans and transfer hypotheses', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-runtime-test' });
  const baseline = await runtime.createWorldModel(worldInput('baseline'));
  const candidate = await runtime.createWorldModel(worldInput('candidate', 7));
  const target = await runtime.createWorldModel(worldInput('target', 5));
  const run = await runtime.simulateWorld({ model: baseline });
  const plan = await runtime.createWorldBreakPlan({ model: baseline, maxScenarios: 3 });
  const comparison = await runtime.compareWorlds({ baseline, candidate, breakPlan: plan });
  const transfer = await runtime.proposeWorldTransfer({
    sourceComparison: comparison, sourceWorldDigest: candidate.digest,
    targetWorldDigest: target.digest, principle: 'Keep reserve generation distributed.',
    expectedEffect: 'Reduce unmet demand under a source outage.'
  });
  assert.equal(run.evidence.simulationOnly, true);
  assert.equal(comparison.authority.candidatePromoted, false);
  assert.equal(transfer.authority.targetWorldChanged, false);
  const names = runtime.journal.entries.map(entry => entry.name);
  assert.ok(names.includes('cognition.worldforge_model_created'));
  assert.ok(names.includes('cognition.worldforge_simulation'));
  assert.ok(names.includes('cognition.worldforge_break_plan'));
  assert.ok(names.includes('cognition.worldforge_comparison'));
  assert.ok(names.includes('cognition.worldforge_transfer_hypothesis'));
});

test('WorldForge refuses models not created in the current Mission journal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-lineage-test' });
  const other = createNyaNinjaRuntime({ runId: 'other-worldforge-run' });
  const model = await other.createWorldModel(worldInput('foreign'));
  await assert.rejects(() => runtime.simulateWorld({ model }), /WORLDFORGE_MODEL_NOT_BOUND_TO_MISSION/);
});

test('WorldForge runs paired multi-seed replications through the same Mission journal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-replication-runtime' });
  const baseline = await runtime.createWorldModel(worldInput('replication-baseline', 6));
  const candidate = await runtime.createWorldModel(worldInput('replication-candidate', 8));
  const plan = await runtime.createWorldBreakPlan({ model: baseline, maxScenarios: 2 });
  const result = await runtime.replicateWorlds({
    baseline, candidate, breakPlan: plan, seeds: [31, 32, 33]
  });
  assert.equal(result.seeds.length, 3);
  assert.equal(result.evidence.sameSeedsPairedAcrossWorlds, true);
  assert.equal(result.authority.candidatePromoted, false);
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'cognition.worldforge_replication' &&
    entry.output?.replicationDigest === result.digest));
});
