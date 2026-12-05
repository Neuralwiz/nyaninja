import { createHash } from 'node:crypto';

export const VISUAL_EVIDENCE_SCHEMA = 'nyaninja/visual-evidence/v1';
const digest = value => createHash('sha256').update(value).digest('hex');
const finite = value => Number.isFinite(value);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function assertFrame(frame) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) ||
      frame.width < 1 || frame.height < 1 || !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) ||
      frame.data.length !== frame.width * frame.height * 4) {
    throw new Error('VISUAL_FRAME_INVALID');
  }
}
function luminance(r, g, b) { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
function pixelStats(data, width, height, bounds) {
  const values = [], saturations = [];
  const x0 = clamp(Math.floor(bounds?.x ?? 0), 0, width);
  const y0 = clamp(Math.floor(bounds?.y ?? 0), 0, height);
  const x1 = clamp(Math.ceil((bounds?.x ?? 0) + (bounds?.width ?? width)), 0, width);
  const y1 = clamp(Math.ceil((bounds?.y ?? 0) + (bounds?.height ?? height)), 0, height);
  if (x1 <= x0 || y1 <= y0) throw new Error('PIXEL_BOUNDS_INVALID');
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * width + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    values.push(luminance(r, g, b));
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    saturations.push(max === 0 ? 0 : (max - min) / max);
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return { meanLuminance: mean / 255, luminanceStdDev: Math.sqrt(variance) / 255,
    meanSaturation: saturations.reduce((a, b) => a + b, 0) / saturations.length, pixels: values.length };
}
function meanAbsolutePixelDiff(a, b) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('PIXEL_DIFF_DIMENSIONS_MISMATCH');
  let total = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    total += (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) +
      Math.abs(a.data[i + 2] - b.data[i + 2])) / (3 * 255);
  }
  return total / (a.width * a.height);
}

/** Deterministic, dependency-free pixel checks. Thresholds are diagnostics, never universal art-quality truth. */
export function analyzeFramePixels({ frame, playerBounds, lowContrastStdDev = 0.075, separationThreshold = 0.08 } = {}) {
  assertFrame(frame);
  const whole = pixelStats(frame.data, frame.width, frame.height);
  const player = playerBounds ? pixelStats(frame.data, frame.width, frame.height, playerBounds) : null;
  let separation = null;
  if (playerBounds) {
    const pad = Math.max(2, Math.round(Math.min(playerBounds.width, playerBounds.height) * 0.15));
    const x = clamp(Math.floor(playerBounds.x - pad), 0, frame.width);
    const y = clamp(Math.floor(playerBounds.y - pad), 0, frame.height);
    const right = clamp(Math.ceil(playerBounds.x + playerBounds.width + pad), 0, frame.width);
    const bottom = clamp(Math.ceil(playerBounds.y + playerBounds.height + pad), 0, frame.height);
    let ringLuminance = 0, ringCount = 0;
    for (let py = y; py < bottom; py++) for (let px = x; px < right; px++) {
      if (px >= playerBounds.x && px < playerBounds.x + playerBounds.width &&
          py >= playerBounds.y && py < playerBounds.y + playerBounds.height) continue;
      const src = (py * frame.width + px) * 4;
      ringLuminance += luminance(frame.data[src], frame.data[src + 1], frame.data[src + 2]);
      ringCount++;
    }
    if (ringCount) separation = Math.abs(player.meanLuminance - ringLuminance / ringCount / 255);
  }
  return {
    schema: VISUAL_EVIDENCE_SCHEMA,
    width: frame.width, height: frame.height,
    luminance: { mean: whole.meanLuminance, standardDeviation: whole.luminanceStdDev },
    contrast: { lowGlobalContrast: whole.luminanceStdDev < lowContrastStdDev, threshold: lowContrastStdDev },
    playerReadability: player ? {
      meanLuminance: player.meanLuminance, meanSaturation: player.meanSaturation,
      backgroundLuminanceSeparation: separation,
      lowSeparation: separation !== null && separation < separationThreshold,
      threshold: separationThreshold
    } : null,
    pixelDigest: digest(Buffer.from(frame.data))
  };
}

