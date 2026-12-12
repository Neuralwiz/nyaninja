import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionAttemptStore } from '../src/core/durable-object-mission-attempt-store.mjs';

function storage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { rows.delete(key); }
    }
  };
}
let clock = 10_000;
const proofFor = claim => ({
  missionId: claim.missionId, attemptId: claim.attemptId, ownerId: claim.ownerId,
  generation: claim.generation, terminatedAt: clock, reason: 'executor_confirmed_stopped',
  signature: 'trusted-test-proof'
});
const makeStore = db => createDurableObjectMissionAttemptStore({
  storage: db, now: () => clock,
  verifyTerminationProof: proof => proof.signature === 'trusted-test-proof'
});

test('one Mission has one active attempt and receives a monotonic fencing generation', async () => {
  const store = makeStore(storage());
  const first = await store.acquire({ missionId: 'mission-1', attemptId: 'attempt-1', ownerId: 'owner-1' });
  assert.equal(first.acquired, true);
  assert.equal(first.claim.generation, 1);
  const second = await store.acquire({ missionId: 'mission-1', attemptId: 'attempt-2', ownerId: 'owner-2' });
  assert.deepEqual(second, { acquired: false, reason: 'MISSION_ALREADY_OWNED', generation: 1 });
});

test('lease expiry alone never permits takeover', async () => {
  const store = makeStore(storage());
  await store.acquire({ missionId: 'mission-2', attemptId: 'attempt-1', ownerId: 'owner-1', leaseMs: 1000 });
  clock += 5000;
  const result = await store.acquire({ missionId: 'mission-2', attemptId: 'attempt-2', ownerId: 'owner-2' });
  assert.equal(result.acquired, false);
  assert.equal(result.reason, 'MISSION_PREVIOUS_ATTEMPT_TERMINATION_UNPROVEN');
});

test('takeover requires a valid proof bound to the exact previous owner and generation', async () => {
  const store = makeStore(storage());
  const first = await store.acquire({ missionId: 'mission-3', attemptId: 'attempt-1', ownerId: 'owner-1' });
  clock += 5000;
  await assert.rejects(() => store.acquire({
    missionId: 'mission-3', attemptId: 'attempt-2', ownerId: 'owner-2',
    terminationProof: { ...proofFor(first.claim), generation: 99 }
  }), /MISSION_TERMINATION_PROOF_MISMATCH/);
  const second = await store.acquire({
    missionId: 'mission-3', attemptId: 'attempt-2', ownerId: 'owner-2',
    terminationProof: proofFor(first.claim)
  });
  assert.equal(second.acquired, true);
  assert.equal(second.claim.generation, 2);
  assert.equal(second.claim.previousGeneration, 1);
});

test('old owner is fenced out after takeover', async () => {
  const store = makeStore(storage());
  const first = await store.acquire({ missionId: 'mission-4', attemptId: 'attempt-1', ownerId: 'owner-1' });
  const second = await store.acquire({
    missionId: 'mission-4', attemptId: 'attempt-2', ownerId: 'owner-2',
    terminationProof: proofFor(first.claim)
  });
  await assert.rejects(() => store.assertFence({
    missionId: 'mission-4', attemptId: 'attempt-1', ownerId: 'owner-1', generation: 1
  }), /MISSION_FENCE_REJECTED/);
  assert.equal((await store.assertFence({
    missionId: 'mission-4', attemptId: 'attempt-2', ownerId: 'owner-2', generation: 2
  })).valid, true);
  assert.equal(second.claim.generation, 2);
});

test('heartbeat renews only the current fenced owner', async () => {
  const store = makeStore(storage());
  const first = await store.acquire({ missionId: 'mission-5', attemptId: 'attempt-1', ownerId: 'owner-1' });
  clock += 250;
  assert.equal((await store.heartbeat({ missionId: 'mission-5', ...first.claim })).renewed, true);
  assert.deepEqual(await store.heartbeat({
    missionId: 'mission-5', attemptId: 'attempt-old', ownerId: 'owner-1', generation: 0
  }), { renewed: false, reason: 'MISSION_FENCE_REJECTED' });
});

test('graceful release requires termination proof and allows next generation', async () => {
  const store = makeStore(storage());
  const first = await store.acquire({ missionId: 'mission-6', attemptId: 'attempt-1', ownerId: 'owner-1' });
  await assert.rejects(() => store.release({ missionId: 'mission-6', ...first.claim }), /MISSION_TERMINATION_PROOF_REQUIRED/);
  assert.equal((await store.release({
    missionId: 'mission-6', ...first.claim, status: 'completed', terminationProof: proofFor(first.claim)
  })).released, true);
  const second = await store.acquire({ missionId: 'mission-6', attemptId: 'attempt-2', ownerId: 'owner-2' });
  assert.equal(second.claim.generation, 2);
});

test('stale generation cannot heartbeat or release a newer attempt', async () => {
  const store = makeStore(storage());
  const first = await store.acquire({ missionId: 'mission-7', attemptId: 'attempt-1', ownerId: 'owner-1' });
  await store.release({ missionId: 'mission-7', ...first.claim, terminationProof: proofFor(first.claim) });
  const second = await store.acquire({ missionId: 'mission-7', attemptId: 'attempt-2', ownerId: 'owner-2' });
  assert.equal((await store.heartbeat({ missionId: 'mission-7', ...first.claim })).renewed, false);
  assert.equal((await store.release({ missionId: 'mission-7', ...first.claim, terminationProof: proofFor(first.claim) })).released, false);
  assert.equal(second.claim.generation, 2);
});
