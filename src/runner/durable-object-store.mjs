import { createHash } from 'node:crypto';

const clone = value => structuredClone(value);
const missionLeaseKey = (missionId, prefix) => prefix + createHash('sha256').update(missionId).digest('hex');
function assertMissionFenceInTransaction(storage, fence, prefix, { allowCompleted = false } = {}) {
  if (!fence || typeof fence.missionId !== 'string' || typeof fence.runId !== 'string' ||
      typeof fence.attemptId !== 'string' || !Number.isSafeInteger(fence.generation) || fence.generation < 1) {
    throw new Error('RUNNER_MISSION_FENCE_INVALID');
  }
  const lease = storage.kv.get(missionLeaseKey(fence.missionId, prefix));
  const sameOwner = lease && lease.missionId === fence.missionId &&
    lease.runId === fence.runId && lease.attemptId === fence.attemptId &&
    lease.generation === fence.generation;
  const active = sameOwner && lease.status === 'running' &&
    Number.isFinite(Date.parse(lease.leaseExpiresAt)) && Date.parse(lease.leaseExpiresAt) > Date.now();
  const completed = allowCompleted && sameOwner && lease.status === 'completed' &&
    Number.isFinite(Date.parse(lease.settledAt));
  if (!active && !completed) throw new Error('RUNNER_MISSION_FENCE_REJECTED');
}

/**
 * Durable Object SQLite-backed KV adapter.
 * Requires ctx.storage.kv and ctx.storage.transactionSync from a SQLite DO class.
 * Every conditional write is performed in one synchronous storage transaction.
 */
export function createDurableObjectRunnerStore({ storage, prefix = 'nyaninja:', missionRunLeasePrefix = 'nyaninja:mission-run-lease:' } = {}) {
  if (typeof prefix !== 'string' || !prefix.trim() ||
      typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.delete !== 'function' ||
      typeof storage?.kv?.list !== 'function') {
    throw new Error('RUNNER_DURABLE_OBJECT_STORAGE_INVALID');
  }
  const keyOf = key => {
    if (typeof key !== 'string' || !key || key.length > 300) throw new Error('RUNNER_STORE_KEY_INVALID');
    return prefix + key;
  };

  return Object.freeze({
    async get(key) {
      const value = storage.kv.get(keyOf(key));
      return value === undefined ? null : clone(value);
    },
    async list(keyPrefix) {
      const entries = storage.kv.list({ prefix: keyOf(keyPrefix) });
      return Array.from(entries, ([, value]) => clone(value));
    },
    async putIfAbsent(key, value, missionFence = null) {
      let result;
      storage.transactionSync(() => {
        if (missionFence) assertMissionFenceInTransaction(storage, missionFence, missionRunLeasePrefix);
        const storageKey = keyOf(key);
        const existing = storage.kv.get(storageKey);
        if (existing !== undefined) {
          result = { created: false, value: clone(existing) };
          return;
        }
        storage.kv.put(storageKey, clone(value));
        result = { created: true, value: clone(value) };
      });
      return result;
    },
    async assertMissionFence(missionFence) {
      storage.transactionSync(() => assertMissionFenceInTransaction(storage, missionFence, missionRunLeasePrefix, { allowCompleted: true }));
      return { valid: true, generation: missionFence.generation };
    },
    async compareAndSwap(key, expectedVersion, value, missionFence = null) {
      let swapped = false;
      storage.transactionSync(() => {
        if (missionFence) assertMissionFenceInTransaction(storage, missionFence, missionRunLeasePrefix, { allowCompleted: true });
        const storageKey = keyOf(key);
        const current = storage.kv.get(storageKey);
        if (current === undefined || current.version !== expectedVersion) return;
        storage.kv.put(storageKey, clone(value));
        swapped = true;
      });
      return swapped;
    },
    async deleteIfVersion(key, expectedVersion) {
      let deleted = false;
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        const current = storage.kv.get(storageKey);
        if (current === undefined || current.version !== expectedVersion) return;
        storage.kv.delete(storageKey);
        deleted = true;
      });
      return deleted;
    }
  });
}
