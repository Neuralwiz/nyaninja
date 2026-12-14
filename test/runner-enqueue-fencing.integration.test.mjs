import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRunnerBridge } from '../src/runner/runner-bridge.mjs';
import { createDurableObjectRunnerStore } from '../src/runner/durable-object-store.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const signingKey = Buffer.alloc(32, 23);

function fakeStorage() {
  const rows = new Map();
  const kv = {
    get(key) {
      const value = rows.get(key);
      return value === undefined ? undefined : structuredClone(value);
    },
    put(key, value) { rows.set(key, structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({ prefix = '' } = {}) {
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return { kv, transactionSync: callback => callback() };
}

test('Mission takeover between coordinator lease read and Runner enqueue prevents stale job creation', async () => {
  const storage = fakeStorage();
  const missionId = 'mission-enqueue-race';
  const leaseKey = 'nyaninja:mission-run-lease:' + digest(missionId);
  const generationOne = {
    missionId,
    runId: 'run-before',
    attemptId: 'attempt-before',
    generation: 1,
    status: 'running',
    leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  };
  storage.kv.put(leaseKey, generationOne);

  const durable = createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' });
  let takeoverBeforeInsert = false;
  const store = {
    get: (...args) => durable.get(...args),
    list: (...args) => durable.list(...args),
    compareAndSwap: (...args) => durable.compareAndSwap(...args),
    deleteIfVersion: (...args) => durable.deleteIfVersion(...args),
    putIfAbsent: (...args) => {
      if (takeoverBeforeInsert) {
        takeoverBeforeInsert = false;
        storage.kv.put(leaseKey, {
          ...generationOne,
          runId: 'run-after',
          attemptId: 'attempt-after',
          generation: 2,
          leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
        });
      }
      return durable.putIfAbsent(...args);
    }
  };

  const runner = createRunnerBridge({
    store,
    signingKey,
    requireMissionFence: true
  });
  const fence = {
    missionId,
    runId: generationOne.runId,
    attemptId: generationOne.attemptId,
    generation: generationOne.generation
  };
  const input = {
    runId: generationOne.runId,
    projectId: 'project-enqueue-race',
    missionId,
    idempotencyKey: 'repair-source-claim-1',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) },
    task: {
      kind: 'source-repair',
      instructions: 'Run the pinned repair evaluator.',
      allowedWritePaths: ['src/repair/fixtures']
    },
    evaluator: {
      id: 'pinned-suite',
      sha256: digest('pinned-evaluator'),
      argv: ['node', '--test', 'test/repair.test.mjs']
    }
  };

  // Model the race window: the coordinator already read generation 1, but
  // generation 2 takes ownership before the durable insert transaction starts.
  takeoverBeforeInsert = true;
  await assert.rejects(() => runner.enqueue(input, fence), /RUNNER_MISSION_FENCE_REJECTED/);
  assert.deepEqual(await durable.list('runner-job:'), [],
    'a stale enqueue must leave no durable queued job or outbox event');
});
