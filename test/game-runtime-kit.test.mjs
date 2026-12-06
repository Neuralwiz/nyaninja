import test from 'node:test';
import assert from 'node:assert/strict';
import { installNyaKit, gameRuntimeKitSource, GAME_RUNTIME_KIT_PATH } from '../src/core/game-runtime-kit.mjs';

const fakeRoot = () => ({ performance: { now: () => 1000 }, addEventListener() {} });

test('background removal keys out a flat border colour but keeps same-coloured interior pixels', () => {
  const kit = installNyaKit(fakeRoot());
  const w = 20, h = 20, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const inside = x >= 5 && x < 15 && y >= 4 && y < 18;
    const eye = x === 9 && y === 8; // magenta pixel enclosed by the figure must survive
    const [r, g, b] = inside && !eye ? [90, 110, 140] : [255, 0, 255];
    data.set([r, g, b, 255], i);
  }
  const res = kit._removeBackground(data, w, h);
  assert.equal(res.keyed, true);
  assert.equal(data[(0) * 4 + 3], 0, 'corner removed');
  assert.equal(data[(10 * w + 10) * 4 + 3], 255, 'figure kept');
  assert.equal(data[(8 * w + 9) * 4 + 3], 255, 'enclosed key-coloured pixel kept');
  const bounds = kit._alphaBounds(data, w, h);
  assert.deepEqual([bounds.x, bounds.y, bounds.w, bounds.h], [5, 4, 10, 14]);
});

test('a busy background is reported instead of being butchered', () => {
  const kit = installNyaKit(fakeRoot());
  const w = 16, h = 16, data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([(i * 53) % 256, (i * 97) % 256, (i * 31) % 256, 255], i * 4);
  const res = kit._removeBackground(data, w, h);
  assert.equal(res.keyed, false);
  assert.ok(res.borderUniformity < 0.55);
});

test('contract merges game state with render telemetry the game cannot fake without drawing', () => {
  const root = fakeRoot();
  const kit = installNyaKit(root);
  const sprite = { canvas: { width: 10, height: 10 }, width: 10, height: 10, anchorX: 5, anchorY: 10, qa: { issues: [] } };
  const calls = [];
  const ctx = new Proxy({}, { get: (_, key) => key === 'globalAlpha' ? 1 : (...args) => calls.push(key) , set: () => true });
  kit.draw(ctx, sprite, 10, 10, { type: 'player', state: 'walk' });
  kit.draw(ctx, sprite, 10, 10, { type: 'player', state: 'attack' });
  kit.draw(ctx, 'missing-sprite', 10, 10, { type: 'enemy:hound' });
  kit.sfx('hit');
  const api = kit.contract({ snapshot: () => ({ scene: 'playing', player: { x: 1, y: 2 } }), arrange: name => name === 'low_hp', controls: { attack: 'mouse' }, seed: 7 });
  assert.equal(root.__NYANINJA_GAMEPLAY__, api);
  const snap = api.snapshot();
  assert.equal(snap.render.entityModes.player.mode, 'sprite');
  assert.equal(snap.render.entityModes['enemy:hound'].mode, 'shape');
  assert.deepEqual(snap.render.animStates.player.sort(), ['attack', 'walk']);
  assert.equal(snap.audio.played, 1);
  assert.equal(api.arrange('low_hp'), true);
  assert.equal(api.arrange('boss_arena'), false);
  assert.ok(calls.includes('drawImage'));
});

test('kit source is self-contained, installable and below the workspace write limit', () => {
  const source = gameRuntimeKitSource();
  assert.ok(source.length < 48000);
  assert.equal(GAME_RUNTIME_KIT_PATH, 'nyaninja-kit.js');
  const root = fakeRoot();
  new Function('window', 'globalThis', source)(root, root);
  assert.equal(typeof root.NyaKit.loadSprite, 'function');
  assert.ok(!/\bfetch\(|import\(|XMLHttpRequest/.test(source), 'no network');
});
