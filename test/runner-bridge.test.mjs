import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { createRunnerBridge, memoryRunnerStore, projectRunnerJobToMissionTaskState, buildRunnerMissionTaskSettlementEvent } from '../src/runner/runner-bridge.mjs';
import { createDurableObjectRunnerStore } from '../src/runner/durable-object-store.mjs';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';
import { createDurableObjectMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const key = Buffer.alloc(32, 7);
const base = () => ({
  runId: 'run-1',
  projectId: 'project-1',
  missionId: 'mission-1',
  idempotencyKey: 'repair:project-1:abc123',
  source: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) },
  task: { kind: 'source-repair', instructions: 'Repair the failing route parser.', allowedWritePaths: ['src/repair/fixtures'] },
  evaluator: { id: 'frozen-unit-suite', sha256: digest('frozen-evaluator'), argv: ['node', '--test', 'test/repair.test.mjs'] }
});
const result = (job, overrides = {}) => ({
  status: 'completed', executed: true, sourceCommitSha: job.source.commitSha,
  evaluatorSha256: job.evaluator.sha256, workspaceSnapshotDigest: job.workspaceSnapshot?.manifestSha256 ?? null, argv: [...job.evaluator.argv], exitCode: 0,
  startedAt: '2026-12-03T10:00:00.000Z', finishedAt: '2026-12-03T10:00:04.000Z',
  artifactDigest: digest('candidate-artifact'), logsDigest: digest('runner-logs'), ...overrides
});
const bridge = (options = {}) => createRunnerBridge({
  store: options.store ?? memoryRunnerStore(), signingKey: key,
  now: options.now ?? (() => new Date('2026-12-03T10:00:10.000Z')),
  leaseMs: options.leaseMs ?? 30_000,
  maxAttempts: options.maxAttempts ?? 2
});

test('Mission continuation settlement evidence is derived from exact durable Runner records', async () => {
  const runner = bridge();
  const identity = {
    projectId: 'project-1', missionId: 'mission-1',
    planDigest: digest('compiled-plan'), runId: 'run-1',
    attemptId: 'attempt-1', generation: 4
  };
  assert.deepEqual(await runner.getMissionRunSettlementEvidence(identity), {
    status: 'none', ...identity
  });

  await runner.enqueue({
    ...base(),
    missionTask: {
      taskId: 'task-1', planDigest: identity.planDigest,
      claimId: 'claim_0123456789abcdef'
    }
  }, {
    missionId: identity.missionId, runId: identity.runId,
    attemptId: identity.attemptId, generation: identity.generation
  });
  const pending = await runner.getMissionRunSettlementEvidence(identity);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.reason, 'RUNNER_SETTLEMENT_RECEIPT_SIGNATURE_INVALID');
});

test('verified Runner receipt produces generation-bound continuation evidence only after outbox delivery', async () => {
  const runner = bridge();
  const identity = {
    projectId: 'project-1', missionId: 'mission-1',
    planDigest: digest('compiled-plan'), runId: 'run-1',
    attemptId: 'attempt-1', generation: 4
  };
  const fence = {
    missionId: identity.missionId, runId: identity.runId,
    attemptId: identity.attemptId, generation: identity.generation
  };
  await runner.enqueue({
    ...base(),
    missionTask: {
      taskId: 'task-1', planDigest: identity.planDigest,
      claimId: 'claim_0123456789abcdef'
    }
  }, fence);
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  const submitted = await runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  await runner.beginVerification({ jobId: claim.job.jobId, verifierId: 'holdout-verifier' });
  await runner.completeVerification({
    jobId: claim.job.jobId, verifierId: 'holdout-verifier', status: 'passed',
    evaluatorSha256: claim.job.evaluator.sha256,
    evidenceDigest: digest('independent-checks'),
    artifactDigest: submitted.runnerResult.artifactDigest
  });
  const beforeDelivery = await runner.getMissionRunSettlementEvidence(identity);
  assert.equal(beforeDelivery.status, 'pending');
  await runner.flushMissionOutbox({ appendMissionEvent: async () => ({ seq: 1 }) });
  const evidence = await runner.getMissionRunSettlementEvidence(identity);
  assert.equal(evidence.status, 'reconciled', evidence.reason);
  assert.equal(evidence.jobCount, 1);
  assert.match(evidence.receiptDigest, /^[a-f0-9]{64}$/);
  const wrongGeneration = await runner.getMissionRunSettlementEvidence({
    ...identity, generation: identity.generation + 1
  });
  assert.equal(wrongGeneration.status, 'pending');
});

test('enqueue is idempotent and rejects a reused key with different work', async () => {
  const runner = bridge();
  const first = await runner.enqueue(base());
  const duplicate = await runner.enqueue(base());
  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(first.job.jobId, duplicate.job.jobId);
  await assert.rejects(() => runner.enqueue({ ...base(), task: { ...base().task, instructions: 'Different task' } }), /RUNNER_IDEMPOTENCY_CONFLICT/);
});

