import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionRunLeaseStore } from '../src/core/durable-object-mission-run-lease-store.mjs';
import { createMissionContinuationCheckpoint } from '../src/core/mission-supervisor.mjs';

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

const continuationPlanDigest = 'a'.repeat(64);
const continuationAuthorization = (store, overrides = {}) => store.authorizeContinuation({
  missionId: identity.missionId, projectId: 'project-1', ownerId: 'owner-1',
  authorizationId: 'authorization-0001', planDigest: continuationPlanDigest,
  enabled: true, expiresAt: 100_000, now: 1_000,
  maxWakeups: 3, maxRunMs: 120_000, maxToolCalls: 20,
  maxModelCostMicroUsd: 500_000, ...overrides
});
const continuationCheckpoint = (runId, attemptId, generation, taskStates = {}) =>
  createMissionContinuationCheckpoint({
    projectId: 'project-1', missionId: identity.missionId,
    planDigest: continuationPlanDigest, runId, attemptId, generation,
    sequence: generation, taskStates
  });
const continuationEvidence = (overrides = {}) => ({
  checkpoint: continuationCheckpoint(identity.runId, identity.attemptId, 1),
  runnerSettlement: {
    status: 'none', projectId: 'project-1', missionId: identity.missionId,
    planDigest: continuationPlanDigest, runId: identity.runId,
    attemptId: identity.attemptId, generation: 1, receiptDigest: null
  },
  budget: {
    remainingRunMs: 60_000, remainingToolCalls: 10,
    remainingModelCostMicroUsd: 100_000, requiresPaidModel: true
  },
  ...overrides
});
const continuationClaim = (overrides = {}) => ({
  missionId: identity.missionId, projectId: 'project-1',
  authorizationId: 'authorization-0001', planDigest: continuationPlanDigest,
  claimId: 'continuation-claim-0001',
  previousRunId: identity.runId, previousAttemptId: identity.attemptId, previousGeneration: 1,
  runId: 'next-run', attemptId: 'next-attempt', hostEpoch: 'next-host-epoch',
  now: 2_000, ...continuationEvidence(), ...overrides
});

test('owner continuation authorization is durable, immutable and explicitly revocable', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db });
  const second = createDurableObjectMissionRunLeaseStore({ storage: db });
  const saved = await continuationAuthorization(first);
  assert.equal(saved.authorized, true);
  assert.equal(saved.authorization.schema, 'nyaninja/mission-autonomous-continuation-authorization/v1');
  assert.equal(saved.authorization.usedWakeups, 0);
  assert.equal((await second.getContinuationAuthorization({ missionId: identity.missionId, now: 2_000 })).effectiveStatus, 'enabled');
  assert.equal((await continuationAuthorization(second)).reused, true);
  await assert.rejects(() => continuationAuthorization(second, { maxWakeups: 4 }), /MISSION_CONTINUATION_AUTHORIZATION_CONFLICT/);
  assert.deepEqual(await second.revokeContinuation({
    missionId: identity.missionId, authorizationId: 'authorization-0001', ownerId: 'owner-1', now: 3_000
  }), { revoked: true, reused: false });
  assert.equal((await first.getContinuationAuthorization({ missionId: identity.missionId, now: 3_001 })).effectiveStatus, 'revoked');
  assert.equal((await continuationAuthorization(second)).authorized, false);
});

test('continuation atomically advances one generation and duplicate claim IDs are idempotent', async () => {
  const db = storage();
  const first = createDurableObjectMissionRunLeaseStore({ storage: db });
  await claim(first);
  await first.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(first);
  const second = createDurableObjectMissionRunLeaseStore({ storage: db });
  const result = await second.claimContinuation(continuationClaim());
  assert.equal(result.claimed, true);
  assert.equal(result.reused, false);
  assert.equal(result.generation, 2);
  assert.equal((await second.get({ missionId: identity.missionId })).status, 'running');
  assert.equal((await second.get({ missionId: identity.missionId })).continuationClaimId, 'continuation-claim-0001');
  const duplicate = await first.claimContinuation(continuationClaim());
  assert.equal(duplicate.claimed, true);
  assert.equal(duplicate.reused, true);
  assert.equal(duplicate.generation, 2);
  assert.equal((await first.getContinuationAuthorization({ missionId: identity.missionId })).usedWakeups, 1);
});

