import { createHash } from 'node:crypto';

export const RUNTIME_CAPTURE_SCHEMA = 'nyaninja/runtime-capture/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const TRIGGER_CODES = new Set(['RUNTIME_STUCK', 'RUNTIME_DESYNC', 'ANTI_HIT_FAILURE']);

function assertFrame(frame) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) ||
      frame.width < 1 || frame.height < 1 ||
      !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) ||
      frame.data.byteLength !== frame.width * frame.height * 4) {
    throw new Error('RUNTIME_CAPTURE_FRAME_INVALID');
  }
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function normalizeEngineXrayReference(value, tick, timestampMs) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      value.mode !== 'engine_truth' || value.tick !== tick ||
      value.timestampMs !== timestampMs ||
      !digestPattern.test(value.snapshotSha256 ?? '') ||
      !digestPattern.test(value.overlaySha256 ?? '')) {
    throw new Error('RUNTIME_CAPTURE_ENGINE_XRAY_REFERENCE_INVALID');
  }
  return Object.freeze({
    mode: 'engine_truth', tick, timestampMs,
    snapshotSha256: value.snapshotSha256,
    overlaySha256: value.overlaySha256
  });
}

function normalizeFrameArtifactReference(value, tick, timestampMs) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      value.format !== 'image/png' || value.tick !== tick ||
      value.timestampMs !== timestampMs ||
      !digestPattern.test(value.sha256 ?? '') ||
      !Number.isSafeInteger(value.byteLength) || value.byteLength < 64 ||
      value.byteLength > 8 * 1024 * 1024) {
    throw new Error('RUNTIME_CAPTURE_FRAME_ARTIFACT_REFERENCE_INVALID');
  }
  return Object.freeze({
    format: 'image/png', tick, timestampMs,
    sha256: value.sha256, byteLength: value.byteLength
  });
}

function normalizeInputEvents(events, tick, timestampMs, lastEventSeq) {
  if (!Array.isArray(events) || events.length > 64) throw new Error('RUNTIME_CAPTURE_INPUT_EVENTS_INVALID');
  let sequence = lastEventSeq;
  return events.map(event => {
    if (!event || !Number.isSafeInteger(event.seq) || event.seq <= sequence ||
        event.tick !== tick || event.timestampMs !== timestampMs ||
        typeof event.type !== 'string' || !event.type.trim() || event.type.length > 80) {
      throw new Error('RUNTIME_CAPTURE_INPUT_EVENT_INVALID');
    }
    sequence = event.seq;
    return Object.freeze({
      seq: event.seq, tick, timestampMs, type: event.type,
      code: typeof event.code === 'string' ? event.code.slice(0, 80) : null,
      value: event.value == null || ['string', 'number', 'boolean'].includes(typeof event.value)
        ? event.value ?? null : null
    });
  });
}

/**
 * Deterministic, in-memory pre/post-roll capture buffer. It accepts authoritative
 * RuntimeStateGate trigger events; it does not infer a failure from pixels.
 */
