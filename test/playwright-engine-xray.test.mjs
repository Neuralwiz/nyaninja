import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPlaywrightEngineXrayAdapter
} from '../src/adapters/game/playwright-engine-xray.mjs';
import { verifyEngineXraySnapshot } from '../src/reality/engine-xray.mjs';
import { validateAdapterDeclaration } from '../src/core/adapter-contract.mjs';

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
      if (args?.overlay) { rendered = args.overlay; return { rendered: true, tick: args.overlay.tick, overlaySha256: args.overlay.overlaySha256 }; }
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


test('Playwright Engine-Xray accepts an injected engine bridge without fixture globals', async () => {
  let renderReceipt = null;
  const adapter = createPlaywrightEngineXrayAdapter({
    page: { engineHandle: 'mock-three-runtime' },
    adapterId: 'nyaninja/playwright-three-rapier-v1',
    engine: 'Three.js+Rapier',
    engineVersion: '0.180.0+0.30.0',
    capabilities: { supportsRaycasts: true },
    readState: async ({ page, tick, timestampMs }) => {
      assert.equal(page.engineHandle, 'mock-three-runtime');
      assert.equal(tick, 7);
      assert.equal(timestampMs, 700);
      return { ...structuredClone(rawState), engine: 'Three.js+Rapier', engineVersion: '0.180.0+0.30.0' };
    },
    renderOverlay: async ({ overlay }) => {
      renderReceipt = {
        rendered: true, tick: overlay.tick, overlaySha256: overlay.overlaySha256,
        renderer: 'mock-three-debug-pass'
      };
      return renderReceipt;
    }
  });
  const result = await adapter.sample({ tick: 7, timestampMs: 700 });
  assert.equal(adapter.capabilities.adapterId, 'nyaninja/playwright-three-rapier-v1');
  assert.equal(adapter.capabilities.supportsRaycasts, true);
  assert.equal(result.snapshot.worldDigest.length, 64);
  assert.deepEqual(result.renderReceipt, renderReceipt);
});

test('Playwright Engine-Xray rejects a renderer acknowledgement for another overlay', async () => {
  const adapter = createPlaywrightEngineXrayAdapter({
    page: {},
    readState: async () => structuredClone(rawState),
    renderOverlay: async () => ({ rendered: true, tick: 7, overlaySha256: '0'.repeat(64) })
  });
  await assert.rejects(adapter.sample({ tick: 7, timestampMs: 700 }),
    /PLAYWRIGHT_ENGINE_XRAY_OVERLAY_RENDER_UNVERIFIED/);
});


test('Playwright Engine-Xray requires explicit engine and version identity', async () => {
  const { engine: _engine, engineVersion: _version, ...unidentified } = structuredClone(rawState);
  const adapter = createPlaywrightEngineXrayAdapter({
    page: {},
    readState: async () => unidentified,
    renderOverlay: async ({ overlay }) => ({
      rendered: true, tick: overlay.tick, overlaySha256: overlay.overlaySha256
    })
  });
  await assert.rejects(adapter.sample({ tick: 7, timestampMs: 700 }),
    /PLAYWRIGHT_ENGINE_XRAY_ENGINE_MISMATCH/);
});


test('Engine-Xray uses the canonical generic adapter contract as its sole capability declaration', () => {
  const adapter = createPlaywrightEngineXrayAdapter({
    page: {},
    adapterId: 'nyaninja/test-engine-xray',
    capabilities: { supportsRaycasts: false, supportsDepth: true }
  });
  const declaration = validateAdapterDeclaration(adapter);
  assert.equal(declaration.trust, 'unverified_self_declaration');
  assert.equal(declaration.adapterId, 'nyaninja/test-engine-xray');
  assert.deepEqual(declaration.operations, [{ id: 'engine-xray.sample', method: 'sample' }]);
  assert.equal(declaration.capabilities.find(x => x.id === 'engine-xray.raycasts').status, 'unsupported');
  assert.match(declaration.capabilities.find(x => x.id === 'engine-xray.raycasts').reason,
    /does not expose authoritative raycasts/);
  assert.equal(adapter.capabilities.supportsRaycasts, false);
  assert.ok(declaration.limitations.some(x => x.includes('not attestation')));
});

test('Engine-Xray rejects non-boolean capability declarations before creating an adapter', () => {
  assert.throws(() => createPlaywrightEngineXrayAdapter({
    page: {}, capabilities: { supportsRaycasts: 'yes' }
  }), /PLAYWRIGHT_ENGINE_XRAY_CAPABILITIES_INVALID/);
});
