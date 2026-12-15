import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionRunLeaseStore } from '../src/core/durable-object-mission-run-lease-store.mjs';

function storage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); }
    }
  };
}
const identity = { missionId: 'mission-1', runId: 'run-stable', attemptId: 'attempt-1' };
const claim = (store, overrides = {}) => store.claim({
  ...identity, hostEpoch: 'host-epoch-1', now: 1_000, ...overrides
});
const proofFor = (prior, observedAt, nonce = 'host-proof-1') => ({
  schema: 'nyaninja/live-run-termination-proof/v1',
  missionId: prior.missionId,
  previousHostEpoch: prior.hostEpoch,
  previousRunId: prior.runId,
  previousAttemptId: prior.attemptId,
  observedStatus: 'idle',
  hostObservedIdle: true,
  observedAt,
  nonce
});

test('only one live attempt can own a mission across Worker instances', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db });
  const second = createDurableObjectMissionRunLeaseStore({ storage: db });
  const owner = await claim(first);
  assert.equal(owner.claimed, true);
  assert.equal(owner.generation, 1);
  const duplicate = await second.claim({
    ...identity, attemptId: 'attempt-2', hostEpoch: 'host-epoch-2', now: 2_000
  });
  assert.equal(duplicate.claimed, false);
  assert.equal(duplicate.reason, 'MISSION_RUN_TERMINATION_UNPROVEN');
});

test('lease expiry alone never permits takeover or same-attempt resurrection', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 10_000 });
  await claim(first);
  const second = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 10_000 });
  const resumedWithoutProof = await second.claim({
    ...identity, attemptId: 'attempt-2', hostEpoch: 'host-epoch-2', now: 11_001
  });
  assert.equal(resumedWithoutProof.claimed, false);
  assert.equal(resumedWithoutProof.reason, 'MISSION_RUN_TERMINATION_UNPROVEN');
  const staleSameAttempt = await second.claim({ ...identity, hostEpoch: 'host-epoch-1', now: 11_001 });
  assert.equal(staleSameAttempt.claimed, false);
});

test('host termination proof is bound to the exact previous run, attempt and host epoch', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 120_000 });
  const owner = await claim(first);
  const second = createDurableObjectMissionRunLeaseStore({ storage: db });
  const wrong = await second.claim({
    ...identity, attemptId: 'attempt-2', hostEpoch: 'host-epoch-2', now: 5_000,
    takeoverProof: { ...proofFor({ ...identity, hostEpoch: 'host-epoch-1' }, 5_000), previousAttemptId: 'wrong' }
  });
  assert.equal(wrong.claimed, false);
  assert.equal(wrong.reason, 'MISSION_RUN_TERMINATION_UNPROVEN');
  const taken = await second.claim({
    ...identity, attemptId: 'attempt-2', hostEpoch: 'host-epoch-2', now: 5_000,
    takeoverProof: proofFor({ ...identity, hostEpoch: 'host-epoch-1' }, 5_000)
  });
  assert.equal(taken.claimed, true);
  assert.equal(taken.generation, 2);
  assert.equal(taken.tookOverOrphan, true);
  assert.equal((await second.get({ missionId: identity.missionId })).takeoverProofNonce, 'host-proof-1');
  assert.equal(owner.generation, 1);
});

test('old owner is fenced out after a verified host takeover', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db });
  const owner = await claim(first);
  const second = createDurableObjectMissionRunLeaseStore({ storage: db });
  const next = await second.claim({
    ...identity, attemptId: 'attempt-2', hostEpoch: 'host-epoch-2', now: 2_000,
    takeoverProof: proofFor({ ...identity, hostEpoch: 'host-epoch-1' }, 2_000)
  });
  assert.equal(next.claimed, true);
  await assert.rejects(() => first.assertFence({
    ...identity, generation: owner.generation, now: 2_001
  }), /MISSION_RUN_FENCE_REJECTED/);
  assert.equal((await second.assertFence({
    ...identity, attemptId: 'attempt-2', generation: next.generation, now: 2_001
  })).valid, true);
});