export function createRuntimeTriggeredCaptureBuffer({
  capacity = 180, preRollMs = 2000, postRollMs = 1000,
  maxPendingCaptures = 4, maxFrameBytes = 4 * 1024 * 1024,
  maxRetainedBytes = 128 * 1024 * 1024
} = {}) {
  if (!Number.isInteger(capacity) || capacity < 4 || capacity > 600 ||
      !Number.isFinite(preRollMs) || preRollMs < 0 || preRollMs > 30_000 ||
      !Number.isFinite(postRollMs) || postRollMs < 0 || postRollMs > 30_000 ||
      !Number.isInteger(maxPendingCaptures) || maxPendingCaptures < 1 || maxPendingCaptures > 8 ||
      !Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 4 || maxFrameBytes > 16 * 1024 * 1024 ||
      !Number.isSafeInteger(maxRetainedBytes) || maxRetainedBytes < maxFrameBytes ||
      maxRetainedBytes > 512 * 1024 * 1024) {
    throw new Error('RUNTIME_CAPTURE_CONFIG_INVALID');
  }

  const ring = [];
  const pending = [];
  const seenCaptureIds = new Set();
  let lastTick = -1;
  let lastTimestampMs = -1;
  let lastEventSeq = -1;
  let retainedBytes = 0;
  let frameDimensions = null;

  function recalculateRetainedBytes() {
    const unique = new Set(ring);
    for (const capture of pending) for (const sample of capture.samples) unique.add(sample);
    retainedBytes = [...unique].reduce((sum, sample) => sum + sample.byteLength, 0);
    return retainedBytes;
  }

  function buildCapture(capture) {
    const frames = capture.samples.map(sample => Object.freeze({
      tick: sample.tick, timestampMs: sample.timestampMs,
      width: sample.frame.width, height: sample.frame.height,
      sha256: sample.frameSha256, data: sample.frame.data
    }));
    const inputEvents = capture.samples.flatMap(sample => sample.inputEvents);
    const timeline = capture.samples.map(sample => {
      const currentEvents = sample.inputEvents;
      const latestEventSeq = sample.tick === capture.trigger.tick ? capture.trigger.eventSeq :
        currentEvents.length ? currentEvents.at(-1).seq : sample.eventSeq;
      return Object.freeze({
        tick: sample.tick,
        timestampMs: sample.timestampMs,
        eventSeq: latestEventSeq,
        gateTrigger: sample.tick === capture.trigger.tick ? {
          code: capture.trigger.code, eventSeq: capture.trigger.eventSeq,
          stateDigest: capture.trigger.stateDigest
        } : null,
        input: currentEvents.map(event => event.type + (event.code ? ':' + event.code : '')),
        fps: Number.isFinite(sample.telemetry?.renderer?.fps) ? sample.telemetry.renderer.fps : null,
        position: sample.telemetry?.player?.position ?? null,
        velocity: sample.telemetry?.player?.velocity ?? null,
        collisionEvents: Array.isArray(sample.telemetry?.collisionEvents)
          ? sample.telemetry.collisionEvents.slice(0, 32) : [],
        engineXray: sample.telemetry?.engineXray ?? null,
        frameArtifact: sample.telemetry?.frameArtifact ?? null
      });
    });
    const body = {
      schema: RUNTIME_CAPTURE_SCHEMA,
      captureId: capture.trigger.id,
      trigger: capture.trigger,
      frameCount: frames.length,
      inputEventCount: inputEvents.length,
      firstTick: frames[0].tick,
      lastTick: frames.at(-1).tick,
      firstTimestampMs: frames[0].timestampMs,
      lastTimestampMs: frames.at(-1).timestampMs,
      frames: frames.map(({ tick, timestampMs, width, height, sha256: frameSha256 }) => ({
        tick, timestampMs, width, height, sha256: frameSha256
      })),
      inputEvents,
      timeline
    };
    const hash = createHash('sha256');
    hash.update(canonical(body));
    for (const frame of frames) hash.update(frame.data);
    return Object.freeze({
      ...body,
      frames: Object.freeze(frames),
      inputEvents: Object.freeze(inputEvents),
      timeline: Object.freeze(timeline),
      evidenceSha256: hash.digest('hex')
    });
  }

  return Object.freeze({
    push({ tick, timestampMs, frame, telemetry = {}, inputEvents = [] } = {}) {
      assertFrame(frame);
      if (!Number.isSafeInteger(tick) || tick < 0 || tick <= lastTick ||
          !Number.isFinite(timestampMs) || timestampMs <= lastTimestampMs ||
          frame.data.byteLength > maxFrameBytes ||
          telemetry?.tick !== tick || telemetry?.timestampMs !== timestampMs) {
        throw new Error('RUNTIME_CAPTURE_SAMPLE_INVALID');
      }
      if (frameDimensions && (frame.width !== frameDimensions.width || frame.height !== frameDimensions.height)) {
        throw new Error('RUNTIME_CAPTURE_DIMENSIONS_CHANGED');
      }
      const normalizedEvents = normalizeInputEvents(inputEvents, tick, timestampMs, lastEventSeq);
      const nextEventSeq = normalizedEvents.length ? normalizedEvents.at(-1).seq : lastEventSeq;
      const storedFrame = new Uint8ClampedArray(frame.data);
      let telemetryCopy;
      try {
        const serializedTelemetry = JSON.stringify(telemetry);
        if (typeof serializedTelemetry !== 'string' || Buffer.byteLength(serializedTelemetry, 'utf8') > 16 * 1024) {
          throw new Error('RUNTIME_CAPTURE_TELEMETRY_TOO_LARGE');
        }
        telemetryCopy = JSON.parse(serializedTelemetry);
      } catch (error) {
        if (error?.message === 'RUNTIME_CAPTURE_TELEMETRY_TOO_LARGE') throw error;
        throw new Error('RUNTIME_CAPTURE_TELEMETRY_INVALID');
      }
      telemetryCopy.engineXray = normalizeEngineXrayReference(
        telemetryCopy.engineXray, tick, timestampMs
      );
      telemetryCopy.frameArtifact = normalizeFrameArtifactReference(
        telemetryCopy.frameArtifact, tick, timestampMs
      );
      const sample = {
        tick, timestampMs,
        frame: { width: frame.width, height: frame.height, data: storedFrame },
        frameSha256: sha256(storedFrame),
        byteLength: storedFrame.byteLength,
        telemetry: telemetryCopy,
        inputEvents: normalizedEvents,
        eventSeq: nextEventSeq
      };
      const evicted = ring.length >= capacity ? ring[0] : null;
      ring.push(sample);
      if (evicted) ring.shift();
      for (const capture of pending) {
        if (tick > capture.trigger.tick) capture.samples.push(sample);
      }
      if (recalculateRetainedBytes() > maxRetainedBytes) {
        ring.pop();
        if (evicted) ring.unshift(evicted);
        for (const capture of pending) {
          if (capture.samples.at(-1) === sample) capture.samples.pop();
        }
        recalculateRetainedBytes();
        throw new Error('RUNTIME_CAPTURE_MEMORY_BUDGET_EXCEEDED');
      }
      lastTick = tick;
      lastTimestampMs = timestampMs;
      frameDimensions ??= { width: frame.width, height: frame.height };
      lastEventSeq = nextEventSeq;
      const completed = [];
      for (let index = pending.length - 1; index >= 0; index--) {
        const capture = pending[index];
        if (timestampMs >= capture.trigger.timestampMs + postRollMs) {
          completed.push(buildCapture(capture));
          pending.splice(index, 1);
        }
      }
      recalculateRetainedBytes();
      return Object.freeze({
        accepted: true,
        completed: Object.freeze(completed.reverse())
      });
    },

    trigger(trigger) {
      if (typeof trigger?.id === 'string' && seenCaptureIds.has(trigger.id)) {
        throw new Error('RUNTIME_CAPTURE_TRIGGER_DUPLICATE');
      }
      if (!trigger || typeof trigger.id !== 'string' || !trigger.id.trim() ||
          trigger.id.length > 128 || !TRIGGER_CODES.has(trigger.code) ||
          !Number.isSafeInteger(trigger.tick) || !Number.isFinite(trigger.timestampMs) ||
          !Number.isSafeInteger(trigger.eventSeq) || trigger.eventSeq <= lastEventSeq ||
          !digestPattern.test(trigger.stateDigest ?? '') ||
          trigger.source !== 'RuntimeStateGate') {
        throw new Error('RUNTIME_CAPTURE_TRIGGER_INVALID');
      }
      if (pending.length >= maxPendingCaptures) throw new Error('RUNTIME_CAPTURE_PENDING_LIMIT');
      const index = ring.findIndex(sample => sample.tick === trigger.tick);
      if (index < 0 || ring[index].timestampMs !== trigger.timestampMs) {
        throw new Error('RUNTIME_CAPTURE_TRIGGER_SAMPLE_MISSING');
      }
      const triggerSample = ring[index];
      const preRollStart = trigger.timestampMs - preRollMs;
      const preRoll = ring.slice(0, index + 1).filter(sample => sample.timestampMs >= preRollStart);
      const minimumPreRollFrames = preRollMs === 0 ? 1 : 2;
      if (preRoll.length < minimumPreRollFrames || preRoll[0].timestampMs > preRollStart) {
        return Object.freeze({
          status: 'pre_roll_unavailable',
          availableMs: trigger.timestampMs - (preRoll[0]?.timestampMs ?? trigger.timestampMs),
          requiredMs: preRollMs
        });
      }
      if (trigger.details != null && Buffer.byteLength(JSON.stringify(trigger.details), 'utf8') > 4096) {
        throw new Error('RUNTIME_CAPTURE_TRIGGER_DETAILS_TOO_LARGE');
      }
      const normalizedTrigger = Object.freeze({
        id: trigger.id, code: trigger.code, source: trigger.source,
        trust: 'unverified_gate_declaration',
        tick: trigger.tick, timestampMs: trigger.timestampMs,
        eventSeq: trigger.eventSeq, stateDigest: trigger.stateDigest,
        details: trigger.details == null ? null : structuredClone(trigger.details)
      });
      const capture = { trigger: normalizedTrigger, samples: preRoll };
      seenCaptureIds.add(trigger.id);
      lastEventSeq = trigger.eventSeq;
      if (postRollMs === 0) return Object.freeze({ status: 'captured', evidence: buildCapture(capture) });
      pending.push(capture);
      if (recalculateRetainedBytes() > maxRetainedBytes) {
        pending.pop();
        seenCaptureIds.delete(trigger.id);
        throw new Error('RUNTIME_CAPTURE_MEMORY_BUDGET_EXCEEDED');
      }
      return Object.freeze({
        status: 'capturing',
        captureId: trigger.id,
        remainingMs: postRollMs,
        preRollFrames: preRoll.length
      });
    },

    get stats() {
      return Object.freeze({
        bufferedFrames: ring.length,
        pendingCaptures: pending.length,
        retainedBytes,
        lastTick,
        lastEventSeq
      });
    }
  });
}
