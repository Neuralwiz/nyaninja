import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,160}$/;
const HOST_EPOCH = /^[A-Za-z0-9_-]{1,160}$/;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'unknown']);

function validTakeoverProof(proof, prior, missionId, now) {
  return Boolean(proof && typeof proof === 'object' && !Array.isArray(proof) &&
    proof.schema === 'nyaninja/live-run-termination-proof/v1' &&
    proof.missionId === missionId && (prior.hostEpoch == null || proof.previousHostEpoch === prior.hostEpoch) &&
    proof.previousRunId === prior.runId && proof.previousAttemptId === prior.attemptId &&
    proof.observedStatus === 'idle' && proof.hostObservedIdle === true &&
    typeof proof.nonce === 'string' && HOST_EPOCH.test(proof.nonce) &&
    Number.isSafeInteger(proof.observedAt) && proof.observedAt >= Date.parse(prior.updatedAt) &&
    proof.observedAt <= now + 5_000);
}

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function') fail('MISSION_RUN_LEASE_STORAGE_INVALID');
}

/** One active attempt per mission, persisted in the project's existing SQLite DO. */
export function createDurableObjectMissionRunLeaseStore({
  storage, prefix = 'nyaninja:mission-run-lease:', leaseMs = 120_000
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) fail('MISSION_RUN_LEASE_PREFIX_INVALID');
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 10_000 || leaseMs > 20 * 60_000) fail('MISSION_RUN_LEASE_DURATION_INVALID');
  const keyOf = missionId => {
    if (typeof missionId !== 'string' || !MISSION_ID.test(missionId)) fail('MISSION_RUN_IDENTITY_INVALID');
    return prefix + createHash('sha256').update(missionId).digest('hex');
  };
  const validateInput = input => {
    if (!RUN_ID.test(input.runId || '') || !ATTEMPT_ID.test(input.attemptId || '') ||
        !Number.isFinite(input.now)) fail('MISSION_RUN_LEASE_INPUT_INVALID');
  };
  return Object.freeze({
    async claim(input = {}) {
      validateInput(input);
      let result;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (prior?.status === 'erasing') {
          result = { claimed: false, reason: 'MISSION_ERASURE_IN_PROGRESS' };
          return;
        }
        // Repeated claims by the same live attempt are idempotent, but an expired lease is never
        // revived by identity alone: it needs the live host's epoch-bound termination proof.
        const sameOwner = prior?.status === 'running' && prior.runId === input.runId && prior.attemptId === input.attemptId &&
          Date.parse(prior.leaseExpiresAt) > input.now;
        if (sameOwner) {
          result = { claimed: true, leaseExpiresAt: prior.leaseExpiresAt, generation: prior.generation ?? 1, reused: true };
          return;
        }
        if (prior?.status === 'running' && !validTakeoverProof(input.takeoverProof, prior, input.missionId, input.now)) {
          result = { claimed: false, reason: 'MISSION_RUN_TERMINATION_UNPROVEN', leaseExpiresAt: prior.leaseExpiresAt, generation: prior.generation ?? 1 };
          return;
        }
        if (prior && prior.status !== 'running' && !TERMINAL.has(prior.status) && prior.status !== 'erasing') {
          result = { claimed: false, reason: 'MISSION_RUN_LEASE_STATE_INVALID' };
          return;
        }
        if (prior?.status === 'erasing') {
          result = { claimed: false, reason: 'MISSION_ERASURE_IN_PROGRESS' };
          return;
        }
        if (input.hostEpoch != null && (typeof input.hostEpoch !== 'string' || !HOST_EPOCH.test(input.hostEpoch))) {
          fail('MISSION_RUN_HOST_EPOCH_INVALID');
        }
        const generation = (prior?.generation ?? 0) + 1;
        const leaseExpiresAt = new Date(input.now + leaseMs).toISOString();
        storage.kv.put(key, {
          schema: 'nyaninja/mission-run-lease/v2',
          missionId: input.missionId, runId: input.runId, attemptId: input.attemptId,
          generation, hostEpoch: input.hostEpoch ?? null,
          takeoverProofNonce: input.takeoverProof?.nonce ?? null,
          status: 'running', leaseExpiresAt, updatedAt: new Date(input.now).toISOString()
        });
        result = { claimed: true, leaseExpiresAt, generation, reused: false, ...(prior?.status === 'running' ? { tookOverOrphan: true } : {}) };
      });
      return clone(result);
    },
    async heartbeat(input = {}) {
      validateInput(input);
      let renewed = false;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (!prior || prior.status !== 'running' || prior.runId !== input.runId ||
            prior.attemptId !== input.attemptId || prior.generation !== input.generation ||
            Date.parse(prior.leaseExpiresAt) <= input.now) return;
        const leaseExpiresAt = new Date(input.now + leaseMs).toISOString();
        storage.kv.put(key, { ...prior, leaseExpiresAt, updatedAt: new Date(input.now).toISOString() });
        renewed = true;
      });
      return { renewed };
    },
    /**
     * Reserve Mission erasure before touching dependent records. The durable
     * marker prevents a new chat run from starting while runner jobs and
     * mission-owned data are being removed. A failed erasure can be retried.
     */
    async beginErase({ missionId, now = Date.now() } = {}) {
      if (!Number.isFinite(now)) fail('MISSION_RUN_LEASE_INPUT_INVALID');
      let result;
      storage.transactionSync(() => {
        const key = keyOf(missionId);
        const prior = storage.kv.get(key);
        if (prior?.status === 'running') {
          result = { erasing: false, reason: Date.parse(prior.leaseExpiresAt) > now
            ? 'MISSION_RUN_ALREADY_ACTIVE' : 'MISSION_RUN_TERMINATION_UNPROVEN' };
          return;
        }
        if (prior?.status === 'erasing') {
          result = { erasing: true, reused: true };
          return;
        }
        storage.kv.put(key, {
          schema: 'nyaninja/mission-run-lease/v1',
          missionId, status: 'erasing', updatedAt: new Date(now).toISOString()
        });
        result = { erasing: true, reused: false };
      });
      return clone(result);
    },
    /** Forget the lease of an erased Mission. Refuses while an attempt still holds it. */
    async erase({ missionId, now = Date.now() } = {}) {
      let result;
      storage.transactionSync(() => {
        const key = keyOf(missionId);
        const prior = storage.kv.get(key);
        if (prior?.status === 'running') {
          result = { erased: false, reason: Date.parse(prior.leaseExpiresAt) > now
            ? 'MISSION_RUN_ALREADY_ACTIVE' : 'MISSION_RUN_TERMINATION_UNPROVEN' };
          return;
        }
        if (prior !== undefined) storage.kv.delete(key);
        result = { erased: true };
      });
      return result;
    },
    async settle(input = {}) {
      validateInput(input);
      if (!['completed', 'failed', 'cancelled', 'unknown'].includes(input.status)) fail('MISSION_RUN_LEASE_SETTLEMENT_INVALID');
      let settled = false;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (!prior || prior.status !== 'running' || prior.runId !== input.runId ||
            prior.attemptId !== input.attemptId || prior.generation !== input.generation ||
            Date.parse(prior.leaseExpiresAt) <= input.now) return;
        storage.kv.put(key, {
          ...prior, status: input.status, settledAt: new Date(input.now).toISOString(),
          updatedAt: new Date(input.now).toISOString()
        });
        settled = true;
      });
      return { settled };
    },
    async assertFence(input = {}) {
      validateInput(input);
      const prior = storage.kv.get(keyOf(input.missionId));
      if (!prior || prior.status !== 'running' || prior.runId !== input.runId ||
          prior.attemptId !== input.attemptId || prior.generation !== input.generation ||
          Date.parse(prior.leaseExpiresAt) <= input.now) fail('MISSION_RUN_FENCE_REJECTED');
      return { valid: true, generation: prior.generation, leaseExpiresAt: prior.leaseExpiresAt };
    },
    // A Runner job may outlive the chat request that dispatched it. Permit only
    // the same completed generation to renew/settle that already-created task;
    // a new generation or any non-completed terminal state remains fenced out.
    async assertDeferredTaskFence(input = {}) {
      validateInput(input);
      const prior = storage.kv.get(keyOf(input.missionId));
      const sameOwner = prior && prior.missionId === input.missionId &&
        prior.runId === input.runId && prior.attemptId === input.attemptId &&
        prior.generation === input.generation;
      const active = sameOwner && prior.status === 'running' &&
        Date.parse(prior.leaseExpiresAt) > input.now;
      const completed = sameOwner && prior.status === 'completed' &&
        Number.isFinite(Date.parse(prior.settledAt));
      if (!active && !completed) fail('MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED');
      return {
        valid: true, generation: prior.generation, settled: completed,
        leaseExpiresAt: prior.leaseExpiresAt ?? null
      };
    },
    async get({ missionId } = {}) {
      const row = storage.kv.get(keyOf(missionId));
      return row === undefined ? null : clone(row);
    }
  });
}
