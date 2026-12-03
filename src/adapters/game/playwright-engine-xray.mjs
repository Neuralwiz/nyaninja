import { createHash } from 'node:crypto';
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
 * Production game integrations inject readState/renderOverlay functions that
 * read their engine-owned state and draw the supplied overlay. The default
 * bridge remains the deterministic NyaNinja fixture. No engine package is
 * imported here, so Three.js/Rapier/Godot integrations stay host-side adapters.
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
  const capabilities = createEngineXrayCapabilities({
    adapterId, engine, engineVersion,
    authoritativeStateRead: true, deterministic: true, readOnly: true,
    supportsColliders: capabilityFlags.supportsColliders ?? true,
    supportsCollisionEvents: capabilityFlags.supportsCollisionEvents ?? true,
    supportsRaycasts: capabilityFlags.supportsRaycasts ?? false,
    supportsVelocityVectors: capabilityFlags.supportsVelocityVectors ?? true,
    supportsDepth: capabilityFlags.supportsDepth ?? true
  });

  return Object.freeze({
    capabilities,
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
      if (raw.engine != null && raw.engine !== engine) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_ENGINE_MISMATCH');
      }
      if (raw.engineVersion != null && raw.engineVersion !== engineVersion) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_ENGINE_VERSION_MISMATCH');
      }
      const worldDigest = sha256(canonical({
        engine, engineVersion, tick: raw.tick, timestampMs: raw.timestampMs,
        entities: raw.entities, collisionEvents: raw.collisionEvents
      }));
      const snapshot = createEngineXraySnapshot({
        capabilities, tick, timestampMs, worldDigest,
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
  });
}
