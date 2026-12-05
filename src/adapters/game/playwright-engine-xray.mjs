import { createHash } from 'node:crypto';
import { validateAdapterDeclaration } from '../../core/adapter-contract.mjs';
import {
  createEngineXrayCapabilities, createEngineXraySnapshot,
  createEngineXrayOverlay, verifyEngineXraySnapshot
} from '../../reality/engine-xray.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

const fixtureReadState = ({ page }) => page.evaluate(() => {
  if (!window.__NINJA_GAME__ ||
      typeof window.__NINJA_GAME__.getEngineXrayState !== 'function') {
    throw new Error('PLAYWRIGHT_ENGINE_XRAY_STATE_UNAVAILABLE');
  }
  return window.__NINJA_GAME__.getEngineXrayState();
});

const fixtureRenderOverlay = async ({ page, overlay }) => page.evaluate(({ overlay: value }) => {
  if (typeof window.__NINJA_GAME__?.renderXrayOverlay !== 'function') {
    throw new Error('PLAYWRIGHT_ENGINE_XRAY_RENDERER_UNAVAILABLE');
  }
  window.__NINJA_GAME__.renderXrayOverlay(value);
  return {
    rendered: true,
    tick: value.tick,
    overlaySha256: value.overlaySha256
  };
}, { overlay });

/**
 * Playwright transport for the Engine-Truth contract.
 *
 * The generic NyaNinja adapter contract is the single capability declaration.
 * The X-ray capability object embedded in a snapshot is a domain-specific,
 * mechanically-derived projection of that declaration, not a second authority.
 *
 * Production integrations inject engine-owned readState/renderOverlay
 * functions. The default bridge remains the deterministic NyaNinja fixture.
 * No engine package is imported into the deterministic Reality core.
 */
export function createPlaywrightEngineXrayAdapter({
  page,
  adapterId = 'nyaninja/playwright-canvas-2d-v1',
  engine = 'NyaNinjaFixture2D',
  engineVersion = '1',
  capabilities: capabilityFlags = {},
  readState = fixtureReadState,
  renderOverlay = fixtureRenderOverlay
} = {}) {
  if (!page || typeof readState !== 'function' || typeof renderOverlay !== 'function') {
    throw new Error('PLAYWRIGHT_ENGINE_XRAY_CONFIG_INVALID');
  }
  const flags = {
    colliders: capabilityFlags.supportsColliders ?? true,
    collisionEvents: capabilityFlags.supportsCollisionEvents ?? true,
    raycasts: capabilityFlags.supportsRaycasts ?? false,
    velocityVectors: capabilityFlags.supportsVelocityVectors ?? true,
    depth: capabilityFlags.supportsDepth ?? true
  };
  if (!Object.values(flags).every(value => typeof value === 'boolean')) {
    throw new Error('PLAYWRIGHT_ENGINE_XRAY_CAPABILITIES_INVALID');
  }

  const declaredCapabilities = [
    { id: 'engine-xray.authoritative-state', status: 'supported' },
    { id: 'engine-xray.deterministic-snapshot', status: 'supported' },
    { id: 'engine-xray.read-only', status: 'supported' },
    ...Object.entries(flags).map(([name, supported]) => ({
      id: 'engine-xray.' + ({
        colliders: 'colliders',
        collisionEvents: 'collision-events',
        raycasts: 'raycasts',
        velocityVectors: 'velocity-vectors',
        depth: 'depth'
      })[name],
      status: supported ? 'supported' : 'unsupported',
      ...(!supported ? { reason: 'This adapter does not expose authoritative ' + name + ' data.' } : {})
    }))
  ];
  const limitations = [
    'Capability declarations are not attestation; Core-owned runtime conformance probes are required.',
    ...declaredCapabilities.filter(item => item.status === 'unsupported').map(item => item.reason)
  ];
  const contract = Object.freeze({
    schema: 'nyaninja/adapter-contract/v1',
    adapterId,
    version: '1.0.0',
    operations: [{ id: 'engine-xray.sample', method: 'sample' }],
    capabilities: declaredCapabilities,
    limitations
  });
  const xrayCapabilities = createEngineXrayCapabilities({
    adapterId, engine, engineVersion,
    authoritativeStateRead: true, deterministic: true, readOnly: true,
    supportsColliders: flags.colliders,
    supportsCollisionEvents: flags.collisionEvents,
    supportsRaycasts: flags.raycasts,
    supportsVelocityVectors: flags.velocityVectors,
    supportsDepth: flags.depth
  });

  const adapter = {
    contract,
    capabilities: xrayCapabilities,
    async sample({ tick, timestampMs } = {}) {
      if (!Number.isSafeInteger(tick) || tick < 0 ||
          !Number.isFinite(timestampMs) || timestampMs < 0) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_CLOCK_INVALID');
      }
      const raw = await readState({ page, tick, timestampMs });
      if (!raw || raw.tick !== tick || raw.timestampMs !== timestampMs ||
          !Array.isArray(raw.entities) || !Array.isArray(raw.collisionEvents)) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_CLOCK_MISMATCH');
      }
      if (raw.engine !== engine) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_ENGINE_MISMATCH');
      }
      if (raw.engineVersion !== engineVersion) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_ENGINE_VERSION_MISMATCH');
      }
      const worldDigest = sha256(canonical({
        engine, engineVersion, tick: raw.tick, timestampMs: raw.timestampMs,
        entities: raw.entities, collisionEvents: raw.collisionEvents
      }));
      const snapshot = createEngineXraySnapshot({
        capabilities: xrayCapabilities, tick, timestampMs, worldDigest,
        entities: raw.entities, collisionEvents: raw.collisionEvents,
        rays: Array.isArray(raw.rays) ? raw.rays : []
      });
      if (!verifyEngineXraySnapshot(snapshot)) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_SNAPSHOT_INVALID');
      }
      const overlay = createEngineXrayOverlay(snapshot);
      const rendered = await renderOverlay({ page, overlay, snapshot });
      if (!rendered || rendered.rendered !== true || rendered.tick !== tick ||
          rendered.overlaySha256 !== overlay.overlaySha256) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_OVERLAY_RENDER_UNVERIFIED');
      }
      return Object.freeze({ snapshot, overlay, renderReceipt: Object.freeze({ ...rendered }) });
    }
  };
  validateAdapterDeclaration(adapter);
  return Object.freeze(adapter);
}
