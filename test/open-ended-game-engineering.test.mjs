import test from 'node:test';
import assert from 'node:assert/strict';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';

test('game guidance permits source-level engineering and native asset pipelines', () => {
  const guidance = gameProductionGuidance();
  assert.equal(typeof guidance, 'string');
  assert.match(guidance, /implement the missing behavior in the project workspace/);
  assert.match(guidance, /native asset pipeline or compatible NyaKit loaders/);
  assert.match(guidance, /materially different feasible action/);
  assert.match(guidance, /do not require challenge, collision, victory, defeat or restart/);
  assert.match(guidance, /exact artifact digest/);
  assert.doesNotMatch(guidance, /Every character, enemy, prop or VFX raster used as a world sprite must be loaded through NyaKit/);
});

test('specialized slot guidance does not leak into general game guidance', () => {
  assert.doesNotMatch(gameProductionGuidance(), /SLOT MATHS AND ROUNDS/);
  assert.match(gameProductionGuidance({slotRequested:true}), /SLOT MATHS AND ROUNDS/);
});