test('runner lifecycle remains bound to the exact committed Mission task and claim', async () => {
  const runner = bridge();
  const input = {
    ...base(),
    missionTask: {
      taskId: 'repair-source',
      planDigest: digest('compiled-mission-plan'),
      claimId: 'claim_0123456789abcdef'
    }
  };
  const { job } = await runner.enqueue(input);
  assert.deepEqual(job.missionTask, input.missionTask);
  assert.deepEqual(job.missionOutbox[0].payload.missionTask, input.missionTask);
  const claim = await runner.claimNext({ runnerId: 'mission-task-runner' });
  const events = await runner.listMissionOutbox({ missionId: 'mission-1' });
  assert.ok(events.every(event => event.payload.missionTask.taskId === 'repair-source'));
  assert.ok(events.every(event => event.payload.missionTask.planDigest === input.missionTask.planDigest));
  assert.ok(events.every(event => event.payload.missionTask.claimId === input.missionTask.claimId));
  assert.equal(claim.job.missionTask.claimId, input.missionTask.claimId);
  await assert.rejects(() => runner.enqueue({
    ...base(), missionTask: { ...input.missionTask, planDigest: 'not-a-digest' }
  }), /RUNNER_MISSION_TASK_LINK_INVALID/);
});

test('claim grants a job-scoped capability and persists only its digest', async () => {
  const runner = bridge();
  const { job } = await runner.enqueue(base());
  const claimed = await runner.claimNext({ runnerId: 'ephemeral-runner-1', supportedKinds: ['source-repair'] });
  assert.equal(claimed.job.jobId, job.jobId);
  assert.equal(claimed.capability.scope.sourceCommitSha, job.source.commitSha);
  assert.equal(claimed.job.lease.tokenDigest, digest(claimed.capability.token));
  assert.equal(claimed.job.lease.tokenDigest.includes(claimed.capability.token), false);
  assert.equal(await runner.claimNext({ runnerId: 'ephemeral-runner-2' }), null);
});

test('write scope rejects protected workflow and security paths before queueing', async () => {
  const runner = bridge();
  await assert.rejects(() => runner.enqueue({
    ...base(), task: { ...base().task, allowedWritePaths: ['.github/workflows'] }
  }), /RUNNER_WRITE_SCOPE_DENIED/);
});

test('runner snapshot access is lease-bound and result receipts bind the exact project revision', async () => {
  const runner = bridge();
  const workspaceSnapshot = {
    snapshotId: 'b'.repeat(32), revision: 7, manifestSha256: digest('workspace-revision-7')
  };
  await runner.enqueue({ ...base(), workspaceSnapshot });
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  assert.deepEqual(claim.capability.scope.workspaceSnapshot, workspaceSnapshot);
  assert.deepEqual(await runner.authorizeWorkspaceSnapshot({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token
  }), workspaceSnapshot);
  await assert.rejects(() => runner.authorizeWorkspaceSnapshot({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: 'x'.repeat(48)
  }), /RUNNER_LEASE_DENIED/);
  await assert.rejects(() => runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job, { workspaceSnapshotDigest: digest('wrong-workspace') })
  }), /RUNNER_RESULT_WORKSPACE_SNAPSHOT_MISMATCH/);
  const submitted = await runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  assert.equal(submitted.runnerReceipt.workspaceSnapshotDigest, workspaceSnapshot.manifestSha256);
});

test('candidate artifact upload authorization is bound to the live Runner lease and exact Mission input', async () => {
  const runner = bridge();
  const workspaceSnapshot = {
    snapshotId: 'f'.repeat(32), revision: 9, manifestSha256: digest('workspace-input')
  };
  await runner.enqueue({
    ...base(), workspaceSnapshot,
    missionTask: { taskId: 'repair-source', planDigest: digest('plan'), claimId: 'claim_0123456789abcdef' }
  });
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  assert.deepEqual(await runner.authorizeArtifactUpload({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token
  }), {
    jobId: claim.job.jobId, projectId: 'project-1', missionId: 'mission-1',
    taskId: 'repair-source', sourceCommitSha: base().source.commitSha,
    workspaceSnapshotDigest: workspaceSnapshot.manifestSha256, runnerId: 'runner-a', attempt: 1
  });
  await assert.rejects(() => runner.authorizeArtifactUpload({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: 'x'.repeat(48)
  }), /RUNNER_LEASE_DENIED/);
  await assert.rejects(() => runner.authorizeArtifactUpload({
    jobId: claim.job.jobId, runnerId: 'runner-b', leaseToken: claim.capability.token
  }), /RUNNER_LEASE_DENIED/);
});

test('lease expiry allows a bounded retry but rejects late results', async () => {
  let clock = new Date('2026-12-03T10:00:10.000Z');
  const runner = bridge({ now: () => clock });
  await runner.enqueue(base());
  const first = await runner.claimNext({ runnerId: 'runner-a' });
  clock = new Date('2026-12-03T10:00:41.000Z');
  await assert.rejects(() => runner.submitResult({
    jobId: first.job.jobId, runnerId: 'runner-a', leaseToken: first.capability.token,
    result: result(first.job)
  }), /RUNNER_LEASE_EXPIRED/);
  const retry = await runner.claimNext({ runnerId: 'runner-b' });
  assert.equal(retry.job.attempt, 2);
});

test('expired jobs beyond the attempt budget are moved to reconciliation', async () => {
  let clock = new Date('2026-12-03T10:00:10.000Z');
  const runner = bridge({ now: () => clock });
  await runner.enqueue(base());
  const first = await runner.claimNext({ runnerId: 'runner-a' });
  clock = new Date('2026-12-03T10:00:41.000Z');
  const second = await runner.claimNext({ runnerId: 'runner-b' });
  assert.equal(second.job.attempt, 2);
  clock = new Date('2026-12-03T10:01:12.000Z');
  assert.equal(await runner.claimNext({ runnerId: 'runner-c' }), null);
  const job = await runner.getJob(first.job.jobId);
  assert.equal(job.state, 'needs_reconciliation');
  assert.equal(job.lease, null);
});