test('only the current fenced attempt can heartbeat or settle', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  const owner = await claim(store);
  assert.deepEqual(await store.heartbeat({
    ...identity, attemptId: 'stale-attempt', generation: owner.generation, now: 2_000
  }), { renewed: false });
  assert.deepEqual(await store.heartbeat({
    ...identity, generation: owner.generation, now: 2_000
  }), { renewed: true });
  assert.deepEqual(await store.settle({
    ...identity, attemptId: 'stale-attempt', generation: owner.generation, status: 'completed', now: 3_000
  }), { settled: false });
  assert.deepEqual(await store.settle({
    ...identity, generation: owner.generation, status: 'completed', now: 3_000
  }), { settled: true });
  assert.equal((await store.get({ missionId: identity.missionId })).status, 'completed');
});

test('expired leases cannot be revived by stale heartbeats or settlement', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage(), leaseMs: 10_000 });
  const owner = await claim(store);
  assert.deepEqual(await store.heartbeat({
    ...identity, generation: owner.generation, now: 11_001
  }), { renewed: false });
  assert.deepEqual(await store.settle({
    ...identity, generation: owner.generation, status: 'completed', now: 11_001
  }), { settled: false });
});

test('terminal settlement permits a new generation without pretending an active attempt died', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  const first = await claim(store);
  assert.equal((await store.settle({
    ...identity, generation: first.generation, status: 'completed', now: 2_000
  })).settled, true);
  const next = await store.claim({
    ...identity, runId: 'next-run', attemptId: 'next-attempt', hostEpoch: 'host-epoch-2', now: 3_000
  });
  assert.equal(next.claimed, true);
  assert.equal(next.generation, 2);
});

test('an expired running lease cannot be erased without proof that the host stopped', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage(), leaseMs: 10_000 });
  await claim(store);
  assert.deepEqual(await store.beginErase({ missionId: identity.missionId, now: 11_001 }), {
    erasing: false, reason: 'MISSION_RUN_TERMINATION_UNPROVEN'
  });
  assert.deepEqual(await store.erase({ missionId: identity.missionId, now: 11_001 }), {
    erased: false, reason: 'MISSION_RUN_TERMINATION_UNPROVEN'
  });
});

test('takeover proof cannot be replayed after the host epoch advances', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await claim(store);
  const proof = proofFor({ ...identity, hostEpoch: 'host-epoch-1' }, 2_000);
  const next = await store.claim({
    ...identity, attemptId: 'attempt-2', hostEpoch: 'host-epoch-2', now: 2_000, takeoverProof: proof
  });
  assert.equal(next.claimed, true);
  const replay = await store.claim({
    ...identity, attemptId: 'attempt-3', hostEpoch: 'host-epoch-3', now: 3_000, takeoverProof: proof
  });
  assert.equal(replay.claimed, false);
  assert.equal(replay.reason, 'MISSION_RUN_TERMINATION_UNPROVEN');
});


test('deferred Runner fence survives chat completion but not a later Mission generation', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  const first = await claim(store);
  const originalFence = { ...identity, generation: first.generation, now: 2_000 };
  assert.equal((await store.assertDeferredTaskFence(originalFence)).valid, true);
  assert.deepEqual(await store.settle({
    ...identity, generation: first.generation, status: 'completed', now: 3_000
  }), { settled: true });
  assert.equal((await store.assertDeferredTaskFence({ ...originalFence, now: 4_000 })).settled, true);
  await assert.rejects(() => store.assertFence({ ...originalFence, now: 4_000 }), /MISSION_RUN_FENCE_REJECTED/);

  const next = await store.claim({
    ...identity, runId: 'next-run', attemptId: 'next-attempt', hostEpoch: 'host-epoch-2', now: 5_000
  });
  assert.equal(next.claimed, true);
  await assert.rejects(() => store.assertDeferredTaskFence({ ...originalFence, now: 5_001 }),
    /MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED/);
  assert.equal((await store.assertDeferredTaskFence({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt',
    generation: next.generation, now: 5_001
  })).valid, true);
});

test('deferred Runner fence does not revive an expired running Mission lease', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage(), leaseMs: 10_000 });
  const owner = await claim(store);
  await assert.rejects(() => store.assertDeferredTaskFence({
    ...identity, generation: owner.generation, now: 11_001
  }), /MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED/);
});
