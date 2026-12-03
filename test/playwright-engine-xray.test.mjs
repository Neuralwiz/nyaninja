import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPlaywrightEngineXrayAdapter
} from '../src/adapters/game/playwright-engine-xray.mjs';
import { verifyEngineXraySnapshot } from '../src/reality/engine-xray.mjs';

const vector = (x, y, z) => ({ x, y, z });
const rawState = {
  engine: 'NyaNinjaFixture2D', engineVersion: '1',
  tick: 7, timestampMs: 700,
  entities: [
    {
      id: 'player-1', kind: 'player',
      position: vector(2.8, 0, 0), velocity: vector(2, 0, 0),
      scale: vector(1, 1, 1), zDepth: 0,
      collider: { shape: 'sphere', radius: 0.4 }
    },
    {
      id: 'wall-1', kind: 'obstacle',
      position: vector(3, 0, 0), velocity: vector(0, 0, 0),
      scale: vector(1, 1, 1), zDepth: 0,
      collider: { shape: 'aabb', halfExtents: vector(0.5, 1, 1) }
    }
  ],
  collisionEvents: [{
    seq: 2, tick: 7, timestampMs: 700,
    entityA: 'player-1', entityB: 'wall-1', phase: 'begin',
    normal: vector(-1, 0, 0), penetration: 0.7, impulse: 2
  }]
};

test('Playwright Engine-Xray reads exact tick state and renders a digest-bound collider overlay', async () => {
  let rendered = null;
  const page = {
    async evaluate(_fn, args) {
      if (args?.overlay) { rendered = args.overlay; return true; }
      return structuredClone(rawState);
    }
  };
  const adapter = createPlaywrightEngineXrayAdapter({ page });
  const result = await adapter.sample({ tick: 7, timestampMs: 700 });
  assert.equal(verifyEngineXraySnapshot(result.snapshot), true);
  assert.equal(result.snapshot.tick, 7);
  assert.equal(result.snapshot.collisionEvents[0].penetration, 0.7);
  assert.ok(result.overlay.primitives.some(item =>
    item.type === 'collider-wireframe' && item.entityId === 'player-1'));
  assert.ok(result.overlay.primitives.some(item =>
    item.type === 'collision-normal' && item.entityB === 'wall-1'));
  assert.equal(rendered.overlaySha256, result.overlay.overlaySha256);
});

test('Playwright Engine-Xray rejects a page state from another tick or a missing renderer', async () => {
  const page = { evaluate: async () => structuredClone(rawState) };
  const adapter = createPlaywrightEngineXrayAdapter({ page });
  await assert.rejects(adapter.sample({ tick: 8, timestampMs: 700 }),
    /PLAYWRIGHT_ENGINE_XRAY_CLOCK_MISMATCH/);
  const noRenderer = createPlaywrightEngineXrayAdapter({
    page: { evaluate: async (_fn, args) => {
      if (args?.overlay) throw new Error('PLAYWRIGHT_ENGINE_XRAY_RENDERER_UNAVAILABLE');
      return structuredClone(rawState);
    } }
  });
  await assert.rejects(noRenderer.sample({ tick: 7, timestampMs: 700 }),
    /PLAYWRIGHT_ENGINE_XRAY_RENDERER_UNAVAILABLE/);
});
