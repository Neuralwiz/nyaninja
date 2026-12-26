import test from 'node:test';
import assert from 'node:assert/strict';
import { measureAnimationObservation, selectAdaptiveMotionFrames } from '../src/core/creative-animation-observation.mjs';

test('sampling reserves the timeline and late events even under contention', () => {
  const events = [8, 14, 30, 46, 51, 67, 83, 115];
  const frames = selectAdaptiveMotionFrames({ frameEnd: 120, suspicious: events });
  for (const n of [1, ...events, 120]) assert.ok(frames.includes(n));
  for (const n of [1, 24, 25, 120, 5000]) {
    const chosen = selectAdaptiveMotionFrames({ frameEnd: n, suspicious: Array.from({ length: n }, (_, i) => n - i) });
    assert.equal(chosen[0], 1);
    assert.equal(chosen.at(-1), n);
    assert.equal(chosen.length, Math.min(n, 24));
    assert.deepEqual(chosen, [...new Set(chosen)].sort((a, b) => a - b));
  }
});

const pose = (frame, x) => ({ frame, bones: [{ name: 'probe', head: [0, 0, 0], tail: [x, 0, 1] }] });
test('unequal time steps and rotating endpoints do not create false acceleration or frozen poses', () => {
  const sampled = { fps: 24 };
  const result = measureAnimationObservation({ sampled, samples: [pose(1, 0), pose(3, 2), pose(7, 6)] });
  assert.equal(result.frozenMotion, false);
  assert.equal(result.peakAcceleration, 0);
  assert.equal(result.loopContinuityDelta, 6);
  const reverse = measureAnimationObservation({ sampled, samples: [pose(1, 0), pose(2, 1), pose(3, 0)] });
  assert.equal(reverse.peakAcceleration, 1152);
});

test('missing evidence, measured air and stationary contact have distinct observations', () => {
  const samples = [pose(1, 0), pose(2, 0)];
  const sampled = { contactStatus: 'measured', groundObject: 'Platform' };
  const contacts = [{ frame: 1, contact: true, sliding: null, point: [0, 0, 0] }];
  assert.equal(measureAnimationObservation({ clipPresent: true }).status, 'not_run');
  assert.equal(measureAnimationObservation({ samples, contacts }).groundContacts, 'not_run');
  assert.equal(measureAnimationObservation({ samples, sampled, contacts: [{ contact: false }] }).groundContacts, 0);
  assert.equal(measureAnimationObservation({ samples, sampled, contacts }).footSliding, 'not_run');
  contacts.push({ frame: 2, contact: true, sliding: false, point: [0, 0, 0] });
  const result = measureAnimationObservation({ samples, sampled, contacts });
  assert.equal(result.groundContacts, 2);
  assert.equal(result.footSliding, 0);
  assert.equal(result.slidingComparisons, 1);
  assert.equal(result.physics, 'not_run');
  assert.equal(result.animationQuality, 'not_run');
});
