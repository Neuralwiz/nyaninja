import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeStateGate } from '../src/reality/runtime-state-gate.mjs';

const rgba = value => {
  const data = new Uint8ClampedArray(4 * 4 * 4);
  data.fill(value);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return data;
};

test('RuntimeStateGate shares one monotonic event sequence between input and AntiHit findings', () => {
  const gate = createRuntimeStateGate({ antiHitCooldownMs: 500 });
  const firstInput = gate.recordInputEvent({
    tick: 1, timestampMs: 100, type: 'keydown', code: 'Space', value: true
  });
  assert.equal(firstInput.seq, 1);
  const first = gate.evaluate({
    tick: 1, timestampMs: 100,
    state: { attacks: 1, clockMs: 100, lastAttackAt: 100 },
    telemetry: { tick: 1, timestampMs: 100 },
    frame: { tick: 1, timestampMs: 100 }
  });
  assert.equal(first.status, 'clear');

  const secondInput = gate.recordInputEvent({
    tick: 2, timestampMs: 200, type: 'keydown', code: 'Space', value: true
  });
  assert.equal(secondInput.seq, 2);
  const second = gate.evaluate({
    tick: 2, timestampMs: 200,
    state: { attacks: 2, clockMs: 200, lastAttackAt: 200 },
    telemetry: { tick: 2, timestampMs: 200 },
    frame: { tick: 2, timestampMs: 200 }
  });
  assert.equal(second.status, 'triggered');
  assert.equal(second.events[0].code, 'ANTI_HIT_FAILURE');
  assert.equal(second.events[0].eventSeq, 3);
  assert.equal(second.events[0].source, 'RuntimeStateGate');
  assert.equal(second.events[0].stateDigest.length, 64);
});

test('RuntimeStateGate detects clock desynchronization without asking a model', () => {
  const gate = createRuntimeStateGate();
  const result = gate.evaluate({
    tick: 4, timestampMs: 400,
    state: { tick: 3, attacks: 0 },
    telemetry: { tick: 4, timestampMs: 390 },
    frame: { tick: 2, timestampMs: 400 }
  });
  assert.deepEqual(result.events.map(event => event.code), ['RUNTIME_DESYNC']);
  assert.deepEqual(result.events[0].details.mismatches, ['state.tick', 'telemetry.clock', 'frame.clock']);
});

test('RuntimeStateGate detects sustained stuck movement from exact position and pixels', () => {
  const gate = createRuntimeStateGate({
    stuckWindowMs: 1000, positionEpsilon: 0.02, pixelDiffThreshold: 0.003
  });
  const frame = value => ({ width: 4, height: 4, data: rgba(value) });
  const position = { x: 1, y: 2, z: 0 };
  assert.equal(gate.evaluate({
    tick: 0, timestampMs: 0, state: {},
    telemetry: { tick: 0, timestampMs: 0 },
    frame: frame(10), movementHeld: true, position
  }).status, 'clear');
  assert.equal(gate.evaluate({
    tick: 1, timestampMs: 500, state: {},
    telemetry: { tick: 1, timestampMs: 500 },
    frame: frame(10), movementHeld: true, position
  }).status, 'clear');
  const result = gate.evaluate({
    tick: 2, timestampMs: 1000, state: {},
    telemetry: { tick: 2, timestampMs: 1000 },
    frame: frame(10), movementHeld: true, position
  });
  assert.equal(result.events[0].code, 'RUNTIME_STUCK');
});

test('RuntimeStateGate rejects reordered samples and malformed input events', () => {
  const gate = createRuntimeStateGate();
  assert.throws(() => gate.recordInputEvent({
    tick: -1, timestampMs: 0, type: 'keydown'
  }), /RUNTIME_STATE_GATE_INPUT_EVENT_INVALID/);
  gate.evaluate({ tick: 1, timestampMs: 10, state: {} });
  assert.throws(() => gate.evaluate({
    tick: 1, timestampMs: 11, state: {}
  }), /RUNTIME_STATE_GATE_SAMPLE_INVALID/);
});