test('result receipt binds source, evaluator and artifact and is signed by the bridge', async () => {
  const runner = bridge();
  await runner.enqueue(base());
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  const updated = await runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  assert.equal(updated.state, 'result_submitted');
  assert.equal(runner.verifyReceipt(updated.runnerReceipt), true);
  assert.equal(runner.verifyReceipt({ ...updated.runnerReceipt, resultDigest: digest('tampered') }), false);
  assert.equal(updated.runnerReceipt.sourceCommitSha, claim.job.source.commitSha);
});

test('runner cannot verify its own result; independent verifier must close the job', async () => {
  const runner = bridge();
  await runner.enqueue(base());
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  const submitted = await runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  await assert.rejects(() => runner.beginVerification({ jobId: claim.job.jobId, verifierId: 'runner-a' }), /RUNNER_VERIFIER_NOT_INDEPENDENT/);
  await runner.beginVerification({ jobId: claim.job.jobId, verifierId: 'holdout-verifier' });
  const completed = await runner.completeVerification({
    jobId: claim.job.jobId, verifierId: 'holdout-verifier', status: 'passed',
    evaluatorSha256: claim.job.evaluator.sha256, evidenceDigest: digest('independent-checks')
  });
  assert.equal(completed.state, 'completed');
  assert.equal(completed.runnerReceipt.signature, submitted.runnerReceipt.signature);
});

test('verification cannot pass without an artifact or with a different evaluator', async () => {
  const runner = bridge();
  await runner.enqueue(base());
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  await runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job, { artifactDigest: null })
  });
  await runner.beginVerification({ jobId: claim.job.jobId, verifierId: 'verifier-b' });
  await assert.rejects(() => runner.completeVerification({
    jobId: claim.job.jobId, verifierId: 'verifier-b', status: 'passed',
    evaluatorSha256: digest('wrong'), evidenceDigest: digest('checks')
  }), /RUNNER_VERIFIER_EVALUATOR_MISMATCH/);
  await assert.rejects(() => runner.completeVerification({
    jobId: claim.job.jobId, verifierId: 'verifier-b', status: 'passed',
    evaluatorSha256: claim.job.evaluator.sha256, evidenceDigest: digest('checks')
  }), /RUNNER_PASS_WITHOUT_ARTIFACT/);
});

test('parallel claims use atomic compare-and-swap and never hand out the same lease', async () => {
  const runner = bridge();
  await runner.enqueue(base());
  const claims = await Promise.all([
    runner.claimNext({ runnerId: 'runner-a' }),
    runner.claimNext({ runnerId: 'runner-b' })
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
});

test('result must execute the exact pinned evaluator argv and completed requires exit zero', async () => {
  const runner = bridge();
  await runner.enqueue(base());
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  await assert.rejects(() => runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job, { argv: ['node', '-e', 'process.exit(0)'] })
  }), /RUNNER_RESULT_ARGV_MISMATCH/);
  await assert.rejects(() => runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job, { exitCode: 2 })
  }), /RUNNER_COMPLETED_WITH_NONZERO_EXIT/);
  const accepted = await runner.submitResult({
    jobId: claim.job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  assert.equal(accepted.state, 'result_submitted');
});


test('every runner job is mission-bound and its state transitions enter a durable outbox', async () => {
  const runner = bridge();
  const input = base();
  delete input.missionId;
  await assert.rejects(() => runner.enqueue(input), /RUNNER_MISSION_ID_REQUIRED/);
  const { job } = await runner.enqueue(base());
  assert.equal(job.missionOutbox.length, 1);
  assert.equal(job.missionOutbox[0].payload.state, 'queued');
  const claim = await runner.claimNext({ runnerId: 'runner-outbox' });
  const queued = await runner.listMissionOutbox({ missionId: 'mission-1' });
  assert.deepEqual(queued.map(event => event.payload.state), ['queued', 'running']);
  assert.ok(queued.every(event => event.projectId === 'project-1' && event.runId === 'run-1'));
  assert.equal(claim.job.missionOutbox.length, 2);
});

test('mission outbox retries idempotently and acknowledges only after journal append', async () => {
  const runner = bridge();
  await runner.enqueue(base());
  await runner.claimNext({ runnerId: 'runner-outbox' });
  const calls = [];
  let failOnce = true;
  const appendMissionEvent = async event => {
    calls.push(event.idempotencyKey);
    if (failOnce) { failOnce = false; throw new Error('journal temporarily unavailable'); }
    return { event: { seq: calls.length } };
  };
  await assert.rejects(() => runner.flushMissionOutbox({ appendMissionEvent }), /journal temporarily unavailable/);
  assert.equal((await runner.listMissionOutbox({ missionId: 'mission-1', pendingOnly: true })).length, 2);
  const delivered = await runner.flushMissionOutbox({ appendMissionEvent });
  assert.equal(delivered.delivered, 2);
  assert.equal(delivered.remaining, 0);
  assert.equal(calls[0], calls[1]);
  assert.notEqual(calls[1], calls[2]);
  const events = await runner.listMissionOutbox({ missionId: 'mission-1' });
  assert.ok(events.every(event => event.deliveredAt && Number.isSafeInteger(event.journalSeq)));
});


