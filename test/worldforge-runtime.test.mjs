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
  const replayed = await runtime.recordWorldGameRealityFromMission({ briefDigest: brief.digest });
  assert.equal(replayed.reused, true);
  assert.equal(replayed.journalReceipt.id, observation.journalReceipt.id);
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

test('WorldForge derives Reality feedback only from a later project_build Mission receipt', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-reality-receipt-test' });
  const model = await runtime.createWorldModel(worldInput('receipt-world'));
  const simulation = await runtime.simulateWorld({ model });
  const brief = await runtime.createWorldGameBrief({ model, simulation });
  const missing = await runtime.recordWorldGameRealityFromMission({ briefDigest: brief.digest });
  assert.equal(missing.status, 'not_run');
  assert.equal(missing.reason, 'PROJECT_BUILD_NOT_RUN_AFTER_WORLD_BRIEF');

  const artifactDigest = 'e'.repeat(64);
  const buildReceipt = await runtime.journal.append({
    kind: 'tool', name: 'project_build', status: 'ok',
    input: { includeTests: true },
    output: {
      schema: 'nyaninja/project-build-result/v1', status: 'commands_passed',
      workspaceIntegrityStatus: 'verified',
      artifactManifest: { schema: 'nyaninja/build-artifact-manifest/v1',
        artifactDigest, workspaceRevision: 12, planDigest: 'f'.repeat(64),
        files: [{ path: 'dist/index.html', sha256: '1'.repeat(64) },
          { path: 'dist/assets/worldforge/node.png', sha256: '2'.repeat(64) }] },
      artifactPreview: { status: 'available', artifactDigest },
      worldforgeBinding: { status: 'verified', path: 'worldforge/brief-binding.json',
        sourceSha256: '3'.repeat(64), briefDigest: brief.digest,
        worldDigest: model.digest, simulationDigest: simulation.digest, comparisonDigest: null },
      browserEvidence: { status: 'inspected', artifactDigest, screenshotCaptured: true },
      assetAudit: { status: 'verified', checked: 2, verified: 2, failed: 0 },
      claimLedger: { artifactDigest, verdict: 'proven', summary: { proven: 4, total: 4 } }
    }
  });
  const observation = await runtime.recordWorldGameRealityFromMission({ briefDigest: brief.digest });
  assert.equal(observation.status, 'observed');
  assert.equal(observation.buildArtifactDigest, artifactDigest);
  assert.equal(observation.evidenceBoundary.callerReported, false);
  assert.equal(observation.evidenceBoundary.missionJournalDerived, true);
  assert.equal(observation.evidenceBoundary.buildReceiptHash, buildReceipt.hash);
  assert.equal(observation.evidenceBoundary.independentlyVerified, false);
  assert.equal(observation.authority.candidatePromoted, false);
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'mission.worldforge_game_reality_observed' &&
    entry.output?.observationDigest === observation.digest));
});

test('WorldForge Reality feedback refuses build receipts that are not tied to a captured artifact', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-reality-invalid-build-test' });
  const model = await runtime.createWorldModel(worldInput('invalid-receipt-world'));
  const simulation = await runtime.simulateWorld({ model });
  const brief = await runtime.createWorldGameBrief({ model, simulation });
  await runtime.journal.append({
    kind: 'tool', name: 'project_build', status: 'ok',
    input: {}, output: { schema: 'nyaninja/project-build-result/v1',
      artifactManifest: { artifactDigest: 'a'.repeat(64), files: [] },
      artifactPreview: { status: 'unavailable' } }
  });
  const result = await runtime.recordWorldGameRealityFromMission({ briefDigest: brief.digest });
  assert.equal(result.status, 'unknown');
  assert.equal(result.reason, 'BUILD_EVIDENCE_NOT_VERIFIED');
});
