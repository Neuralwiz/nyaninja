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


test('separate Runner bridge instances sharing Durable Object storage cannot double-claim one Mission job', async () => {
  const storage = fakeStorage();
  const missionId = 'mission-double-claim';
  const lease = {
    missionId,
    runId: 'run-double-claim',
    attemptId: 'attempt-double-claim',
    generation: 7,
    status: 'running',
    leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  };
  storage.kv.put('nyaninja:mission-run-lease:' + digest(missionId), lease);

  // Two independently constructed bridge/store adapters model separate
  // request handlers or isolates racing against the same SQLite DO storage.
  const runnerA = createRunnerBridge({
    store: createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' }),
    signingKey,
    requireMissionFence: true
  });
  const runnerB = createRunnerBridge({
    store: createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' }),
    signingKey,
    requireMissionFence: true
  });
  const fence = {
    missionId, runId: lease.runId,
    attemptId: lease.attemptId, generation: lease.generation
  };
  const input = {
    runId: lease.runId,
    projectId: 'project-double-claim',
    missionId,
    idempotencyKey: 'same-task-claim',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: 'b'.repeat(40) },
    task: {
      kind: 'source-repair',
      instructions: 'Run the pinned repair evaluator.',
      allowedWritePaths: ['src/repair/fixtures']
    },
    evaluator: {
      id: 'pinned-suite',
      sha256: digest('pinned-evaluator-double-claim'),
      argv: ['node', '--test', 'test/repair.test.mjs']
    }
  };
  const { job } = await runnerA.enqueue(input, fence);

  const claims = await Promise.all([
    runnerA.claimNext({ runnerId: 'runner-isolate-a', supportedKinds: ['source-repair'] }),
    runnerB.claimNext({ runnerId: 'runner-isolate-b', supportedKinds: ['source-repair'] })
  ]);
  const winners = claims.filter(Boolean);
  assert.equal(winners.length, 1, 'exactly one independent bridge may acquire the durable job');
  assert.equal(winners[0].job.jobId, job.jobId);
  assert.equal(winners[0].job.attempt, 1);

  const stored = await runnerA.getJob(job.jobId);
  assert.equal(stored.state, 'running');
  assert.equal(stored.attempt, 1);
  assert.equal(stored.lease.runnerId, winners[0].capability.runnerId);
  assert.equal(stored.missionFence.generation, lease.generation);
  assert.equal(stored.missionOutbox.filter(event => event.payload.state === 'running').length, 1);
});

test('a fresh Runner bridge restores durable Mission state and quarantines the prior generation after takeover', async () => {
  const storage = fakeStorage();
  const missionId = 'mission-restart-recovery';
  const leaseKey = 'nyaninja:mission-run-lease:' + digest(missionId);
  const lease = {
    missionId, runId: 'run-before-restart', attemptId: 'attempt-before-restart',
    generation: 11, status: 'running',
    leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  };
  storage.kv.put(leaseKey, lease);
  const makeRunner = () => createRunnerBridge({
    store: createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' }),
    signingKey, requireMissionFence: true
  });
  const runnerBeforeRestart = makeRunner();
  const fence = {
    missionId, runId: lease.runId, attemptId: lease.attemptId,
    generation: lease.generation
  };
  const input = {
    runId: lease.runId, projectId: 'project-restart-recovery', missionId,
    idempotencyKey: 'restart-recovery-claim',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: 'c'.repeat(40) },
    task: {
      kind: 'source-repair',
      instructions: 'Run the pinned repair evaluator.',
      allowedWritePaths: ['src/repair/fixtures']
    },
    evaluator: {
      id: 'pinned-suite', sha256: digest('restart-recovery-evaluator'),
      argv: ['node', '--test', 'test/repair.test.mjs']
    }
  };

  const { job } = await runnerBeforeRestart.enqueue(input, fence);
  const claimed = await runnerBeforeRestart.claimNext({
    runnerId: 'runner-before-restart', supportedKinds: ['source-repair']
  });
  assert.equal(claimed.job.jobId, job.jobId);

  // Simulate a Worker/bridge restart: the new bridge has no in-memory state and
  // reconstructs its view exclusively from the shared Durable Object store.
  const runnerAfterRestart = makeRunner();
  const restored = await runnerAfterRestart.getMissionRecoverySnapshot({ missionId });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].jobId, job.jobId);
  assert.equal(restored[0].state, 'running');
  assert.equal(restored[0].missionFence.generation, 11);
  assert.equal(restored[0].lease.runnerId, 'runner-before-restart');
  assert.equal(JSON.stringify(restored).includes(claimed.capability.leaseToken), false);
  assert.equal(JSON.stringify(restored).includes('tokenDigest'), false);

  // A new Mission generation owns the work after recovery. The restarted
  // bridge must quarantine the old attempt rather than requeue or replay it.
  storage.kv.put(leaseKey, {
    ...lease, runId: 'run-after-takeover', attemptId: 'attempt-after-takeover',
    generation: 12, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  });
  const recovery = await runnerAfterRestart.reconcileExpiredLeases();
  assert.equal(recovery.needsReconciliation, 1);
  const quarantined = await runnerBeforeRestart.getJob(job.jobId);
  assert.equal(quarantined.state, 'needs_reconciliation');
  assert.equal(quarantined.quarantineReason, 'RUNNER_MISSION_GENERATION_STALE');
  assert.equal(quarantined.lease, null);
  const after = await runnerAfterRestart.getMissionRecoverySnapshot({ missionId });
  assert.equal(after[0].state, 'needs_reconciliation');
  assert.equal(after[0].missionFence.generation, 11);
});
