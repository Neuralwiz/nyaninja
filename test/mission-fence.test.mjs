import test from 'node:test';
import assert from 'node:assert/strict';
import { assertExpectedMissionFence, isDeferredTaskFenceRejection } from '../src/runner/mission-fence.mjs';

const lease = {
  missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1',
  generation: 4, status: 'running'
};
const fence = {
  missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1',
  generation: 4
};

test('accepts and returns the exact current Mission generation', () => {
  assert.deepEqual(assertExpectedMissionFence(lease, fence), fence);
});

test('rejects a same-run fence from an older attempt before enqueue', () => {
  assert.throws(() => assertExpectedMissionFence(lease, {
    ...fence, attemptId: 'old-attempt', generation: 3
  }), /RUNNER_MISSION_FENCE_REJECTED/);
});

test('rejects a fence from another run or Mission generation', () => {
  for (const changed of [
    { ...fence, runId: 'other-run' },
    { ...fence, missionId: 'other-mission' },
    { ...fence, generation: 5 }
  ]) assert.throws(() => assertExpectedMissionFence(lease, changed), /RUNNER_MISSION_FENCE_REJECTED/);
});

test('rejects missing or non-running durable leases when an expected fence is supplied', () => {
  assert.throws(() => assertExpectedMissionFence(null, fence), /RUNNER_MISSION_FENCE_REJECTED/);
  assert.throws(() => assertExpectedMissionFence({ ...lease, status: 'settled' }, fence), /RUNNER_MISSION_FENCE_REJECTED/);
});

test('only an explicit stale deferred-task fence rejection is terminal', () => {
  assert.equal(isDeferredTaskFenceRejection(new Error('MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED')), true);
  assert.equal(isDeferredTaskFenceRejection(new Error('storage temporarily unavailable')), false);
  assert.equal(isDeferredTaskFenceRejection(new Error('MISSION_RUN_LEASE_INPUT_INVALID')), false);
  assert.equal(isDeferredTaskFenceRejection(null), false);
});
