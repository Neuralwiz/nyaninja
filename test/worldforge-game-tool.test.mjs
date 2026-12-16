import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createWorldForgeGameTool, WORLDFORGE_GAME_TOOL_SCHEMA } from '../src/worldforge/worldforge-game-tool.mjs';
import { GAME_ASSET_SET_INPUT_SCHEMA } from '../src/core/game-asset-set.mjs';
import { validateToolArguments } from '../src/core/tool-registry.mjs';
import { verifyWorldForgeProjectBinding } from '../src/worldforge/world-game-bridge.mjs';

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
  const input = { baselineWorld: world('baseline', 5), candidateWorld: world('candidate', 7), maxScenarios: 3 };
  assert.deepEqual(validateToolArguments(WORLDFORGE_GAME_TOOL_SCHEMA, input), { ok: true });
  const result = await tool.execute(input);
  assert.equal(result.status, 'brief_ready');
  assert.equal(result.simulationEvidence.simulationOnly, true);
  assert.equal(result.simulationEvidence.conservationChecked, true);
  assert.equal(result.authority.assetsGenerated, false);
  assert.equal(result.authority.buildExecuted, false);
  assert.equal(result.gameBrief.gameDesign.worldSystems[0].resourceId, 'energy');
  assert.ok(result.gameBrief.gameDesign.interactiveControls.some(row => row.eventKind === 'flow_disabled'));
  const assetSetDraft = result.gameBrief.assetSetDraft;
  assert.ok(assetSetDraft.assets.length >= 2 && assetSetDraft.assets.length <= 3, 'Stage A should create only the two highest-value world anchors and primary resource icon');
  assert.equal(result.gameBrief.projectBindingFile.path, 'worldforge/brief-binding.json');
  assert.equal(JSON.parse(result.gameBrief.projectBindingFile.content).briefDigest, result.gameBrief.digest);
  assert.ok(assetSetDraft.styleBible.palette.length >= 3);
  assert.match(assetSetDraft.styleBible.styleId, /^worldforge-/);
  assert.deepEqual(validateToolArguments(GAME_ASSET_SET_INPUT_SCHEMA, assetSetDraft), { ok: true });
  assert.ok(assetSetDraft.assets.some(asset => asset.kind === 'environment'));
  assert.ok(assetSetDraft.assets.some(asset => asset.kind === 'icon'));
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

test('WorldForge project binding verifies the exact brief receipt and workspace file hash', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-project-binding-test' });
  const tool = createWorldForgeGameTool({ runtime });
  const result = await tool.execute({
    baselineWorld: world('binding-baseline', 5),
    candidateWorld: world('binding-candidate', 7)
  });
  const briefReceipt = runtime.journal.entries.find(entry =>
    entry.name === 'cognition.worldforge_game_brief_created' &&
    entry.output?.briefDigest === result.gameBrief.digest);
  const bindingFile = result.gameBrief.projectBindingFile;
  const file = { ...bindingFile,
    sha256: createHash('sha256').update(bindingFile.content).digest('hex') };
  const verified = verifyWorldForgeProjectBinding({ file, briefReceipt });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.briefDigest, result.gameBrief.digest);
  const tampered = { ...file, content: file.content.replace(result.gameBrief.digest, '0'.repeat(64)) };
  tampered.sha256 = createHash('sha256').update(tampered.content).digest('hex');
  assert.equal(verifyWorldForgeProjectBinding({ file: tampered, briefReceipt }).status, 'unknown');
  assert.equal(verifyWorldForgeProjectBinding({ file, briefReceipt: null }).status, 'unknown');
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

test('maximum bounded WorldForge game handoff remains compact enough for the agent context', async () => {
  const resources = [
    { id: 'energy', unit: 'kWh', storageLossPerTick: 0.01 },
    { id: 'water', unit: 'm3', storageLossPerTick: 0.005 },
    { id: 'food', unit: 'kg', storageLossPerTick: 0 }
  ];
  const nodes = Array.from({ length: 6 }, (_, index) => ({
    id: 'node-' + index,
    stocks: { energy: 20 + index, water: 10 + index, food: 8 + index },
    production: index === 0 ? { energy: 8, water: 2 } : index === 2 ? { food: 3 } : {},
    demand: index === 5 ? { energy: 2, water: 1, food: 2 } : { energy: 1 },
    productionVolatility: index === 0 ? { energy: 0.1 } : {},
    demandVolatility: index === 5 ? { energy: 0.05 } : {},
    capacity: { energy: 100, water: 80, food: 60 }
  }));
  const edges = [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[0,3],[2,5]];
  const flows = edges.map(([from,to], index) => ({
    id: 'link-' + index, from: 'node-' + from, to: 'node-' + to,
    resource: index % 2 ? 'water' : 'energy', rate: 5, efficiency: 0.9
  }));
  const make = (id, production) => ({
    id, seed: 812, horizon: 20, resources,
    nodes: nodes.map(node => node.id === 'node-0'
      ? { ...node, production: { energy: production, water: 2 } } : node),
    flows
  });
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-game-tool-max-context' });
  const tool = createWorldForgeGameTool({ runtime });
  const result = await tool.execute({
    baselineWorld: make('large-baseline', 8),
    candidateWorld: make('large-candidate', 10),
    maxScenarios: 8
  });
  const modelOutput = tool.toModelOutput({ output: result });
  assert.ok(modelOutput.length < 12000, 'model-facing WorldForge result must remain bounded');
  assert.ok(result.gameBrief.world.nodes.length === 6);
  assert.ok(result.gameBrief.world.flows.length === 8);
});
