import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileAssetGraph } from '../src/asset3d/asset-graph.ts';
import { normalizeCompileGraphArguments, compactConstructionCapabilityNote } from '../src/asset3d/asset-graph-repair.mjs';
import { createChatAssetTools, chatAssetCapabilityNote } from '../src/core/chat-asset-tools.mjs';
import { validateToolArguments, ToolRegistry } from '../src/core/tool-registry.mjs';

const productionDragon = () => ({
  schema: 'nyaninja.asset-graph/v1',
  name: 'armored-sea-dragon-boss',
  cell: 0.05,
  materials: [
    { name: 'dark-armor', color: [0.15, 0.15, 0.18], metallic: 0.9, roughness: 0.35 },
    { name: 'glowing-fin', color: [0.1, 0.6, 0.95], metallic: 0.2, roughness: 0.2 }
  ],
  joints: [
    { name: 'root', head: [0, 0, 0], parent: -1 },
    { name: 'body', head: [0, 0, 2.5], parent: 0 },
    { name: 'head', head: [0, 0, 5.2], parent: 1 },
    { name: 'left-fin', head: [-2.2, 0, 3.8], parent: 1 },
    { name: 'right-fin', head: [2.2, 0, 3.8], parent: 1 },
    { name: 'tail', head: [0, 0, -1.8], parent: 0 }
  ],
  primitives: [
    { kind: 'ellipsoid', joint: 1, material: 0, k: 0.04, c: [0, 0, 2.8], r: [1.8, 1.1, 3] },
    { kind: 'ellipsoid', joint: 2, material: 0, k: 0.035, c: [0, 0, 1.1], r: [1.4, 0.9, 1.6] },
    { kind: 'ellipsoid', joint: 3, material: 1, k: 0.025, c: [-1.8, 0, 0.4], r: [0.35, 0.08, 1.1] },
    { kind: 'ellipsoid', joint: 4, material: 1, k: 0.025, c: [1.8, 0, 0.4], r: [0.35, 0.08, 1.1] },
    { kind: 'ellipsoid', joint: 5, material: 0, k: 0.03, c: [0, 0, -2.4], r: [0.7, 0.55, 2.8] }
  ],
  clips: [{
    name: 'idle-swim',
    duration: 4,
    loop: true,
    tracks: [
      { joint: 3, euler: [[0, 0, 12], [0, 0, -12], [0, 0, 12]] },
      { joint: 4, euler: [[0, 0, -12], [0, 0, 12], [0, 0, -12]] },
      { joint: 5, euler: [[0, 8, 0], [0, -8, 0], [0, 8, 0]] }
    ]
  }]
});

function harness() {
  const digest = value => createHash('sha256').update(value).digest('hex');
  const files = new Map(), assets = new Map(), blobs = new Map();
  const projectId = 'a'.repeat(32);
  const coordinator = {
    listProjectAssets: async () => [...assets.values()],
    getProjectAsset: async ({ assetId }) => assets.get(assetId),
    putProjectAsset: async input => {
      const row = { ...input, sha256: digest(input.bytes), objectKey: input.assetId, contentType: input.contentType ?? 'model/gltf-binary' };
      assets.set(input.assetId, row);
      blobs.set(input.assetId, input.bytes);
      return row;
    },
    getWorkspaceReferenceSnapshot: async () => ({ files: [...files.values()] }),
    writeWorkspaceFile: async ({ path, content }) => {
      const row = { path, content, sha256: digest(content) };
      files.set(path, row);
      return row;
    },
    readWorkspaceFile: async ({ path }) => files.get(path)
  };
  const bucket = { get: async key => ({ arrayBuffer: async () => Uint8Array.from(blobs.get(key)).buffer }) };
  return { projectId, coordinator, bucket, files, assets };
}

test('production sea-dragon drafts fail compile for voxel budget and degree Eulers', () => {
  assert.throws(() => compileAssetGraph(productionDragon()), /voxel budget/);
  const finer = productionDragon();
  finer.cell = 0.068;
  assert.throws(() => compileAssetGraph(finer), /radians/);
});