test('continuation claim verification requires the exact active authorization and generation', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage() });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store);
  const started = await store.claimContinuation(continuationClaim());
  const proof = {
    missionId: identity.missionId, authorizationId: 'authorization-0001',
    claimId: 'continuation-claim-0001', runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, planDigest: continuationPlanDigest, now: 2_100
  };
  assert.equal((await store.assertContinuationClaim(proof)).valid, true);
  await assert.rejects(() => store.assertContinuationClaim({ ...proof, generation: 1 }),
    /MISSION_CONTINUATION_CLAIM_REJECTED/);
  await store.revokeContinuation({
    missionId: identity.missionId, authorizationId: 'authorization-0001', ownerId: 'owner-1', now: 2_200
  });
  await assert.rejects(() => store.assertContinuationClaim(proof), /MISSION_CONTINUATION_CLAIM_REJECTED/);
  assert.equal(started.generation, 2);
});

test('continuation refuses concurrent or stale claims for the same completed generation', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store);
  const accepted = await store.claimContinuation(continuationClaim());
  assert.equal(accepted.claimed, true);
  const competing = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-0002', runId: 'other-run', attemptId: 'other-attempt'
  }));
  assert.equal(competing.claimed, false);
  assert.equal(competing.reason, 'MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH');
  assert.equal((await store.getContinuationAuthorization({ missionId: identity.missionId })).usedWakeups, 1);
});

test('continuation refuses untrusted checkpoints and unreconciled Runner work', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage() });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store);
  const badCheckpoint = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-checkpoint',
    checkpoint: { ...continuationEvidence().checkpoint, integrity: 'legacy_unverified' }
  }));
  assert.equal(badCheckpoint.reason, 'MISSION_CONTINUATION_CHECKPOINT_UNTRUSTED');
  const tamperedCheckpoint = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-tampered',
    checkpoint: { ...continuationEvidence().checkpoint, taskStatesDigest: 'f'.repeat(64) }
  }));
  assert.equal(tamperedCheckpoint.reason, 'MISSION_CONTINUATION_CHECKPOINT_UNTRUSTED');
  const unsettledRunner = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-runner',
    runnerSettlement: { status: 'pending' }
  }));
  assert.equal(unsettledRunner.reason, 'MISSION_CONTINUATION_RUNNER_NOT_RECONCILED');
  assert.equal((await store.getContinuationAuthorization({ missionId: identity.missionId })).usedWakeups, 0);
});

test('continuation enforces explicit owner authorization, expiry, wakeup count and budget ceilings', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store);
  const tooMuch = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-budget',
    budget: { remainingRunMs: 60_000, remainingToolCalls: 21,
      remainingModelCostMicroUsd: 100_000, requiresPaidModel: true }
  }));
  assert.equal(tooMuch.reason, 'MISSION_CONTINUATION_BUDGET_EXCEEDS_AUTHORIZATION');
  const exhausted = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-empty',
    budget: { remainingRunMs: 0, remainingToolCalls: 10,
      remainingModelCostMicroUsd: 100_000, requiresPaidModel: true }
  }));
  assert.equal(exhausted.reason, 'MISSION_CONTINUATION_BUDGET_EXHAUSTED');
  const noPaidBudget = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-paid',
    budget: { remainingRunMs: 60_000, remainingToolCalls: 10,
      remainingModelCostMicroUsd: 0, requiresPaidModel: true }
  }));
  assert.equal(noPaidBudget.reason, 'MISSION_CONTINUATION_BUDGET_EXHAUSTED');
  assert.equal((await store.getContinuationAuthorization({ missionId: identity.missionId })).usedWakeups, 0);
});

test('continuation authorization cannot be replayed against a different plan or revoked authorization', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store);
  const wrongPlanDigest = 'd'.repeat(64);
  const wrongPlan = await store.claimContinuation(continuationClaim({
    planDigest: wrongPlanDigest,
    checkpoint: { ...continuationEvidence().checkpoint, planDigest: wrongPlanDigest },
    runnerSettlement: { ...continuationEvidence().runnerSettlement, planDigest: wrongPlanDigest }
  }));
  assert.equal(wrongPlan.claimed, false);
  assert.equal(wrongPlan.reason, 'MISSION_CONTINUATION_NOT_AUTHORIZED');
  await store.revokeContinuation({
    missionId: identity.missionId, authorizationId: 'authorization-0001', ownerId: 'owner-1', now: 1_800
  });
  const revoked = await store.claimContinuation(continuationClaim());
  assert.equal(revoked.claimed, false);
  assert.equal(revoked.reason, 'MISSION_CONTINUATION_NOT_AUTHORIZED');
});

