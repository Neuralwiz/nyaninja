import { createHash } from 'node:crypto';
import { createStuckDetector } from './visual-evidence.mjs';

export const RUNTIME_STATE_GATE_SCHEMA = 'nyaninja/runtime-state-gate/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function validPosition(position) {
  return position && [position.x, position.y, position.z ?? 0].every(Number.isFinite);
}

/**
 * Core-owned deterministic gate. It emits typed observations; it does not decide
 * whether a patch should be promoted. Input and gate events share one eventSeq.
 */
export function createRuntimeStateGate({
  antiHitCooldownMs = 500,
  stuckWindowMs = 1500,
  positionEpsilon = 0.02,
  pixelDiffThreshold = 0.003
} = {}) {
  if (!Number.isFinite(antiHitCooldownMs) || antiHitCooldownMs < 0 || antiHitCooldownMs > 60_000 ||
      !Number.isFinite(stuckWindowMs) || stuckWindowMs < 100 || stuckWindowMs > 60_000 ||
      !Number.isFinite(positionEpsilon) || positionEpsilon < 0 ||
      !Number.isFinite(pixelDiffThreshold) || pixelDiffThreshold < 0) {
    throw new Error('RUNTIME_STATE_GATE_CONFIG_INVALID');
  }

  const stuckDetector = createStuckDetector({
    windowMs: stuckWindowMs, positionEpsilon, pixelDiffThreshold
  });
  let eventSeq = 0;
  let lastTick = -1;
  let lastTimestampMs = -1;
  let previousAttackCount = null;
  let previousAttackAt = null;

  function emit(code, tick, timestampMs, state, details) {
    eventSeq += 1;
    return Object.freeze({
      schema: RUNTIME_STATE_GATE_SCHEMA,
      id: 'runtime-gate-' + code.toLowerCase() + '-' + tick + '-' + eventSeq,
      code, source: 'RuntimeStateGate',
      tick, timestampMs, eventSeq,
      stateDigest: sha256(canonical(state)),
      details: Object.freeze(details ?? {})
    });
  }

  return Object.freeze({
    recordInputEvent({ tick, timestampMs, type, code = null, value = null } = {}) {
      if (!Number.isSafeInteger(tick) || tick < 0 || tick < lastTick ||
          !Number.isFinite(timestampMs) || timestampMs < lastTimestampMs ||
          typeof type !== 'string' || !type.trim() || type.length > 80 ||
          (code != null && (typeof code !== 'string' || code.length > 80)) ||
          (typeof value === 'number' && !Number.isFinite(value))) {
        throw new Error('RUNTIME_STATE_GATE_INPUT_EVENT_INVALID');
      }
      eventSeq += 1;
      return Object.freeze({
        seq: eventSeq, tick, timestampMs, type,
        code, value
      });
    },

    evaluate({
      tick, timestampMs, state, telemetry, frame,
      movementHeld = false, position = null
    } = {}) {
      if (!Number.isSafeInteger(tick) || tick < 0 || tick <= lastTick ||
          !Number.isFinite(timestampMs) || timestampMs <= lastTimestampMs ||
          !state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('RUNTIME_STATE_GATE_SAMPLE_INVALID');
      }
      const events = [];
      const mismatches = [];
      if (state.tick != null && state.tick !== tick) mismatches.push('state.tick');
      if (telemetry && (telemetry.tick !== tick || telemetry.timestampMs !== timestampMs)) {
        mismatches.push('telemetry.clock');
      }
      if (frame && ((frame.tick != null && frame.tick !== tick) ||
          (frame.timestampMs != null && frame.timestampMs !== timestampMs))) {
        mismatches.push('frame.clock');
      }
      if (mismatches.length) {
        events.push(emit('RUNTIME_DESYNC', tick, timestampMs, state, { mismatches }));
      }

      const attackCount = Number.isSafeInteger(state.attacks)
        ? state.attacks
        : Number.isSafeInteger(state.player?.attacks) ? state.player.attacks : null;
      const attackAt = Number.isFinite(state.lastAttackAt) ? state.lastAttackAt : timestampMs;
      if (attackCount != null) {
        if (previousAttackCount != null && attackCount < previousAttackCount) {
          events.push(emit('RUNTIME_DESYNC', tick, timestampMs, state, {
            mismatches: ['attack-count-regressed'], previousAttackCount, attackCount
          }));
        } else if (previousAttackCount != null && attackCount > previousAttackCount) {
          const attacksThisTick = attackCount - previousAttackCount;
          const intervalMs = previousAttackAt == null ? null : attackAt - previousAttackAt;
          if (attacksThisTick > 1 || (intervalMs != null && intervalMs < antiHitCooldownMs)) {
            events.push(emit('ANTI_HIT_FAILURE', tick, timestampMs, state, {
              attacksThisTick, intervalMs, requiredCooldownMs: antiHitCooldownMs
            }));
          }
          previousAttackAt = attackAt;
        } else if (previousAttackCount == null && attackCount > 0) {
          previousAttackAt = attackAt;
        }
        previousAttackCount = attackCount;
      }

      if (movementHeld && validPosition(position) && frame) {
        const stuck = stuckDetector.update({
          timestampMs, movementHeld, position, frame
        });
        if (stuck.status === 'stuck_suspected') {
          events.push(emit('RUNTIME_STUCK', tick, timestampMs, state, {
            elapsedMs: stuck.elapsedMs, distance: stuck.distance,
            pixelDiff: stuck.pixelDiff, thresholds: stuck.thresholds
          }));
        }
      } else if (!movementHeld) {
        stuckDetector.reset();
      }

      lastTick = tick;
      lastTimestampMs = timestampMs;
      return Object.freeze({
        schema: RUNTIME_STATE_GATE_SCHEMA,
        status: events.length ? 'triggered' : 'clear',
        tick, timestampMs, events: Object.freeze(events)
      });
    },

    reset() {
      eventSeq = 0;
      lastTick = -1;
      lastTimestampMs = -1;
      previousAttackCount = null;
      previousAttackAt = null;
      stuckDetector.reset();
    },

    get stats() {
      return Object.freeze({ eventSeq, lastTick, lastTimestampMs });
    }
  });
}
