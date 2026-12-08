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

test('only one live attempt can own a mission across Worker instances', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db });
  const second = createDurableObjectMissionRunLeaseStore({ storage: db });
  assert.equal((await first.claim({ ...identity, now: 1000 })).claimed, true);
  const duplicate = await second.claim({ ...identity, attemptId: 'attempt-2', now: 2000 });
  assert.equal(duplicate.claimed, false);
  assert.equal(duplicate.reason, 'MISSION_RUN_ALREADY_ACTIVE');
});

test('expired lease can resume the same run under a new attempt', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 10_000 });
  await first.claim({ ...identity, now: 1000 });
  const second = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 10_000 });
  const resumed = await second.claim({ ...identity, attemptId: 'attempt-2', now: 11_001 });
  assert.equal(resumed.claimed, true);
  assert.equal((await second.claim({
    ...identity, runId: 'different-run', attemptId: 'attempt-3', now: 22_002
  })).claimed, true);
});

test('only the current attempt can renew or settle a lease', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await store.claim({ ...identity, now: 1000 });
  assert.deepEqual(await store.heartbeat({ ...identity, attemptId: 'stale-attempt', now: 2000 }), { renewed: false });
  assert.deepEqual(await store.heartbeat({ ...identity, now: 2000 }), { renewed: true });
  assert.deepEqual(await store.settle({ ...identity, attemptId: 'stale-attempt', status: 'completed', now: 3000 }), { settled: false });
  assert.deepEqual(await store.settle({ ...identity, status: 'completed', now: 3000 }), { settled: true });
  assert.equal((await store.get({ missionId: identity.missionId })).status, 'completed');
});

test('expired leases cannot be revived by stale workers', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage(), leaseMs: 10_000 });
  await store.claim({ ...identity, now: 1000 });
  assert.deepEqual(await store.heartbeat({ ...identity, now: 11_001 }), { renewed: false });
  assert.deepEqual(await store.settle({ ...identity, status: 'completed', now: 11_001 }), { settled: false });
});

test('an expired lease can be superseded after the caller has reconciled the prior turn', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 10_000 });
  await first.claim({ ...identity, now: 1000 });
  const second = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 10_000 });
  const nextTurn = await second.claim({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt', now: 11_001
  });
  assert.equal(nextTurn.claimed, true);
  assert.equal((await second.get({ missionId: identity.missionId })).runId, 'next-run');
});

test('the live-run host may take over the unexpired lease of the same run a deploy ended, never another run\'s', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 120_000 });
  await store.claim({ ...identity, now: 1000 });
  // Without the attestation the orphan still blocks for the rest of its lease.
  assert.equal((await store.claim({ ...identity, attemptId: 'attempt-2', now: 5000 })).reason, 'MISSION_RUN_ALREADY_ACTIVE');
  const taken = await store.claim({ ...identity, attemptId: 'attempt-2', now: 5000, takeoverSameRun: true });
  assert.equal(taken.claimed, true);
  assert.equal(taken.tookOverOrphan, true);
  // The attestation never lets a different logical run push past a running one.
  const other = await store.claim({ ...identity, runId: 'run-other', attemptId: 'attempt-3', now: 6000, takeoverSameRun: true });
  assert.equal(other.claimed, false);
  assert.equal(other.reason, 'MISSION_RUN_ALREADY_ACTIVE');
});