test('continuation wakeup limit is consumed once per successful generation only', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store, { maxWakeups: 1 });
  const first = await store.claimContinuation(continuationClaim());
  assert.equal(first.claimed, true);
  await store.settle({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, status: 'completed', now: 3_000
  });
  const second = await store.claimContinuation(continuationClaim({
    claimId: 'continuation-claim-0002',
    previousRunId: 'next-run', previousAttemptId: 'next-attempt', previousGeneration: 2,
    runId: 'third-run', attemptId: 'third-attempt',
    checkpoint: continuationCheckpoint('next-run', 'next-attempt', 2),
    runnerSettlement: {
      status: 'none', projectId: 'project-1', missionId: identity.missionId,
      planDigest: continuationPlanDigest, runId: 'next-run',
      attemptId: 'next-attempt', generation: 2, receiptDigest: null
    },
    now: 4_000
  }));
  assert.equal(second.claimed, false);
  assert.equal(second.reason, 'MISSION_CONTINUATION_WAKEUP_LIMIT');
});


test('continuation heartbeat cannot extend beyond the remaining authorized runtime budget', async () => {
  const db = storage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db, leaseMs: 20_000 });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store);
  const started = await store.claimContinuation(continuationClaim({
    now: 2_000,
    budget: { remainingRunMs: 60_000, remainingToolCalls: 10,
      remainingModelCostMicroUsd: 100_000, requiresPaidModel: true }
  }));
  assert.equal(started.claimed, true);
  assert.equal(started.continuationDeadlineAt, 62_000);
  assert.deepEqual(await store.heartbeat({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, now: 21_000
  }), { renewed: true });
  assert.deepEqual(await store.heartbeat({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, now: 40_000
  }), { renewed: true });
  assert.deepEqual(await store.heartbeat({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, now: 59_000
  }), { renewed: true });
  assert.equal(Date.parse((await store.get({ missionId: identity.missionId })).leaseExpiresAt), 62_000);
  assert.deepEqual(await store.heartbeat({
    missionId: identity.missionId, runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, now: 62_000
  }), { renewed: false });
});

test('an interrupted running lease can continue only after idle proof or expiry', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage(), leaseMs: 10_000 });
  await claim(store, { now: 1_000 });
  await continuationAuthorization(store);
  const live = await store.abandonInterrupted({ ...identity, generation: 1, now: 1_500 });
  assert.equal(live.abandoned, false);
  assert.equal(live.reason, 'MISSION_RUN_STILL_LIVE');
  const refused = await store.claimContinuation(continuationClaim({ now: 1_500 }));
  assert.equal(refused.reason, 'MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH');

  const current = await store.get({ missionId: identity.missionId });
  const abandoned = await store.abandonInterrupted({
    ...identity, generation: 1, now: 1_600, terminationProof: proofFor(current, 1_600)
  });
  assert.equal(abandoned.abandoned, true);
  assert.equal((await store.get({ missionId: identity.missionId })).status, 'unknown');
  const continued = await store.claimContinuation(continuationClaim({ now: 1_700 }));
  assert.equal(continued.claimed, true);
  const duplicate = await store.claimContinuation(continuationClaim({ now: 1_800 }));
  assert.equal(duplicate.reused, true);
});

test('an expired interrupted lease settles unknown and does not revive the old generation', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage(), leaseMs: 10_000 });
  await claim(store, { now: 1_000 });
  const abandoned = await store.abandonInterrupted({ ...identity, generation: 1, now: 11_001 });
  assert.equal(abandoned.abandoned, true);
  assert.equal((await store.get({ missionId: identity.missionId })).status, 'unknown');
  const again = await store.abandonInterrupted({ ...identity, generation: 1, now: 11_002 });
  assert.equal(again.reused, true);
});

test('Mission erasure removes its persisted continuation authorization', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage() });
  await continuationAuthorization(store);
  assert.deepEqual(await store.eraseContinuation({ missionId: identity.missionId }), { erased: true });
  assert.equal(await store.getContinuationAuthorization({ missionId: identity.missionId }), null);
});

test('continuation run is hard-bounded by owner authorization expiry', async () => {
  const store = createDurableObjectMissionRunLeaseStore({ storage: storage() });
  await claim(store);
  await store.settle({ ...identity, generation: 1, status: 'completed', now: 1_500 });
  await continuationAuthorization(store, { expiresAt: 2_500 });

  const started = await store.claimContinuation(continuationClaim({ now: 2_000 }));
  assert.equal(started.claimed, true);
  assert.equal(started.continuationDeadlineAt, 2_500);

  const proof = {
    missionId: identity.missionId, authorizationId: 'authorization-0001',
    claimId: 'continuation-claim-0001', runId: 'next-run', attemptId: 'next-attempt',
    generation: 2, planDigest: continuationPlanDigest, now: 2_499
  };
  assert.equal((await store.assertContinuationClaim(proof)).valid, true);
  await assert.rejects(() => store.assertContinuationClaim({ ...proof, now: 2_500 }),
    /MISSION_CONTINUATION_CLAIM_REJECTED/);
});