function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({ prefix = '', startAfter = null, reverse = false, limit = null } = {}) {
      let entries = [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter))
        .sort(([a], [b]) => a.localeCompare(b));
      if (reverse) entries.reverse();
      if (Number.isSafeInteger(limit)) entries = entries.slice(0, limit);
      return entries.map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('expired runner leases are requeued or reconciled and produce Mission evidence', async () => {
  let clock = new Date('2026-12-03T10:00:10.000Z');
  const runner = bridge({ now: () => clock, leaseMs: 5_000, maxAttempts: 2 });
  await runner.enqueue(base());
  const first = await runner.claimNext({ runnerId: 'runner-a' });
  clock = new Date('2026-12-03T10:00:16.000Z');
  const recovered = await runner.reconcileExpiredLeases();
  assert.equal(recovered.requeued, 1);
  assert.equal((await runner.getJob(first.job.jobId)).state, 'queued');
  await runner.claimNext({ runnerId: 'runner-b' });
  clock = new Date('2026-12-03T10:00:22.000Z');
  const exhausted = await runner.reconcileExpiredLeases();
  assert.equal(exhausted.needsReconciliation, 1);
  assert.equal((await runner.getJob(first.job.jobId)).state, 'needs_reconciliation');
  const events = await runner.listMissionOutbox({ missionId: 'mission-1' });
  assert.deepEqual(events.map(event => event.payload.state),
    ['queued', 'running', 'queued', 'running', 'needs_reconciliation']);
});

test('runner recovery snapshot is mission-scoped and exposes no lease capability', async () => {
  const runner = bridge();
  const { job } = await runner.enqueue(base());
  const claim = await runner.claimNext({ runnerId: 'private-runner' });
  const [snapshot] = await runner.getMissionRecoverySnapshot({ missionId: 'mission-1' });
  assert.equal(snapshot.jobId, job.jobId);
  assert.equal(snapshot.runId, 'run-1');
  assert.equal(snapshot.state, 'running');
  assert.equal(snapshot.lease.runnerId, 'private-runner');
  assert.equal('token' in snapshot.lease, false);
  assert.equal(JSON.stringify(snapshot).includes(claim.capability.token), false);
});

