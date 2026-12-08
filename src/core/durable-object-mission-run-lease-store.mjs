import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,160}$/;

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
        // takeoverSameRun: the caller attests that no attempt of this mission is executing (its live-run host had none),
        // so a still-unexpired lease of the SAME logical run is an orphan from an attempt a deploy or reset ended.
        const orphanOfSameRun = input.takeoverSameRun === true && prior?.runId === input.runId;
        if (prior?.status === 'running' && Date.parse(prior.leaseExpiresAt) > input.now && !orphanOfSameRun) {
          result = prior.runId === input.runId && prior.attemptId === input.attemptId
            ? { claimed: true, leaseExpiresAt: prior.leaseExpiresAt, reused: true }
            : { claimed: false, reason: 'MISSION_RUN_ALREADY_ACTIVE', leaseExpiresAt: prior.leaseExpiresAt };
          return;
        }
        const leaseExpiresAt = new Date(input.now + leaseMs).toISOString();
        storage.kv.put(key, {
          schema: 'nyaninja/mission-run-lease/v1',
          missionId: input.missionId, runId: input.runId, attemptId: input.attemptId,
          status: 'running', leaseExpiresAt, updatedAt: new Date(input.now).toISOString()
        });
        result = { claimed: true, leaseExpiresAt, reused: false, ...(orphanOfSameRun && prior?.status === 'running' && Date.parse(prior.leaseExpiresAt) > input.now ? { tookOverOrphan: true } : {}) };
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
            prior.attemptId !== input.attemptId || Date.parse(prior.leaseExpiresAt) <= input.now) return;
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
        if (prior?.status === 'running' && Date.parse(prior.leaseExpiresAt) > now) {
          result = { erasing: false, reason: 'MISSION_RUN_ALREADY_ACTIVE' };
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
        if (prior?.status === 'running' && Date.parse(prior.leaseExpiresAt) > now) {
          result = { erased: false, reason: 'MISSION_RUN_ALREADY_ACTIVE' };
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
            prior.attemptId !== input.attemptId || Date.parse(prior.leaseExpiresAt) <= input.now) return;
        storage.kv.put(key, {
          ...prior, status: input.status, settledAt: new Date(input.now).toISOString(),
          updatedAt: new Date(input.now).toISOString()
        });
        settled = true;
      });
      return { settled };
    },
    async get({ missionId } = {}) {
      const row = storage.kv.get(keyOf(missionId));
      return row === undefined ? null : clone(row);
    }
  });
}