/** A stuck verdict requires sustained movement input AND both low position and low pixel change. */
export function createStuckDetector({ windowMs = 1500, positionEpsilon = 0.02, pixelDiffThreshold = 0.003 } = {}) {
  let start = null;
  return {
    reset() { start = null; },
    update({ timestampMs, movementHeld, position, frame } = {}) {
      assertFrame(frame);
      if (!finite(timestampMs) || !position || ![position.x, position.y, position.z ?? 0].every(finite)) {
        throw new Error('STUCK_SAMPLE_INVALID');
      }
      if (!movementHeld) { start = null; return { status: 'not_stuck', reason: 'movement_not_held' }; }
      if (!start) { start = { timestampMs, position: { ...position }, frame }; return { status: 'observing', elapsedMs: 0 }; }
      const elapsedMs = timestampMs - start.timestampMs;
      if (elapsedMs < 0) throw new Error('STUCK_TIMESTAMP_REVERSED');
      const dx = position.x - start.position.x, dy = position.y - start.position.y, dz = (position.z ?? 0) - (start.position.z ?? 0);
      const distance = Math.hypot(dx, dy, dz);
      const pixelDiff = meanAbsolutePixelDiff(start.frame, frame);
      if (elapsedMs < windowMs) return { status: 'observing', elapsedMs, distance, pixelDiff };
      const stuck = distance < positionEpsilon && pixelDiff < pixelDiffThreshold;
      const result = { status: stuck ? 'stuck_suspected' : 'movement_observed', elapsedMs, distance, pixelDiff,
        thresholds: { windowMs, positionEpsilon, pixelDiffThreshold } };
      start = { timestampMs, position: { ...position }, frame };
      return result;
    }
  };
}

function copyFrame(frame) {
  assertFrame(frame);
  return { width: frame.width, height: frame.height, data: new Uint8ClampedArray(frame.data) };
}

/** Creates an exact-tick multi-pass packet; passes from different ticks are rejected. */
export function createMultiPassFrame({ tick, timestampMs, passes, telemetry = {} } = {}) {
  if (!Number.isInteger(tick) || !finite(timestampMs) || !passes || !passes.rgb) throw new Error('MULTIPASS_INPUT_INVALID');
  const required = ['rgb', 'physics', 'lighting', 'ai'];
  const normalized = {};
  for (const name of required) {
    const pass = passes[name];
    if (!pass || pass.tick !== tick || pass.timestampMs !== timestampMs) throw new Error('MULTIPASS_FRAME_DESYNC');
    assertFrame(pass);
    if (name !== 'rgb' && (pass.width !== passes.rgb.width || pass.height !== passes.rgb.height)) {
      throw new Error('MULTIPASS_DIMENSIONS_MISMATCH');
    }
    normalized[name] = { ...copyFrame(pass), tick, timestampMs, digest: digest(Buffer.from(pass.data)) };
  }
  return { schema: VISUAL_EVIDENCE_SCHEMA, tick, timestampMs, passes: normalized, telemetry: structuredClone(telemetry) };
}

/** Six event-window frames become a 2x3 RGBA contact sheet without discarding source frames. */
export function createContactSheet({ event, frames, columns = 3, rows = 2 } = {}) {
  if (!event?.type || !Number.isInteger(event.tick) || !Array.isArray(frames) ||
      frames.length !== columns * rows || columns !== 3 || rows !== 2) throw new Error('CONTACT_SHEET_INPUT_INVALID');
  frames.forEach(assertFrame);
  const width = frames[0].width, height = frames[0].height;
  if (frames.some(frame => frame.width !== width || frame.height !== height)) throw new Error('CONTACT_SHEET_DIMENSIONS_MISMATCH');
  const data = new Uint8ClampedArray(width * columns * height * rows * 4);
  frames.forEach((frame, index) => {
    const col = index % columns, row = Math.floor(index / columns);
    for (let y = 0; y < height; y++) {
      const from = y * width * 4, to = ((row * height + y) * width * columns + col * width) * 4;
      data.set(frame.data.subarray(from, from + width * 4), to);
    }
  });
  return {
    schema: VISUAL_EVIDENCE_SCHEMA, event: structuredClone(event),
    width: width * columns, height: height * rows, columns, rows, data,
    frames: frames.map((frame, index) => ({ index, tick: frame.tick, timestampMs: frame.timestampMs,
      offsetMs: frame.timestampMs - event.timestampMs, digest: digest(Buffer.from(frame.data)) }))
  };
}

