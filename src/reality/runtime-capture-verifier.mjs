import { createHash } from 'node:crypto';
import { RUNTIME_CAPTURE_SCHEMA } from './runtime-capture.mjs';

const digestPattern = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

export function verifyRuntimeCapture(capture) {
  try {
    if (!capture || capture.schema !== RUNTIME_CAPTURE_SCHEMA ||
        typeof capture.captureId !== 'string' || !capture.captureId.trim() ||
        !capture.trigger || capture.trigger.source !== 'RuntimeStateGate' ||
        !digestPattern.test(capture.trigger.stateDigest ?? '') ||
        !Array.isArray(capture.frames) || capture.frames.length < 1 ||
        !Array.isArray(capture.inputEvents) || !Array.isArray(capture.timeline) ||
        capture.timeline.length !== capture.frames.length ||
        capture.frameCount !== capture.frames.length ||
        capture.inputEventCount !== capture.inputEvents.length ||
        !digestPattern.test(capture.evidenceSha256 ?? '')) return false;

    let previousTick = -1, previousTimestamp = -1;
    for (const frame of capture.frames) {
      if (!Number.isSafeInteger(frame.tick) || frame.tick <= previousTick ||
          !Number.isFinite(frame.timestampMs) || frame.timestampMs <= previousTimestamp ||
          !Number.isInteger(frame.width) || !Number.isInteger(frame.height) ||
          !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) ||
          frame.data.byteLength !== frame.width * frame.height * 4 ||
          sha256(frame.data) !== frame.sha256) return false;
      previousTick = frame.tick;
      previousTimestamp = frame.timestampMs;
    }
    const first = capture.frames[0], last = capture.frames.at(-1);
    if (capture.firstTick !== first.tick || capture.lastTick !== last.tick ||
        capture.firstTimestampMs !== first.timestampMs || capture.lastTimestampMs !== last.timestampMs) return false;

    const body = {
      schema: capture.schema, captureId: capture.captureId, trigger: capture.trigger,
      frameCount: capture.frameCount, inputEventCount: capture.inputEventCount,
      firstTick: capture.firstTick, lastTick: capture.lastTick,
      firstTimestampMs: capture.firstTimestampMs, lastTimestampMs: capture.lastTimestampMs,
      frames: capture.frames.map(({ tick, timestampMs, width, height, sha256: frameSha256 }) => ({
        tick, timestampMs, width, height, sha256: frameSha256
      })),
      inputEvents: capture.inputEvents, timeline: capture.timeline
    };
    const hash = createHash('sha256');
    hash.update(canonical(body));
    for (const frame of capture.frames) hash.update(frame.data);
    return hash.digest('hex') === capture.evidenceSha256;
  } catch {
    return false;
  }
}
