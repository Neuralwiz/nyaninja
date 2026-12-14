import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRunnerBridge } from '../src/runner/runner-bridge.mjs';
import { createDurableObjectRunnerStore } from '../src/runner/durable-object-store.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const signingKey = Buffer.alloc(32, 19);

function fakeStorage() {
  let rows = new Map();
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
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); }
      catch (error) { rows = before; throw error; }
    }
  };
}

function task({ runId, idempotencyKey }) {
  return {
    runId,
    projectId: 'project-race',
    missionId: 'mission-race',
    idempotencyKey,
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
}

function result(job) {
  return {
    status: 'completed',
    executed: true,
    sourceCommitSha: job.source.commitSha,
    evaluatorSha256: job.evaluator.sha256,
    workspaceSnapshotDigest: null,
    argv: [...job.evaluator.argv],
    exitCode: 0,
    startedAt: '2026-12-14T10:00:00.000Z',
    finishedAt: '2026-12-14T10:00:02.000Z',
    artifactDigest: digest('verified-artifact'),
    logsDigest: digest('runner-logs')
  };
}

test('concurrent durable Runner claims have one winner and only the successor Mission generation can finish', async () => {
  const storage = fakeStorage();
  let clock = new Date('2026-12-14T10:00:00.000Z');
  const missionLeaseKey = 'nyaninja:mission-run-lease:' + digest('mission-race');
  const generationOne = {
    missionId: 'mission-race',
    runId: 'run-generation-1',
    attemptId: 'attempt-generation-1',
    generation: 1,
    status: 'running',
    leaseExpiresAt: new Date(clock.getTime() + 120_000).toISOString()
  };
  storage.kv.put(missionLeaseKey, generationOne);

  const runnerStore = createDurableObjectRunnerStore({
    storage,
    prefix: 'nyaninja:runner:'
  });
  const runner = createRunnerBridge({
    store: runnerStore,
    signingKey,
    now: () => clock,
    leaseMs: 30_000,
    requireMissionFence: true
  });
  const fenceOne = {
    missionId: generationOne.missionId,
    runId: generationOne.runId,
    attemptId: generationOne.attemptId,
    generation: generationOne.generation
  };

  const { job: oldJob } = await runner.enqueue(task({
    runId: generationOne.runId,
    idempotencyKey: 'generation-one-repair'
  }), fenceOne);

  // Two independent Runner workers race against the same durable queued row.
  const [claimA, claimB] = await Promise.all([
    runner.claimNext({ runnerId: 'runner-concurrent-a', supportedKinds: ['source-repair'] }),
    runner.claimNext({ runnerId: 'runner-concurrent-b', supportedKinds: ['source-repair'] })
  ]);
  const winners = [claimA, claimB].filter(Boolean);
  assert.equal(winners.length, 1, 'atomic durable CAS must grant exactly one lease');
  const oldClaim = winners[0];
  const losingRunnerId = claimA ? 'runner-concurrent-b' : 'runner-concurrent-a';
  assert.notEqual(oldClaim.capability.runnerId, losingRunnerId);
  assert.equal(oldClaim.job.jobId, oldJob.jobId);
  assert.equal(oldClaim.job.attempt, 1);

  // A verified takeover changes the authoritative Mission generation while
  // the old Runner still holds an otherwise unexpired job capability.
  const generationTwo = {
    ...generationOne,
    runId: 'run-generation-2',
    attemptId: 'attempt-generation-2',
    generation: 2,
    leaseExpiresAt: new Date(clock.getTime() + 120_000).toISOString()
  };
  storage.kv.put(missionLeaseKey, generationTwo);

  await assert.rejects(() => runner.heartbeat({
    jobId: oldJob.jobId,
    runnerId: oldClaim.capability.runnerId,
    leaseToken: oldClaim.capability.token
  }), /RUNNER_MISSION_FENCE_REJECTED/);
  await assert.rejects(() => runner.submitResult({
    jobId: oldJob.jobId,
    runnerId: oldClaim.capability.runnerId,
    leaseToken: oldClaim.capability.token,
    result: result(oldClaim.job)
  }), /RUNNER_MISSION_FENCE_REJECTED/);

  const recovered = await runner.reconcileExpiredLeases();
  assert.equal(recovered.requeued, 0, 'a stale generation must never be replayed');
  assert.equal(recovered.needsReconciliation, 1);
  const quarantined = await runner.getJob(oldJob.jobId);
  assert.equal(quarantined.state, 'needs_reconciliation');
  assert.equal(quarantined.quarantineReason, 'RUNNER_MISSION_GENERATION_STALE');
  assert.equal(quarantined.runnerReceipt, null);

  // The new generation receives a distinct job and can complete through the
  // independent verifier path using its own current Mission fence.
  const fenceTwo = {
    missionId: generationTwo.missionId,
    runId: generationTwo.runId,
    attemptId: generationTwo.attemptId,
    generation: generationTwo.generation
  };
  const { job: currentJob } = await runner.enqueue(task({
    runId: generationTwo.runId,
    idempotencyKey: 'generation-two-repair'
  }), fenceTwo);
  const currentClaim = await runner.claimNext({ runnerId: 'runner-generation-two' });
  assert.equal(currentClaim.job.jobId, currentJob.jobId);
  assert.deepEqual(currentClaim.job.missionFence, fenceTwo);

  const submitted = await runner.submitResult({
    jobId: currentJob.jobId,
    runnerId: 'runner-generation-two',
    leaseToken: currentClaim.capability.token,
    result: result(currentClaim.job)
  });
  assert.equal(submitted.state, 'result_submitted');
  assert.equal(runner.verifyReceipt(submitted.runnerReceipt), true);
  assert.deepEqual(submitted.runnerReceipt.missionFence, fenceTwo);

  await runner.beginVerification({
    jobId: currentJob.jobId,
    verifierId: 'independent-generation-two-verifier'
  });
  const completed = await runner.completeVerification({
    jobId: currentJob.jobId,
    verifierId: 'independent-generation-two-verifier',
    status: 'passed',
    evaluatorSha256: currentJob.evaluator.sha256,
    evidenceDigest: digest('independent-generation-two-evidence')
  });
  assert.equal(completed.state, 'completed');
  assert.equal(completed.verification.status, 'passed');
  assert.equal((await runner.getJob(oldJob.jobId)).state, 'needs_reconciliation');
  assert.equal((await runner.getJob(currentJob.jobId)).state, 'completed');
});