/** Telemetry is bounded, tick-bound and numeric where numeric semantics are expected. */
export function createTelemetrySnapshot({ tick, timestampMs, input = {}, player = {}, renderer = {}, enemies = [] } = {}) {
  if (!Number.isInteger(tick) || !finite(timestampMs) || !Array.isArray(enemies)) throw new Error('TELEMETRY_INPUT_INVALID');
  const numeric = (value, name) => { if (!finite(value)) throw new Error('TELEMETRY_FIELD_INVALID:' + name); return value; };
  return {
    schema: VISUAL_EVIDENCE_SCHEMA, tick, timestampMs,
    input: { buttons: [...new Set((Array.isArray(input.buttons) ? input.buttons : []).filter(x => typeof x === 'string'))].sort() },
    player: {
      position: { x: numeric(player.position?.x, 'player.x'), y: numeric(player.position?.y, 'player.y'), z: numeric(player.position?.z ?? 0, 'player.z') },
      velocity: { x: numeric(player.velocity?.x ?? 0, 'velocity.x'), y: numeric(player.velocity?.y ?? 0, 'velocity.y'), z: numeric(player.velocity?.z ?? 0, 'velocity.z') },
      hp: numeric(player.hp, 'player.hp'), maxHp: numeric(player.maxHp, 'player.maxHp')
    },
    renderer: {
      fps: numeric(renderer.fps, 'renderer.fps'), frameTimeMs: numeric(renderer.frameTimeMs, 'renderer.frameTimeMs'),
      drawCalls: numeric(renderer.drawCalls, 'renderer.drawCalls'), activeLights: numeric(renderer.activeLights, 'renderer.activeLights')
    },
    enemies: enemies.slice(0, 5).map((enemy, index) => ({
      id: String(enemy.id ?? index), distance: numeric(enemy.distance, 'enemy.distance'),
      state: String(enemy.state ?? 'unknown'), hp: numeric(enemy.hp ?? 0, 'enemy.hp'),
      hitboxOverlap: Boolean(enemy.hitboxOverlap)
    }))
  };
}

export function createVisualEvidenceBundle({ multiPass, contactSheets = [], telemetry, pixelAnalysis = null, comparison = null } = {}) {
  if (multiPass?.tick !== telemetry?.tick || multiPass?.timestampMs !== telemetry?.timestampMs) {
    throw new Error('VISUAL_EVIDENCE_TICK_MISMATCH');
  }
  const body = {
    schema: VISUAL_EVIDENCE_SCHEMA, tick: multiPass.tick, timestampMs: multiPass.timestampMs,
    multiPass, contactSheets: contactSheets.map(sheet => ({ event: sheet.event, width: sheet.width, height: sheet.height, frames: sheet.frames })),
    telemetry, pixelAnalysis, comparison
  };
  return Object.freeze({ ...body, evidenceSha256: digest(JSON.stringify(body)) });
}


