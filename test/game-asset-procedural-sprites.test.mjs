import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSpriteSheet } from '../src/core/game-asset-procedural-sprites.mjs';
import { createGameAssetProceduralSpriteTool } from '../src/core/game-asset-procedural-sprite-tool.mjs';

test('Ninja procedural sprite atlas builds deterministic, animated, QA-checked pixel assets', async () => {
  const input = { role: 'hero', seed: 'nyaninja-hero-v1', palette: { body: '#5b647a', accent: '#e4a64b' } };
  const first = await buildSpriteSheet(input);
  const second = await buildSpriteSheet(input);
  assert.deepEqual(first.png, second.png, 'same recipe must produce identical PNG bytes');
  assert.deepEqual([...first.png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(first.qa.status, 'passed', JSON.stringify(first.qa.findings));
  assert.ok(first.atlas.width > 0 && first.atlas.height > 0);
  assert.ok(first.atlas.frames.length > 10);
  for (const name of ['idle', 'run', 'jump', 'fall', 'hurt', 'attack', 'death']) {
    assert.ok(first.atlas.animations[name]?.frames.length >= 1, 'missing animation ' + name);
  }
  for (const frame of first.atlas.frames) {
    assert.ok(frame.x >= 0 && frame.y >= 0);
    assert.ok(frame.x + frame.width <= first.atlas.width);
    assert.ok(frame.y + frame.height <= first.atlas.height);
  }
  assert.ok(first.atlas.pivot.x >= 0 && first.atlas.pivot.x <= 1);
  assert.ok(first.atlas.pivot.y > 0 && first.atlas.pivot.y <= 1);
});

test('procedural factory covers enemy, boss, pickup and tiles without paid generation', async () => {
  const cases = [
    { role: 'enemy', kind: 'hopper', seed: 'enemy-hopper' },
    { role: 'boss', kind: 'serpent', seed: 'boss-serpent' },
    { role: 'pickup', seed: 'pickup-gem' },
    { role: 'tiles', seed: 'basalt', materials: [{ name: 'basalt', color: '#514a4d' }] }
  ];
  for (const recipe of cases) {
    const result = await buildSpriteSheet({ ...recipe, ...(recipe.role === 'boss' ? { anatomy: recipe.kind } : {}) });
    assert.ok(result.png.byteLength > 32, recipe.role + ' PNG should contain bytes');
    assert.ok(result.atlas.frames.length > 0, recipe.role + ' should have atlas frames');
    if (recipe.role === 'boss') assert.equal(result.recipe.kind, 'serpent');
    if (recipe.role !== 'tiles') assert.equal(result.qa.status, 'passed', JSON.stringify(result.qa.findings));
  }
});

test('procedural atlas tool stores one hash-bound atlas in the existing project asset inventory', async () => {
  const stored = new Map();
  const writes = [];
  const projectCoordinator = {
    async getProjectAsset({ assetId }) { return stored.get(assetId) ?? null; },
    async putProjectAsset(input) {
      const row = { assetId: input.assetId, path: input.path, sha256: 'a'.repeat(64), ...input };
      stored.set(input.assetId, row); writes.push(row);
      return row;
    }
  };
  const tool = createGameAssetProceduralSpriteTool({ projectCoordinator, projectId: 'project-1' });
  assert.equal(tool.name, 'game_asset_generate_procedural_sprite');
  const result = await tool.execute({
    assetId: 'hero-atlas-v1', path: 'public/assets/hero-atlas.png',
    role: 'hero', gameObjectId: 'player.hero', seed: 'hero-seed'
  });
  assert.equal(result.status, 'created');
  assert.equal(result.verification, 'png_stored_and_recipe_qa_passed');
  assert.equal(result.asset.sha256, 'a'.repeat(64));
  assert.equal(result.asset.gameObjectId, 'player.hero');
  assert.equal(result.atlas.animations.run.loop, true);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].binding, { gameObjectId: 'player.hero' });
  await assert.rejects(() => tool.execute({
    assetId: 'hero-atlas-v1', path: 'public/assets/hero-atlas-2.png',
    role: 'hero', gameObjectId: 'player.hero', seed: 'hero-seed'
  }), /PROJECT_ASSET_ID_ALREADY_EXISTS/);
});

test('procedural sprite tool rejects unsafe paths before writing', async () => {
  const tool = createGameAssetProceduralSpriteTool({
    projectId: 'project-1',
    projectCoordinator: { getProjectAsset: async () => null, putProjectAsset: async () => { throw new Error('must not write'); } }
  });
  await assert.rejects(() => tool.execute({
    assetId: 'hero-atlas-v1', path: 'public/assets/../hero.png',
    role: 'hero', gameObjectId: 'player.hero', seed: 'hero-seed'
  }), /GAME_ASSET_PROCEDURAL_INPUT_INVALID/);
});
