import test from 'node:test';
import assert from 'node:assert/strict';
import './support/cloudflare-stubs.mjs';
import { createDurableObjectMissionRunLeaseStore } from '../src/core/durable-object-mission-run-lease-store.mjs';
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

test('coordinator checks a chat fence using the current coordinator clock, even across a delayed RPC', async () => {
  const values = new Map();
  const storage = {
    transactionSync: fn => fn(),
    kv: { get: key => values.get(key), put: (key, value) => values.set(key, value), delete: key => values.delete(key) }
  };
  const coordinator = Object.create(RepairCoordinator.prototype);
  const store = coordinator.missionRunLeaseStore = createDurableObjectMissionRunLeaseStore({ storage });
  const identity = { missionId: 'live', runId: 'run', attemptId: 'attempt' };
  const now = Date.now();
  const { generation } = await store.claim({ ...identity, now });
  const fence = { ...identity, generation };
  assert.equal((await coordinator.assertMissionRunFence(fence)).valid, true);
  await assert.rejects(coordinator.assertMissionRunFence({ ...fence, generation: generation + 1 }), /FENCE_REJECTED/);
  const expired = { ...identity, missionId: 'expired', now: now - 240_000 };
  const stale = await store.claim(expired);
  await assert.rejects(coordinator.assertMissionRunFence({ ...expired, generation: stale.generation }), /FENCE_REJECTED/);
});
