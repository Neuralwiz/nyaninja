import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createWorldForgeGameTool } from '../src/worldforge/worldforge-game-tool.mjs';
import { GAME_ASSET_SET_INPUT_SCHEMA } from '../src/core/game-asset-set.mjs';
import { validateToolArguments } from '../src/core/tool-registry.mjs';

const world = (id, production) => ({
  id, seed: 71, horizon: 6,
  resources: [{ id: 'energy', unit: 'kWh', storageLossPerTick: 0.01 }],
  nodes: [
    { id: 'plant', stocks: { energy: 12 }, production: { energy: production },
      productionVolatility: { energy: 0.1 }, demand: {}, capacity: { energy: 80 } },
    { id: 'village', stocks: { energy: 2 }, production: {},
      demand: { energy: 3 }, demandVolatility: { energy: 0.05 }, capacity: { energy: 60 } }
  ],
  flows: [{ id: 'grid', from: 'plant', to: 'village', resource: 'energy', rate: 8, efficiency: 0.92 }]
});

test('WorldForge chat tool creates paired simulation, scenario findings and a compatible asset-set draft', async () => {
  const events = [];
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-game-tool-test' });
  const tool = createWorldForgeGameTool({ runtime, emit: event => events.push(event) });
  const result = await tool.execute({
    baselineWorld: world('baseline', 5),
    candidateWorld: world('candidate', 7),
    maxScenarios: 3
  });
  assert.equal(result.status, 'brief_ready');
  assert.equal(result.simulationEvidence.simulationOnly, true);
  assert.equal(result.simulationEvidence.conservationChecked, true);
  assert.equal(result.authority.assetsGenerated, false);
  assert.equal(result.authority.buildExecuted, false);
  assert.equal(result.gameBrief.gameDesign.worldSystems[0].resourceId, 'energy');
  assert.ok(result.gameBrief.gameDesign.interactiveControls.some(row => row.eventKind === 'flow_disabled'));
  const assetSetDraft = result.gameBrief.assetSetDraft;
  assert.ok(assetSetDraft.assets.length >= 2 && assetSetDraft.assets.length <= 6);
  assert.ok(assetSetDraft.styleBible.palette.length >= 3);
  assert.match(assetSetDraft.styleBible.styleId, /^worldforge-/);
  assert.deepEqual(validateToolArguments(GAME_ASSET_SET_INPUT_SCHEMA, assetSetDraft), { ok: true });
  for (const asset of assetSetDraft.assets) {
    assert.ok(asset.binding.gameObjectId);
    assert.ok(asset.pathBase.startsWith('public/assets/worldforge/'));
  }
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'cognition.worldforge_game_brief_created' &&
    entry.output?.briefDigest === result.gameBrief.digest));
  assert.equal(events.at(-1).type, 'worldforge.game_design_completed');
  const modelOutputText = tool.toModelOutput({ output: result });
  assert.ok(modelOutputText.length < 12000);
  const modelOutput = JSON.parse(modelOutputText);
  assert.equal(modelOutput.gameBrief.digest, result.gameBrief.digest);
  assert.ok(modelOutput.gameBrief.assetSetDraft.assets.length >= 2);
});

test('WorldForge chat tool refuses unpaired seeds and leaves project generation untouched', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-game-tool-pairing-test' });
  const tool = createWorldForgeGameTool({ runtime });
  const baseline = world('baseline', 5);
  const candidate = { ...world('candidate', 7), seed: 72 };
  await assert.rejects(() => tool.execute({
    baselineWorld: baseline, candidateWorld: candidate
  }), /WORLDFORGE_GAME_TOOL_PAIRED_INPUT_REQUIRED/);
  assert.equal(runtime.journal.entries.length, 0);
});