test('runner lifecycle is reconciled into the canonical Mission event stream', async () => {
  const storage = fakeStorage();
  const missionStore = createDurableObjectMissionStore({ storage });
  await missionStore.append({
    projectId: 'project-1', missionId: 'mission-1', type: 'mission.accepted',
    actor: { kind: 'operator', id: 'commander' }, correlationId: 'mission-1',
    idempotencyKey: 'mission-accepted-1', payload: { goal: 'Run the local evaluator' }
  });
  const runner = bridge({ store: createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' }) });
  const appendMissionEvent = command => missionStore.append({
    ...command, actor: { kind: 'system', id: 'runner-bridge' }
  });
  const { job } = await runner.enqueue(base());
  await runner.flushMissionOutbox({ appendMissionEvent });
  const claim = await runner.claimNext({ runnerId: 'runner-mission' });
  await runner.flushMissionOutbox({ appendMissionEvent });
  await runner.heartbeat({ jobId: job.jobId, runnerId: 'runner-mission', leaseToken: claim.capability.token });
  await runner.flushMissionOutbox({ appendMissionEvent });
  await runner.submitResult({
    jobId: job.jobId, runnerId: 'runner-mission', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  await runner.flushMissionOutbox({ appendMissionEvent });
  await runner.beginVerification({ jobId: job.jobId, verifierId: 'independent-verifier' });
  await runner.flushMissionOutbox({ appendMissionEvent });
  await runner.completeVerification({
    jobId: job.jobId, verifierId: 'independent-verifier', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest: digest('independent-verification')
  });
  await runner.flushMissionOutbox({ appendMissionEvent });
  const events = await missionStore.listEvents({ projectId: 'project-1', missionId: 'mission-1' });
  assert.deepEqual(events.slice(1).map(event => event.payload.state),
    ['queued', 'running', 'running', 'result_submitted', 'verifying', 'completed']);
  assert.ok(events.slice(1).every(event => event.type === 'mission.runner_activity'));
  assert.match(events.at(-1).payload.receiptDigest, /^[a-f0-9]{64}$/);
  assert.equal((await runner.listMissionOutbox({ missionId: 'mission-1', pendingOnly: true })).length, 0);
});


test('terminal Runner verification exposes a minimal Mission-task settlement recovery record', async () => {
  const runner = bridge();
  const missionTask = {
    taskId: 'repair-source', planDigest: digest('compiled-plan'),
    claimId: 'claim_0123456789abcdef'
  };
  const { job } = await runner.enqueue({ ...base(), missionTask });
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  await runner.submitResult({
    jobId: job.jobId, runnerId: 'runner-a', leaseToken: claim.capability.token,
    result: result(claim.job)
  });
  await runner.beginVerification({ jobId: job.jobId, verifierId: 'separate-verifier' });
  await runner.completeVerification({
    jobId: job.jobId, verifierId: 'separate-verifier', status: 'passed',
    evaluatorSha256: job.evaluator.sha256, evidenceDigest: digest('proof'),
    artifactDigest: result(claim.job).artifactDigest
  });
  const [record] = await runner.listMissionTaskSettlements();
  assert.equal(record.jobId, job.jobId);
  assert.equal(record.projectId, 'project-1');
  assert.equal(record.missionId, 'mission-1');
  assert.deepEqual(record.missionTask, missionTask);
  assert.equal(record.state, 'completed');
  assert.equal(record.verification.status, 'passed');
  assert.equal(record.artifactDigest, result(claim.job).artifactDigest);
  assert.equal(record.verification.artifactDigest, record.artifactDigest);
  const terminalJob = await runner.getJob(job.jobId);
  assert.equal(record.resultDigest, terminalJob.runnerReceipt.resultDigest);
  assert.equal('lease' in record, false);
  assert.equal(JSON.stringify(record).includes(claim.capability.token), false);
});

test('Runner settlement recovery quarantines unresolved runner outcomes', async () => {
  const runner = bridge({ maxAttempts: 1, leaseMs: 5_000, now: (() => {
    let ms = Date.parse('2026-12-03T10:00:10.000Z');
    return () => new Date(ms += 6_000);
  })() });
  await runner.enqueue({ ...base(), missionTask: {
    taskId: 'repair-source', planDigest: digest('compiled-plan'),
    claimId: 'claim_0123456789abcdef'
  } });
  await runner.claimNext({ runnerId: 'runner-a' });
  const expired = await runner.reconcileExpiredLeases();
  assert.equal(expired.needsReconciliation, 1);
  const [recovery] = await runner.listMissionTaskSettlements();
  assert.equal(recovery.state, 'needs_reconciliation');
  assert.equal(recovery.verification, null);
});


test('Runner-to-Mission projection accepts only matching terminal verification pairs', () => {
  const base = {
    jobId: 'runner-job-1', resultDigest: digest('result'), receiptDigest: digest('receipt'),
    updatedAt: '2026-12-11T07:00:00.000Z',
    verification: {
      verifierId: 'independent-verifier', evaluatorSha256: digest('evaluator'),
      evidenceDigest: digest('evidence'), status: 'passed'
    }
  };
  const passed = projectRunnerJobToMissionTaskState({ ...base, state: 'completed' });
  assert.equal(passed.status, 'completed');
  assert.equal(passed.verification.status, 'passed');
  assert.equal(passed.result.runnerJobId, 'runner-job-1');
  assert.equal(passed.resultDigest, digest(canonicalJson(passed.result)));
  assert.equal(passed.verification.resultDigest, passed.resultDigest);
  assert.notEqual(passed.resultDigest, passed.result.resultDigest);

  const artifactDigest = digest('candidate-artifact');
  const missionBound = projectRunnerJobToMissionTaskState({
    ...base, state: 'completed', missionTask: { taskId: 'build', claimId: 'claim-1234567890123456' }, artifactDigest,
    verification: { ...base.verification, artifactDigest }
  });
  assert.equal(missionBound.status, 'completed');
  assert.equal(missionBound.result.artifactDigest, artifactDigest);
  assert.equal(missionBound.result.claimId, 'claim-1234567890123456');
  assert.equal(missionBound.verification.status, 'not_run');
  assert.equal(missionBound.verification.reason, 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION');
  assert.equal(missionBound.verification.artifactDigest, artifactDigest);
  assert.equal(missionBound.resultDigest, digest(canonicalJson(missionBound.result)));
  assert.equal(missionBound.verification.resultDigest, missionBound.resultDigest);
  const mismatchedArtifact = projectRunnerJobToMissionTaskState({
    ...base, state: 'completed', missionTask: { taskId: 'build' }, artifactDigest,
    verification: { ...base.verification, artifactDigest: digest('other-artifact') }
  });
  assert.equal(mismatchedArtifact.status, 'unknown');

  const failed = projectRunnerJobToMissionTaskState({
    ...base, state: 'failed', verification: { ...base.verification, status: 'failed' }
  });
  assert.equal(failed.status, 'completed');
  assert.equal(failed.verification.status, 'failed');

  for (const inconsistent of [
    { ...base, state: 'completed', verification: { ...base.verification, status: 'failed' } },
    { ...base, state: 'failed', verification: { ...base.verification, status: 'passed' } },
    { ...base, state: 'cancelled', verification: base.verification },
    { ...base, state: 'completed', verification: { ...base.verification, status: 'needs_human' } },
    { ...base, state: 'completed', verification: { ...base.verification, status: 'not_run' } },
    { ...base, state: 'completed', verification: { status: 'passed' } }
  ]) {
    const quarantined = projectRunnerJobToMissionTaskState(inconsistent);
    assert.equal(quarantined.status, 'unknown');
    assert.equal(typeof quarantined.reason, 'string');
    assert.equal(quarantined.verification, undefined);
  }
});


test('Runner settlement evidence projects only after exact task claim and all proof digests match', () => {
  const link = { taskId: 'build', planDigest: digest('plan'), claimId: 'claim-1234567890123456' };
  const artifactDigest = digest('candidate-artifact');
  const job = {
    jobId: '2'.repeat(32), projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
    source: { commitSha: 'a'.repeat(40) }, payloadDigest: digest('runner-payload'),
    evaluator: { id: 'frozen-evaluator', sha256: digest('evaluator') },
    missionFence: { missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 2 },
    missionTask: { taskId: link.taskId, planDigest: link.planDigest, claimId: link.claimId },
    artifactDigest, state: 'completed', updatedAt: '2026-12-11T07:00:00.000Z',
    resultDigest: digest('result-2'), receiptDigest: digest('receipt-2'),
    verification: {
      status: 'passed', verifierId: 'independent-verifier', evaluatorSha256: digest('evaluator'),
      evidenceDigest: digest('evidence'), artifactDigest, attestationRequired: false
    }
  };
  const projected = projectRunnerJobToMissionTaskState(job);
  const state = projected;
  const taskState = {
    status: 'completed', claimId: link.claimId,
    result: projected.result,
    resultDigest: projected.resultDigest,
    verification: { ...projected.verification }
  };
  const event = buildRunnerMissionTaskSettlementEvent({ job, link, state, taskState });
  assert.equal(event.type, 'mission.task_activity');
  assert.equal(event.payload.activity, 'task_completed');
  assert.equal(event.payload.runnerJobId, job.jobId);
  assert.equal(event.payload.receiptDigest, job.receiptDigest);
  assert.equal(event.payload.artifactDigest, artifactDigest);
  assert.equal(event.payload.runId, job.runId);
  assert.equal(event.payload.sourceCommitSha, job.source.commitSha);
  assert.equal(event.payload.payloadDigest, job.payloadDigest);
  assert.equal(event.payload.evaluatorId, job.evaluator.id);
  assert.equal(event.payload.evidenceDigest, state.verification.evidenceDigest);
  assert.match(event.payload.evidenceId, /^runner_ev_[a-f0-9]{64}$/);
  assert.equal(event.payload.evidenceSchema, 'nyaninja/runner-mission-evidence/v1');
  assert.match(event.idempotencyKey, /^mission-runner-settlement:v1:[a-f0-9]{64}$/);
  assert.equal(buildRunnerMissionTaskSettlementEvent({
    job, link: { ...link, claimId: 'different-claim-123456' }, state, taskState
  }), null);
  assert.equal(buildRunnerMissionTaskSettlementEvent({
    job, link, state, taskState: { ...taskState, result: { ...taskState.result, receiptDigest: digest('wrong') } }
  }), null);
  assert.equal(buildRunnerMissionTaskSettlementEvent({
    job: { ...job, evaluator: { ...job.evaluator, sha256: digest('different-evaluator') } },
    link, state, taskState
  }), null);
  const missionVerified = buildRunnerMissionTaskSettlementEvent({
    job, link, state,
    taskState: {
      ...taskState,
      verification: { status: 'passed', resultDigest: taskState.resultDigest, verifier: 'mission_verify_runner_settlement@1.0.0' }
    }
  });
  assert.equal(missionVerified.payload.evidenceDigest, state.verification.evidenceDigest);
});


test('Mission generation fences Runner claims, heartbeats, late results and expired-job recovery atomically', async () => {
  const storage = fakeStorage();
  let clock = new Date();
  const missionId = 'mission-1';
  const missionLeaseKey = 'nyaninja:mission-run-lease:' + digest(missionId);
  const lease = {
    schema: 'nyaninja/mission-run-lease/v2', missionId,
    runId: 'run-1', attemptId: 'attempt-1', generation: 1,
    status: 'running', leaseExpiresAt: new Date(clock.getTime() + 120_000).toISOString(),
    updatedAt: clock.toISOString()
  };
  storage.kv.put(missionLeaseKey, lease);
  const runnerStore = createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' });
  const runner = createRunnerBridge({
    store: runnerStore, signingKey: key, now: () => clock, leaseMs: 5_000,
    requireMissionFence: true
  });
  const fence = { missionId, runId: lease.runId, attemptId: lease.attemptId, generation: lease.generation };
  const { job } = await runner.enqueue(base(), fence);
  assert.deepEqual(job.missionFence, fence);
  const claimed = await runner.claimNext({ runnerId: 'fenced-runner' });
  assert.equal(claimed.job.jobId, job.jobId);

  // Simulate a verified Mission takeover: generation 2 owns the Mission now.
  storage.kv.put(missionLeaseKey, {
    ...lease, runId: 'run-2', attemptId: 'attempt-2', generation: 2,
    leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  });
  await assert.rejects(() => runner.heartbeat({
    jobId: job.jobId, runnerId: 'fenced-runner', leaseToken: claimed.capability.token
  }), /RUNNER_MISSION_FENCE_REJECTED/);
  await assert.rejects(() => runner.submitResult({
    jobId: job.jobId, runnerId: 'fenced-runner', leaseToken: claimed.capability.token,
    result: result(claimed.job)
  }), /RUNNER_MISSION_FENCE_REJECTED/);

  // An expired job from the old generation is quarantined, never requeued.
  clock = new Date(clock.getTime() + 6_000);
  const recovery = await runner.reconcileExpiredLeases();
  assert.equal(recovery.requeued, 0);
  assert.equal(recovery.needsReconciliation, 1);
  const quarantined = await runner.getJob(job.jobId);
  assert.equal(quarantined.state, 'needs_reconciliation');
  assert.equal(quarantined.quarantineReason, 'RUNNER_MISSION_GENERATION_STALE');
});


test('Mission task lease renewal and settlement share the atomic Mission generation fence', async () => {
  const storage = fakeStorage();
  const missionId = 'mission-1';
  const missionLeaseKey = 'nyaninja:mission-run-lease:' + digest(missionId);
  const now = Date.now();
  const lease = {
    missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1,
    status: 'running', leaseExpiresAt: new Date(now + 120_000).toISOString()
  };
  storage.kv.put(missionLeaseKey, lease);
  const taskStore = createDurableObjectMissionTaskStore({ storage, requireMissionFence: true });
  const task = {
    projectId: 'project-1', missionId, planDigest: digest('plan'),
    taskId: 'repair-source', claimId: 'claim_0123456789abcdef',
    ownerId: 'runner', maxParallelism: 1,
    leaseExpiresAt: new Date(now + 60_000).toISOString(), now
  };
  const staleFence = { missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  await assert.rejects(() => taskStore.claimTask(task), /MISSION_RUN_FENCE_REJECTED/);
  await assert.rejects(() => taskStore.claimTask({
    ...task, missionFence: { ...staleFence, missionId: 'another-mission' }
  }), /MISSION_RUN_FENCE_REJECTED/);
  assert.deepEqual(await taskStore.claimTask({ ...task, missionFence: staleFence }), { claimed: true });
  storage.kv.put(missionLeaseKey, {
    ...lease, runId: 'run-2', attemptId: 'attempt-2', generation: 2
  });
  await assert.rejects(() => taskStore.claimTask({
    ...task, taskId: 'new-task', claimId: 'claim_abcdef0123456789', missionFence: staleFence
  }), /MISSION_RUN_FENCE_REJECTED/);
  await assert.rejects(() => taskStore.renewTaskLease({
    ...task, missionFence: staleFence, leaseExpiresAt: new Date(now + 90_000).toISOString()
  }), /MISSION_RUN_FENCE_REJECTED/);
  await assert.rejects(() => taskStore.settleTask({
    ...task, missionFence: staleFence, state: { status: 'completed', result: { ok: true } }
  }), /MISSION_RUN_FENCE_REJECTED/);
  const states = await taskStore.getTaskStates(task);
  assert.equal(states['repair-source'].status, 'running');
});


test('production Runner mode quarantines queued legacy jobs that lack a Mission generation fence', async () => {
  const runner = createRunnerBridge({
    store: memoryRunnerStore(), signingKey: key,
    now: () => new Date('2026-12-03T10:00:10.000Z'),
    requireMissionFence: true
  });
  const { job } = await runner.enqueue(base());
  assert.equal(await runner.claimNext({ runnerId: 'legacy-runner' }), null);
  const quarantined = await runner.getJob(job.jobId);
  assert.equal(quarantined.state, 'needs_reconciliation');
  assert.equal(quarantined.quarantineReason, 'RUNNER_MISSION_FENCE_MISSING');
});


test('production Runner never replays an expired or malformed execution lease', async () => {
  const storage = fakeStorage();
  let clock = new Date();
  const missionId = 'mission-1';
  storage.kv.put('nyaninja:mission-run-lease:' + digest(missionId), {
    missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1,
    status: 'running', leaseExpiresAt: new Date(clock.getTime() + 120_000).toISOString()
  });
  const store = createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' });
  const runner = createRunnerBridge({
    store, signingKey: key, now: () => clock, leaseMs: 5_000,
    requireMissionFence: true
  });
  const fence = { missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  const { job } = await runner.enqueue(base(), fence);
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  assert.equal(claim.job.jobId, job.jobId);

  clock = new Date(clock.getTime() + 6_000);
  assert.equal(await runner.claimNext({ runnerId: 'runner-b' }), null);
  const expired = await runner.getJob(job.jobId);
  assert.equal(expired.state, 'needs_reconciliation');
  assert.equal(expired.quarantineReason, 'RUNNER_LEASE_EXPIRED_OUTCOME_UNKNOWN');
  assert.equal(expired.attempt, 1);

  const malformed = await runner.enqueue({ ...base(), idempotencyKey: 'malformed-expiry-test' }, fence);
  const malformedClaim = await runner.claimNext({ runnerId: 'runner-c' });
  assert.equal(malformedClaim.job.jobId, malformed.job.jobId);
  const claimedJob = await runner.getJob(malformed.job.jobId);
  assert.equal(await store.compareAndSwap(
    'runner-job:' + claimedJob.jobId, claimedJob.version,
    { ...claimedJob, lease: { ...claimedJob.lease, expiresAt: 'not-a-date' } }, fence
  ), true);
  const recovery = await runner.reconcileExpiredLeases();
  assert.equal(recovery.requeued, 0);
  assert.equal((await runner.getJob(malformed.job.jobId)).state, 'needs_reconciliation');
  assert.equal((await runner.getJob(malformed.job.jobId)).quarantineReason, 'RUNNER_LEASE_EXPIRED_OUTCOME_UNKNOWN');
});


test('Runner recovery proactively quarantines active jobs as soon as Mission generation changes', async () => {
  const storage = fakeStorage();
  let clock = new Date();
  const missionId = 'mission-1';
  const missionLeaseKey = 'nyaninja:mission-run-lease:' + digest(missionId);
  const lease = {
    missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1,
    status: 'running', leaseExpiresAt: new Date(clock.getTime() + 120_000).toISOString()
  };
  storage.kv.put(missionLeaseKey, lease);
  const store = createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' });
  const runner = createRunnerBridge({
    store, signingKey: key, now: () => clock, leaseMs: 60_000,
    requireMissionFence: true
  });
  const fence = { missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  const { job } = await runner.enqueue(base(), fence);
  const claim = await runner.claimNext({ runnerId: 'runner-a' });
  assert.equal(claim.job.jobId, job.jobId);

  storage.kv.put(missionLeaseKey, {
    ...lease, runId: 'run-2', attemptId: 'attempt-2', generation: 2
  });
  const recovery = await runner.reconcileExpiredLeases();
  assert.equal(recovery.requeued, 0);
  assert.equal(recovery.needsReconciliation, 1);
  const quarantined = await runner.getJob(job.jobId);
  assert.equal(quarantined.state, 'needs_reconciliation');
  assert.equal(quarantined.quarantineReason, 'RUNNER_MISSION_GENERATION_STALE');
  assert.equal(quarantined.lease, null);
});

test('Mission takeover racing between Runner read and CAS blocks the stale write atomically', async () => {
  const storage = fakeStorage();
  const missionId = 'mission-cas-race';
  const missionLeaseKey = 'nyaninja:mission-run-lease:' + digest(missionId);
  const lease = {
    missionId, runId: 'run-before', attemptId: 'attempt-before', generation: 1,
    status: 'running', leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  };
  storage.kv.put(missionLeaseKey, lease);
  const durable = createDurableObjectRunnerStore({ storage, prefix: 'nyaninja:runner:' });
  let takeOverAtNextCas = false;
  const store = {
    get: (...args) => durable.get(...args),
    list: (...args) => durable.list(...args),
    putIfAbsent: (...args) => durable.putIfAbsent(...args),
    assertMissionFence: (...args) => durable.assertMissionFence(...args),
    deleteIfVersion: (...args) => durable.deleteIfVersion(...args),
    compareAndSwap: async (...args) => {
      if (takeOverAtNextCas) {
        takeOverAtNextCas = false;
        // Deterministically place generation takeover after Runner read/update,
        // but before the storage transaction performs the conditional write.
        storage.kv.put(missionLeaseKey, {
          ...lease, runId: 'run-after', attemptId: 'attempt-after', generation: 2,
          leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
        });
      }
      return durable.compareAndSwap(...args);
    }
  };
  const runner = createRunnerBridge({
    store, signingKey: key, leaseMs: 60_000, requireMissionFence: true
  });
  const fence = { missionId, runId: lease.runId, attemptId: lease.attemptId, generation: 1 };
  const { job } = await runner.enqueue({ ...base(), missionId, runId: lease.runId }, fence);
  const claim = await runner.claimNext({ runnerId: 'race-runner' });
  assert.equal(claim.job.jobId, job.jobId);
  const before = await runner.getJob(job.jobId);

  takeOverAtNextCas = true;
  await assert.rejects(() => runner.heartbeat({
    jobId: job.jobId, runnerId: 'race-runner', leaseToken: claim.capability.token
  }), /RUNNER_MISSION_FENCE_REJECTED/);

  const afterRejectedHeartbeat = await runner.getJob(job.jobId);
  assert.equal(afterRejectedHeartbeat.version, before.version);
  assert.equal(afterRejectedHeartbeat.heartbeatSeq, before.heartbeatSeq);
  assert.equal(afterRejectedHeartbeat.state, 'running');

  await assert.rejects(() => runner.submitResult({
    jobId: job.jobId, runnerId: 'race-runner', leaseToken: claim.capability.token,
    result: result(claim.job)
  }), /RUNNER_MISSION_FENCE_REJECTED/);
  const recovery = await runner.reconcileExpiredLeases();
  assert.equal(recovery.requeued, 0);
  assert.equal(recovery.needsReconciliation, 1);
  const finalJob = await runner.getJob(job.jobId);
  assert.equal(finalJob.state, 'needs_reconciliation');
  assert.equal(finalJob.quarantineReason, 'RUNNER_MISSION_GENERATION_STALE');
  assert.equal(finalJob.runnerReceipt, null);
});


test('Mission task settlement pages advance by stable job ID without truncating later jobs', async () => {
  const rows = new Map();
  const store = {
    async get(key) { return rows.get(key) ?? null; },
    async list(prefix) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => structuredClone(value));
    },
    async putIfAbsent(key, value) {
      if (rows.has(key)) return { created: false, value: structuredClone(rows.get(key)) };
      rows.set(key, structuredClone(value));
      return { created: true, value: structuredClone(value) };
    },
    async compareAndSwap(key, version, value) {
      if (rows.get(key)?.version !== version) return false;
      rows.set(key, structuredClone(value));
      return true;
    },
    async deleteIfVersion(key, version) {
      if (rows.get(key)?.version !== version) return false;
      rows.delete(key);
      return true;
    }
  };
  for (const id of ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32)]) {
    rows.set('runner-job:' + id, {
      jobId: id, projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
      state: 'completed', version: 1,
      missionTask: { taskId: 'task-' + id.at(-1), planDigest: digest('plan'), claimId: 'claim_0123456789abcdef' },
      missionFence: null, runnerReceipt: null, verification: null, updatedAt: '2026-12-03T10:00:00.000Z'
    });
  }
  const runner = bridge({ store });
  const first = await runner.listMissionTaskSettlementsPage({ limit: 2 });
  assert.equal(first.items.length, 2);
  assert.equal(first.nextCursor, 'b'.repeat(32));
  const second = await runner.listMissionTaskSettlementsPage({ afterJobId: first.nextCursor, limit: 2 });
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].jobId, 'c'.repeat(32));
  assert.equal(second.nextCursor, null);
  assert.deepEqual(await runner.listMissionTaskSettlements({ limit: 2 }), first.items);
});

