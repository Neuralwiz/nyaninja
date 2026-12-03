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

const capabilities = createEngineXrayCapabilities({
  adapterId: 'nyaninja/playwright-canvas-2d-v1',
  engine: 'NyaNinjaFixture2D',
  engineVersion: '1',
  authoritativeStateRead: true,
  deterministic: true,
  readOnly: true,
  supportsColliders: true,
  supportsCollisionEvents: true,
  supportsRaycasts: false,
  supportsVelocityVectors: true,
  supportsDepth: true
});

/**
 * Read the fixture's engine-owned state at an exact tick, normalize it through
 * the Engine-XRay contract, then ask the fixture renderer to draw that overlay
 * before the paired canvas capture. This adapter does not infer state from pixels.
 */
export function createPlaywrightEngineXrayAdapter({ page } = {}) {
  if (!page || typeof page.evaluate !== 'function') {
    throw new Error('PLAYWRIGHT_ENGINE_XRAY_CONFIG_INVALID');
  }

  return Object.freeze({
    async sample({ tick, timestampMs } = {}) {
      if (!Number.isSafeInteger(tick) || tick < 0 ||
          !Number.isFinite(timestampMs) || timestampMs < 0) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_CLOCK_INVALID');
      }
      const raw = await page.evaluate(() => {
        if (!window.__NINJA_GAME__ ||
            typeof window.__NINJA_GAME__.getEngineXrayState !== 'function') {
          throw new Error('PLAYWRIGHT_ENGINE_XRAY_STATE_UNAVAILABLE');
        }
        return window.__NINJA_GAME__.getEngineXrayState();
      });
      if (!raw || raw.tick !== tick || raw.timestampMs !== timestampMs ||
          !Array.isArray(raw.entities) || !Array.isArray(raw.collisionEvents)) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_CLOCK_MISMATCH');
      }
      const worldDigest = sha256(canonical({
        engine: raw.engine, engineVersion: raw.engineVersion,
        tick: raw.tick, timestampMs: raw.timestampMs,
        entities: raw.entities, collisionEvents: raw.collisionEvents
      }));
      const snapshot = createEngineXraySnapshot({
        capabilities, tick, timestampMs, worldDigest,
        entities: raw.entities,
        collisionEvents: raw.collisionEvents,
        rays: []
      });
      if (!verifyEngineXraySnapshot(snapshot)) {
        throw new Error('PLAYWRIGHT_ENGINE_XRAY_SNAPSHOT_INVALID');
      }
      const overlay = createEngineXrayOverlay(snapshot);
      await page.evaluate(({ overlay }) => {
        if (typeof window.__NINJA_GAME__?.renderXrayOverlay !== 'function') {
          throw new Error('PLAYWRIGHT_ENGINE_XRAY_RENDERER_UNAVAILABLE');
        }
        window.__NINJA_GAME__.renderXrayOverlay(overlay);
      }, { overlay });
      return Object.freeze({ snapshot, overlay });
    }
  });
}