test('deterministic repairs compile the recovered production sea-dragon graph', async () => {
  const { projectId, coordinator, bucket, assets } = harness();
  const tools = createChatAssetTools({ projectId, projectCoordinator: coordinator, bucket, getMissionRunFence: () => 'test-fence' });
  const compile = tools.find(tool => tool.name === 'chat_asset_compile_graph');
  const registry = new ToolRegistry();
  registry.register({ ...compile, availability: true });
  const registered = registry.get('chat_asset_compile_graph');
  const raw = { graph: JSON.stringify(productionDragon()) };
  const normalized = registered.normalizeArguments(raw);
  assert.equal(validateToolArguments(registered.inputSchema, normalized).ok, true);
  const result = await compile.execute(raw);
  assert.equal(result.status, 'candidate_stored');
  assert.ok(result.chatAsset?.assetId);
  assert.ok(result.graphRepairs.some(item => item.kind === 'parsed_graph_json'));
  assert.ok(result.graphRepairs.some(item => item.kind === 'euler_degrees_to_radians'));
  assert.ok(result.graphRepairs.some(item => item.kind === 'raised_cell_to_voxel_budget'));
  assert.equal(result.provisionalFidelity, true);
  assert.equal(assets.size, 1);
});

test('missing baseline remains recoverable and does not invent a stored asset', async () => {
  const { projectId, coordinator, bucket } = harness();
  const compile = createChatAssetTools({ projectId, projectCoordinator: coordinator, bucket, getMissionRunFence: () => 'test-fence' })
    .find(tool => tool.name === 'chat_asset_compile_graph');
  const graph = productionDragon();
  graph.cell = 0.15;
  graph.clips[0].tracks.forEach(track => { track.euler = track.euler.map(key => key.map(n => n * Math.PI / 180)); });
  const first = await compile.execute({ graph });
  assert.equal(first.status, 'candidate_stored');
  const missing = await compile.execute({ graph, baselineId: 'invented-baseline' });
  assert.equal(missing.status, 'not_run');
  assert.equal(missing.reason, 'CHAT_ASSET_BASELINE_NOT_FOUND');
  const revised = await compile.execute({ graph: { ...graph, name: 'armored-sea-dragon-boss-v2' }, baselineId: first.chatAsset.assetId });
  assert.equal(revised.status, 'candidate_stored');
  assert.notEqual(revised.chatAsset.assetId, first.chatAsset.assetId);
});

test('construction capability note stays compact and contract-shaped', () => {
  const note = chatAssetCapabilityNote([], 'Skapa en 3D-modell', { construction: true });
  assert.ok(note.length > 1000);
  assert.ok(note.length < 4000);
  assert.match(note, /chat_asset_compile_graph/);
  assert.match(note, /radians/);
  assert.match(note, /chat_asset_repair_draft/);
  assert.match(note, /Never substitute a generic humanoid/);
  assert.equal(chatAssetCapabilityNote([], 'Vad är klockan?', { construction: false }), null);
  assert.ok(compactConstructionCapabilityNote('No stored chat model is in focus yet.').length < 4000);
});

test('mixed Euler units stay unrepaired and are not guessed', () => {
  const graph = productionDragon();
  graph.cell = 0.15;
  graph.clips[0].tracks[0].euler = [[0, 0, 12], [0, 0, 1.57], [0, 0, 12]];
  const normalized = normalizeCompileGraphArguments({ graph });
  assert.deepEqual(normalized.arguments.graph.clips[0].tracks[0].euler, [[0, 0, 12], [0, 0, 1.57], [0, 0, 12]]);
  assert.equal(normalized.repairs.some(item => item.kind === 'euler_degrees_to_radians'), false);
  assert.ok(normalized.repairs.some(item => item.kind === 'euler_units_ambiguous'));
});

test('numeric strings and omitted blend weights normalize before schema validation', () => {
  const graph = productionDragon();
  graph.cell = '0.15';
  graph.joints[0].parent = '-1';
  delete graph.primitives[0].k;
  const normalized = normalizeCompileGraphArguments({ graph });
  assert.equal(normalized.arguments.graph.cell, 0.15);
  assert.equal(normalized.arguments.graph.joints[0].parent, -1);
  assert.equal(normalized.arguments.graph.primitives[0].k, 0);
});
