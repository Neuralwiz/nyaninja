import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeTriggeredCaptureBuffer } from '../src/reality/runtime-capture.mjs';

const digest = value => value.repeat(64);

function frame(value, width = 4, height = 4) {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(value);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width, height, data };
}

function telemetry(tick, timestampMs, fps = 60) {
  return {
    tick, timestampMs,
    player: { position: { x: tick, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } },
    renderer: { fps },
    collisionEvents: tick === 2 ? [{ type: 'blocked_contact', entityId: 'wall-1' }] : []
  };
}

function sample(tick, timestampMs, value, inputEvents = []) {
  return {
    tick, timestampMs, frame: frame(value),
    telemetry: telemetry(tick, timestampMs),
    inputEvents
  };
}

test('RuntimeStateGate trigger flushes pre-roll, event tick and post-roll with synchronized inputs', () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 12, preRollMs: 1000, postRollMs: 1000,
    maxFrameBytes: 1024, maxRetainedBytes: 8192
  });
  buffer.push(sample(0, 0, 10));
  buffer.push(sample(1, 500, 20, [
    { seq: 1, tick: 1, timestampMs: 500, type: 'keydown', code: 'ArrowRight', value: true }
  ]));
  buffer.push(sample(2, 1000, 30));
  const trigger = {
    id: 'capture-stuck-1', code: 'RUNTIME_STUCK', source: 'RuntimeStateGate',
    tick: 2, timestampMs: 1000, eventSeq: 2, stateDigest: digest('a'),
    details: { movementHeld: true, positionDelta: 0, pixelDelta: 0 }
  };
  assert.deepEqual(buffer.trigger(trigger), {
    status: 'capturing', captureId: 'capture-stuck-1',
    remainingMs: 1000, preRollFrames: 3
  });
  assert.equal(buffer.push(sample(3, 1500, 40, [
    { seq: 3, tick: 3, timestampMs: 1500, type: 'keyup', code: 'ArrowRight', value: false }
  ])).completed.length, 0);
  const completed = buffer.push(sample(4, 2000, 50)).completed;
  assert.equal(completed.length, 1);
  const capture = completed[0];
  assert.equal(capture.schema, 'nyaninja/runtime-capture/v1');
  assert.equal(capture.trigger.code, 'RUNTIME_STUCK');
  assert.equal(capture.trigger.trust, 'unverified_gate_declaration');
  assert.deepEqual(capture.frames.map(item => item.tick), [0, 1, 2, 3, 4]);
  assert.deepEqual(capture.inputEvents.map(item => item.seq), [1, 3]);
  assert.equal(capture.timeline[3].input[0], 'keyup:ArrowRight');
  assert.equal(capture.timeline[2].collisionEvents[0].entityId, 'wall-1');
  assert.equal(capture.timeline[2].eventSeq, 2);
  assert.equal(capture.timeline[2].gateTrigger.code, 'RUNTIME_STUCK');
  assert.equal(capture.evidenceSha256.length, 64);
  assert.equal(buffer.stats.pendingCaptures, 0);
});

test('capture trigger requires authoritative gate identity, exact trigger frame and enough pre-roll', () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({ capacity: 8, preRollMs: 1000, postRollMs: 0 });
  buffer.push(sample(0, 0, 1));
  buffer.push(sample(1, 500, 2));
  assert.equal(buffer.trigger({
    id: 'too-early', code: 'RUNTIME_DESYNC', source: 'RuntimeStateGate',
    tick: 1, timestampMs: 500, eventSeq: 1, stateDigest: digest('b')
  }).status, 'pre_roll_unavailable');
  assert.throws(() => buffer.trigger({
    id: 'bad-source', code: 'RUNTIME_STUCK', source: 'model',
    tick: 1, timestampMs: 500, eventSeq: 1, stateDigest: digest('b')
  }), /RUNTIME_CAPTURE_TRIGGER_INVALID/);
  assert.throws(() => buffer.trigger({
    id: 'missing-frame', code: 'RUNTIME_STUCK', source: 'RuntimeStateGate',
    tick: 9, timestampMs: 900, eventSeq: 1, stateDigest: digest('b')
  }), /RUNTIME_CAPTURE_TRIGGER_SAMPLE_MISSING/);
});

test('input event sequence, tick ordering and frame dimensions fail closed', () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({ capacity: 8, preRollMs: 0, postRollMs: 0 });
  buffer.push(sample(0, 0, 1, [
    { seq: 2, tick: 0, timestampMs: 0, type: 'keydown', code: 'Space' }
  ]));
  assert.throws(() => buffer.push(sample(1, 10, 2, [
    { seq: 2, tick: 1, timestampMs: 10, type: 'keyup', code: 'Space' }
  ])), /RUNTIME_CAPTURE_INPUT_EVENT_INVALID/);
  assert.throws(() => buffer.push(sample(1, 10, 2).frame
    ? { ...sample(1, 10, 2), frame: frame(3, 8, 8) } : null), /RUNTIME_CAPTURE_DIMENSIONS_CHANGED/);
  assert.throws(() => buffer.push(sample(0, 20, 2)), /RUNTIME_CAPTURE_SAMPLE_INVALID/);
});

test('capture buffer enforces retained byte budget without losing the previous ring window', () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 4, preRollMs: 0, postRollMs: 0,
    maxFrameBytes: 64, maxRetainedBytes: 64
  });
  buffer.push(sample(0, 0, 1));
  assert.throws(() => buffer.push(sample(1, 10, 2)), /RUNTIME_CAPTURE_MEMORY_BUDGET_EXCEEDED/);
  assert.equal(buffer.stats.bufferedFrames, 1);
  assert.equal(buffer.stats.lastTick, 0);
  assert.equal(buffer.stats.retainedBytes, 64);
});

test('trigger IDs and event sequences are single-use', () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({ capacity: 8, preRollMs: 0, postRollMs: 0 });
  buffer.push(sample(0, 0, 1));
  const trigger = {
    id: 'desync-1', code: 'RUNTIME_DESYNC', source: 'RuntimeStateGate',
    tick: 0, timestampMs: 0, eventSeq: 1, stateDigest: digest('c')
  };
  assert.equal(buffer.trigger(trigger).status, 'captured');
  assert.throws(() => buffer.trigger(trigger), /RUNTIME_CAPTURE_TRIGGER_DUPLICATE/);
});

test('capture bounds telemetry and trigger detail payloads', () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({ capacity: 8, preRollMs: 0, postRollMs: 0 });
  const oversized = sample(0, 0, 1);
  oversized.telemetry.extra = 'x'.repeat(17 * 1024);
  assert.throws(() => buffer.push(oversized), /RUNTIME_CAPTURE_TELEMETRY_TOO_LARGE/);
  buffer.push(sample(0, 0, 1));
  assert.throws(() => buffer.trigger({
    id: 'large-details', code: 'ANTI_HIT_FAILURE', source: 'RuntimeStateGate',
    tick: 0, timestampMs: 0, eventSeq: 1, stateDigest: digest('d'),
    details: { payload: 'x'.repeat(5000) }
  }), /RUNTIME_CAPTURE_TRIGGER_DETAILS_TOO_LARGE/);
});
