import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectRunnerStore } from '../src/runner/durable-object-store.mjs';

function fakeSqliteStorage() {
  let rows = new Map();
  const kv = {
    get(key) {
      const value = rows.get(key);
      return value === undefined ? undefined : structuredClone(value);
    },
    put(key, value) {
      rows.set(key, structuredClone(value));
    },
    delete(key) {
      return rows.delete(key);
    },
    list({ prefix = '' } = {}) {
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try {
        return callback();
      } catch (error) {
        rows = before;
        throw error;
      }
    }
  };
}

test('Durable Object store scopes keys and supports atomic create-if-absent', async () => {
  const store = createDurableObjectRunnerStore({ storage: fakeSqliteStorage(), prefix: 'test:' });
  const first = await store.putIfAbsent('runner-job:a', { version: 1, state: 'queued' });
  const duplicate = await store.putIfAbsent('runner-job:a', { version: 1, state: 'other' });
  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.value.state, 'queued');
  assert.equal((await store.get('runner-job:a')).state, 'queued');
});

test('Durable Object store compare-and-swap rejects stale versions and commits matching versions', async () => {
  const store = createDurableObjectRunnerStore({ storage: fakeSqliteStorage() });
  await store.putIfAbsent('runner-job:a', { version: 1, state: 'queued' });
  assert.equal(await store.compareAndSwap('runner-job:a', 0, { version: 2, state: 'running' }), false);
  assert.equal(await store.compareAndSwap('runner-job:a', 1, { version: 2, state: 'running' }), true);
  assert.equal((await store.get('runner-job:a')).state, 'running');
});

test('Durable Object store lists only matching keys and requires SQLite synchronous transactions', async () => {
  const store = createDurableObjectRunnerStore({ storage: fakeSqliteStorage() });
  await store.putIfAbsent('runner-job:a', { version: 1 });
  await store.putIfAbsent('other:b', { version: 1 });
  assert.equal((await store.list('runner-job:')).length, 1);
  assert.throws(() => createDurableObjectRunnerStore({ storage: {} }), /RUNNER_DURABLE_OBJECT_STORAGE_INVALID/);
});


test('Durable Object store deletes only the exact version', async () => {
  const store = createDurableObjectRunnerStore({ storage: fakeSqliteStorage() });
  await store.putIfAbsent('runner-job:a', { version: 3, state: 'completed' });
  assert.equal(await store.deleteIfVersion('runner-job:a', 2), false);
  assert.equal((await store.get('runner-job:a')).state, 'completed');
  assert.equal(await store.deleteIfVersion('runner-job:a', 3), true);
  assert.equal(await store.get('runner-job:a'), null);
});


test('Runner job mutations survive chat completion but are fenced after Mission generation takeover', async () => {
  const storage = fakeSqliteStorage();
  const missionId = 'mission-runner-fence';
  const fence = { missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 5 };
  const leaseKey = 'nyaninja:mission-run-lease:' +
    createHash('sha256').update(missionId).digest('hex');
  const now = Date.now();
  storage.kv.put(leaseKey, {
    missionId, runId: fence.runId, attemptId: fence.attemptId, generation: fence.generation,
    status: 'running', leaseExpiresAt: new Date(now + 60_000).toISOString()
  });
  const store = createDurableObjectRunnerStore({ storage });
  assert.equal((await store.putIfAbsent('runner-job:one', { version: 1 }, fence)).created, true);
  storage.kv.put(leaseKey, {
    ...storage.kv.get(leaseKey), status: 'completed', settledAt: new Date(now + 1_000).toISOString()
  });
  assert.equal((await store.assertMissionFence(fence)).valid, true);
  assert.equal(await store.compareAndSwap('runner-job:one', 1, { version: 2 }, fence), true);
  await assert.rejects(() => store.putIfAbsent('runner-job:two', { version: 1 }, fence),
    /RUNNER_MISSION_FENCE_REJECTED/);

  storage.kv.put(leaseKey, {
    missionId, runId: 'run-2', attemptId: 'attempt-2', generation: 6,
    status: 'running', leaseExpiresAt: new Date(now + 120_000).toISOString()
  });
  await assert.rejects(() => store.assertMissionFence(fence), /RUNNER_MISSION_FENCE_REJECTED/);
  await assert.rejects(() => store.compareAndSwap('runner-job:one', 2, { version: 3 }, fence),
    /RUNNER_MISSION_FENCE_REJECTED/);
});
