import test from 'node:test';
import assert from 'node:assert/strict';
import { writeGlb } from '../demo/studio/asset3d/asset-gltf-core.js';
import { setupBinding, changed } from './godot-binding-helper.mjs';

function model(scale = 1) {
  const bin = new Uint8Array(44);
  new Float32Array(bin.buffer, 0, 9).set([0,0,0, scale,0,0, 0,1,0]);
  new Uint16Array(bin.buffer, 36, 3).set([0,1,2]);
  return writeGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 6 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [scale,1,0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }
    ]
  }, bin);
}

test('Godot requires the exact project candidate even beside a web game', async () => {
  const { bind, store, create, workspace, objects } = await setupBinding(model());
  await create('index.html', '<canvas></canvas>');
  const before = await workspace.getReferenceSnapshot();
  for (const overrides of [{ candidateId: undefined }, { project: 'Elsewhere' },
    { candidateSha256: '0'.repeat(64) }, { candidateId: 'candidate-' + 'e'.repeat(32) }]) {
    const result = await bind(overrides);
    assert.equal(result.status, 'not_run');
    assert.equal(changed(result), false);
  }
  objects.values().next().value.arrayBuffer = () => model(2).buffer;
  assert.equal((await bind()).reason, 'CHAT_ASSET_HASH_MISMATCH');
  assert.deepEqual(await workspace.getReferenceSnapshot(), before);
  assert.equal((await store.listAssets()).length, 1);
});

test('retry after partial write preserves the product, binds once and never clobbers edits', async () => {
  const { bind, coordinator, store, workspace, objects, imported } = await setupBinding(model());
  const original = coordinator.writeWorkspaceFile;
  coordinator.writeWorkspaceFile = () => { throw new Error('interrupted'); };
  const failed = await bind();
  assert.equal(changed(failed), true);
  assert.equal(failed.bind, undefined);
  coordinator.writeWorkspaceFile = original;
  const result = await bind();
  assert.equal(result.gameplay, 'not_run');
  assert.equal(changed(result), true);
  assert.equal(result.bind.sourceAssetId, imported.assetId);
  assert.equal(objects.size, 1);
  assert.equal((await store.getAsset({ assetId: imported.assetId })).scope, 'product');
  const before = await workspace.getReferenceSnapshot();
  assert.equal(changed(await bind()), false);
  assert.deepEqual(await workspace.getReferenceSnapshot(), before);
  assert.equal((await store.getAsset({ assetId: result.bind.assetId })).version, 1);
  const path = result.bind.resource.slice(6);
  await workspace.writeFile({ path, content: 'manual edit', expectedSha256: result.bind.sceneSha256 });
  assert.equal((await bind()).reason, 'GODOT_BIND_CONFLICT');
  assert.equal((await workspace.readFile({ path })).content, 'manual edit');
});

test('Godot hydration rejects a valid replacement or deleted game alias', async () => {
  const { bind, hydrate, store } = await setupBinding(model());
  const { assetId, sha256 } = (await bind()).bind;
  assert.equal((await hydrate()).assets[0].sha256, sha256);
  const row = await store.getAsset({ assetId });
  const replaced = await store.putAsset({ ...row, bytes: model(2), expectedSha256: sha256 });
  await assert.rejects(hydrate, /GODOT_BOUND_MODEL_MISMATCH/);
  assert.equal((await bind()).reason, 'GODOT_BIND_CONFLICT');
  await store.deleteAsset({ assetId, expectedSha256: replaced.sha256 });
  await assert.rejects(hydrate, /GODOT_BOUND_MODEL_MISMATCH/);
});

test('mission refusal blocks both writes', async () => {
  const { bind, store, workspace } = await setupBinding(model(), () => ({ status: 'blocked' }));
  const before = await workspace.getReferenceSnapshot();
  assert.equal((await bind()).status, 'blocked');
  assert.equal((await store.listAssets()).length, 1);
  assert.deepEqual(await workspace.getReferenceSnapshot(), before);
});