/** Event-triggered capture: two pre-event frames, the event frame, then three post-event frames. */
export function createEventCaptureBuffer({ capacity = 24, before = 2, after = 3 } = {}) {
  if (!Number.isInteger(capacity) || capacity < 6 || before !== 2 || after !== 3) throw new Error('EVENT_BUFFER_CONFIG_INVALID');
  const ring = [], pending = [];
  let lastTick = -1, lastTimestamp = -1;
  return {
    push(frame) {
      assertFrame(frame);
      if (!Number.isInteger(frame.tick) || !finite(frame.timestampMs) ||
          frame.tick <= lastTick || frame.timestampMs < lastTimestamp) throw new Error('EVENT_FRAME_ORDER_INVALID');
      const stored = { ...copyFrame(frame), tick: frame.tick, timestampMs: frame.timestampMs };
      lastTick = frame.tick; lastTimestamp = frame.timestampMs;
      ring.push(stored);
      if (ring.length > capacity) ring.shift();
      const completed = [];
      for (let i = pending.length - 1; i >= 0; i--) {
        const item = pending[i];
        if (stored.tick > item.event.tick) item.frames.push(stored);
        if (item.frames.length === before + 1 + after) {
          completed.push({ status: 'captured', sheet: createContactSheet({ event: item.event, frames: item.frames }) });
          pending.splice(i, 1);
        }
      }
      return completed.reverse();
    },
    capture(event) {
      if (!event?.type || !Number.isInteger(event.tick) || !finite(event.timestampMs)) throw new Error('EVENT_INVALID');
      if (pending.some(item => item.event.id && item.event.id === event.id)) throw new Error('EVENT_DUPLICATE');
      const index = ring.findIndex(frame => frame.tick === event.tick);
      if (index < 0 || ring[index].timestampMs !== event.timestampMs) throw new Error('EVENT_FRAME_NOT_FOUND');
      const pre = ring.slice(0, index).slice(-before);
      if (pre.length !== before) throw new Error('EVENT_PRE_ROLL_NOT_READY');
      const frames = [...pre, ring[index]];
      const post = ring.slice(index + 1).filter(frame => frame.tick > event.tick).slice(0, after);
      frames.push(...post);
      if (frames.length === before + 1 + after) {
        return { status: 'captured', sheet: createContactSheet({ event, frames }) };
      }
      pending.push({ event: structuredClone(event), frames });
      return { status: 'capturing', remainingFrames: before + 1 + after - frames.length };
    },
    get size() { return ring.length; }
  };
}

const VISUAL_CRITERIA = new Set(['readability', 'silhouette', 'contrast', 'composition', 'combat-feedback', 'architecture', 'lighting', 'animation']);
/** A/B critique is only valid when baseline and candidate share the same scene/camera/seed/viewport. */
export function createReferenceComparison({ anchor, baseline, candidate, criteria = [] } = {}) {
  const validDigest = value => /^[a-f0-9]{64}$/.test(value ?? '');
  if (!anchor || !validDigest(anchor.sha256) || !baseline || !candidate ||
      !validDigest(baseline.frameSha256) || !validDigest(candidate.frameSha256) ||
      !Array.isArray(criteria) || !criteria.length || criteria.some(item => !VISUAL_CRITERIA.has(item))) {
    throw new Error('VISUAL_COMPARISON_INPUT_INVALID');
  }
  for (const field of ['sceneId', 'cameraId', 'seed', 'viewport']) {
    if (JSON.stringify(baseline[field]) !== JSON.stringify(candidate[field])) throw new Error('VISUAL_COMPARISON_CONTEXT_MISMATCH:' + field);
  }
  return {
    schema: VISUAL_EVIDENCE_SCHEMA,
    anchor: { id: String(anchor.id ?? 'style-anchor'), sha256: anchor.sha256, description: String(anchor.description ?? '') },
    baseline: { revision: String(baseline.revision), frameSha256: baseline.frameSha256, sceneId: baseline.sceneId, cameraId: baseline.cameraId, seed: baseline.seed, viewport: baseline.viewport },
    candidate: { revision: String(candidate.revision), frameSha256: candidate.frameSha256, sceneId: candidate.sceneId, cameraId: candidate.cameraId, seed: candidate.seed, viewport: candidate.viewport },
    criteria: [...new Set(criteria)]
  };
}
