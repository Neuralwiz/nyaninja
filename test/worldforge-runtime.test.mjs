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

test('WorldForge creates a data-driven game brief and binds Reality observations to Mission', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-game-bridge-test' });
  const model = await runtime.createWorldModel(worldInput('playable-world'));
  const simulation = await runtime.simulateWorld({ model });
  const brief = await runtime.createWorldGameBrief({ model, simulation });
  assert.equal(brief.world.digest, model.digest);
  assert.equal(brief.simulation.digest, simulation.digest);
  assert.equal(brief.gameDesign.genre, 'model_derived_not_preselected');
  assert.equal(brief.assetRequests.length, model.resources.length + model.nodes.length + model.flows.length);
  assert.equal(brief.authority.assetsGenerated, false);
  assert.equal(brief.realityLoop.simulatedEvidenceCannotSatisfyRuntimeChecks, true);
  const observation = await runtime.recordWorldGameRealityObservation({
    brief,
    observation: {
      buildArtifactDigest: 'a'.repeat(64), assetManifestDigest: 'b'.repeat(64),
      status: 'observed',
      checks: [
        { id: 'browser-load', status: 'observed', evidenceRef: 'browser-run:42', evidenceDigest: 'c'.repeat(64) },
        { id: 'input-response', status: 'observed', evidenceRef: 'playtest:42', evidenceDigest: 'd'.repeat(64) }
      ]
    }
  });
  assert.equal(observation.status, 'observed');
  assert.equal(observation.evidenceBoundary.independentlyVerified, false);
  assert.equal(observation.authority.candidatePromoted, false);
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'cognition.worldforge_game_brief_created' &&
    entry.output?.briefDigest === brief.digest));
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'mission.worldforge_game_reality_observed' &&
    entry.output?.observationDigest === observation.digest));
});

test('WorldForge game bridge rejects foreign simulation receipts and dishonest observation status', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-game-bridge-owner' });
  const foreign = createNyaNinjaRuntime({ runId: 'worldforge-game-bridge-foreign' });
  const model = await foreign.createWorldModel(worldInput('foreign-game-world'));
  const simulation = await foreign.simulateWorld({ model });
  await assert.rejects(() => runtime.createWorldGameBrief({ model, simulation }),
    /WORLDFORGE_GAME_BRIEF_SOURCES_NOT_BOUND_TO_MISSION/);
  const localModel = await runtime.createWorldModel(worldInput('local-game-world'));
  const localRun = await runtime.simulateWorld({ model: localModel });
  const brief = await runtime.createWorldGameBrief({ model: localModel, simulation: localRun });
  await assert.rejects(() => runtime.recordWorldGameRealityObservation({
    brief, observation: { buildArtifactDigest: 'a'.repeat(64), assetManifestDigest: 'b'.repeat(64),
      status: 'observed', checks: [{ id: 'load', status: 'not_run', evidenceRef: 'not-run' }] }
  }), /WORLDFORGE_GAME_REALITY_STATUS_MISMATCH/);
});
