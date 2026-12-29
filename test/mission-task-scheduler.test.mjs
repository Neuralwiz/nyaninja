import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore, createDurableObjectMissionTaskStore, createRemoteDurableObjectMissionTaskStore, runMissionTaskGraph } from '../src/core/mission-task-scheduler.mjs';

const profiles = [{ id: 'code', version: '1', permissions: ['workspace.write', 'tests.run'], maxRisk: 'write' }];
const task = (id, dependsOn = []) => ({ id, goal: `Complete ${id}`, capability: { id: 'code', version: '1' }, risk: 'write', permissions: ['workspace.write'], dependsOn, context: {}, resultSchema: 'nyaninja/task-result/v1' });
const plan = tasks => compileMissionPlan({ plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'm1', projectId: 'p1', maxParallelism: 2, tasks }, capabilityProfiles: profiles });
const allow = async () => ({ allowed: true, approved: true });

test('scheduler executes independent tasks concurrently and releases dependents only after verification', async () => {
  const compiled = plan([task('publish', ['build']), task('build', ['inspect']), task('inspect'), task('audit')]);
  const store = createMemoryMissionTaskStore();
  const started = [];
  const events = [];
  let active = 0;
  let maxActive = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, onEvent: event => events.push(event), authorizeTask: allow,
    executeTask: async ({ task }) => { active++; maxActive = Math.max(maxActive, active); started.push(task.id); await new Promise(resolve => setTimeout(resolve, 5)); active--; return { taskId: task.id, output: `ok:${task.id}` }; },
    verifyTask: async ({ task, result, resultDigest }) => ({ status: 'passed', resultDigest, verifier: 'independent-fixture', taskId: task.id, digestBound: Boolean(result.output) })
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(new Set(started), new Set(['inspect', 'audit', 'build', 'publish']));
  assert.ok(maxActive <= 2);
  assert.ok(events.some(event => event.type === 'mission.task_completed' && event.verification === 'passed' && typeof event.claimId === 'string'));
  assert.equal(Object.values(result.taskStates).filter(state => state.verification?.status === 'passed').length, 4);
});

test('scheduler releases a verified dependent without waiting for an unrelated slow task', async () => {
  const compiled = plan([task('inspect'), task('unrelated'), task('repair', ['inspect'])]);
  const store = createMemoryMissionTaskStore();
  const started = [];
  let releaseUnrelated;
  const unrelatedGate = new Promise(resolve => { releaseUnrelated = resolve; });
  let signalRepair;
  const repairStarted = new Promise(resolve => { signalRepair = resolve; });
  let active = 0, peak = 0;
  const run = runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async ({ task }) => {
      active++;
      peak = Math.max(peak, active);
      started.push(task.id);
      try {
        if (task.id === 'unrelated') await unrelatedGate;
        if (task.id === 'repair') signalRepair();
        return { taskId: task.id, ok: true };
      } finally { active--; }
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  let reachedRepair = false;
  try {
    reachedRepair = await Promise.race([
      repairStarted.then(() => true),
      new Promise(resolve => setTimeout(() => resolve(false), 2000))
    ]);
  } finally { releaseUnrelated(); }
  const outcome = await run;
  assert.equal(reachedRepair, true, 'verified inspect must release repair while unrelated task is still blocked');
  assert.equal(outcome.status, 'completed');
  assert.deepEqual(started.sort(), ['inspect', 'repair', 'unrelated']);
  assert.ok(peak <= 2, 'respect immutable plan parallelism ceiling');
  assert.equal(Object.values(outcome.taskStates).filter(s => s.verification?.status === 'passed').length, 3);
});

test('scheduler dispatches only the remaining parallelism slots when durable task leases are already active', async () => {
  const compiled = plan([task('active'), task('one'), task('two')]);
  const events = [];
  const store = {
    async getTaskStates() {
      return { active: { status: 'running', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() } };
    },
    async claimTask() { return { claimed: false, reason: 'PARALLELISM_LIMIT' }; },
    async settleTask() { throw new Error('must-not-settle'); }
  };
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    onEvent: event => events.push(event),
    executeTask: async () => { throw new Error('must-not-execute'); },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'in_progress');
  const readyEvent = events.find(event => event.type === 'mission.tasks_ready');
  assert.deepEqual(readyEvent.taskIds, ['one']);
});

test('executor receives the exact Mission task claim identity for downstream Runner binding', async () => {
  const compiled = plan([task('inspect'), task('repair', ['inspect'])]);
  const seen = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async ({ task, missionId, projectId, planDigest, taskId, claimId }) => {
      seen.push({ taskId, claimId, missionId, projectId, planDigest });
      return { taskId, ok: true };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(seen.length, 2);
  assert.deepEqual(seen.map(item => item.taskId).sort(), ['inspect', 'repair']);
  assert.ok(seen.every(item => item.missionId === 'm1' && item.projectId === 'p1' && item.planDigest === compiled.planDigest));
  assert.ok(seen.every(item => /^[0-9a-f-]{36}$/.test(item.claimId)));
  assert.equal(new Set(seen.map(item => item.claimId)).size, 2);
});

test('dependent tasks receive only digest-verified results from completed direct dependencies', async () => {
  const compiled = plan([
    task('inspect'),
    {
      ...task('build', ['inspect']),
      context: {
        toolArguments: { source: 'placeholder' },
        inputBindings: [{ fromTaskId: 'inspect', fromPath: '/summary', toPath: '/source' }]
      }
    }
  ]);
  const received = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async ({ task, dependencyResults }) => {
      if (task.id === 'inspect') return { summary: 'observed project structure' };
      received.push(dependencyResults);
      return { used: dependencyResults.inspect.result.summary };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(received.length, 1);
  assert.deepEqual(received[0].inspect.result, { summary: 'observed project structure' });
  assert.match(received[0].inspect.resultDigest, /^[a-f0-9]{64}$/);
});

test('scheduler blocks a dependent task when a passed dependency result no longer matches its digest', async () => {
  const compiled = plan([task('inspect'), {
    ...task('build', ['inspect']),
    context: {
      toolArguments: { source: 'placeholder' },
      inputBindings: [{ fromTaskId: 'inspect', fromPath: '/summary', toPath: '/source' }]
    }
  }]);
  const states = {
    inspect: {
      status: 'completed',
      result: { summary: 'tampered result' },
      resultDigest: '0'.repeat(64),
      verification: { status: 'passed' }
    }
  };
  let executions = 0;
  const store = {
    async getTaskStates() { return structuredClone(states); },
    async claimTask() { throw new Error('must-not-claim'); },
    async settleTask() { throw new Error('must-not-settle'); }
  };
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async () => { executions++; return { ok: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'needs_verification');
  assert.equal(result.reason, 'VERIFIED_RESULT_EVIDENCE_UNBOUND');
  assert.equal(executions, 0);
});

test('a verifier failure prevents downstream execution', async () => {
  const compiled = plan([task('repair'), task('release', ['repair'])]);
  const store = createMemoryMissionTaskStore();
  const executed = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async ({ task }) => { executed.push(task.id); return { ok: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'failed', resultDigest, reason: 'REGRESSION' })
  });
  assert.equal(result.status, 'blocked');
  assert.deepEqual(executed, ['repair']);
  assert.equal(result.taskStates.repair.verification.status, 'failed');
  assert.equal(result.readiness.find(item => item.taskId === 'release').status, 'blocked');
});

test('ambiguous execution is persisted as unknown and is never replayed', async () => {
  const compiled = plan([task('mutate')]);
  const store = createMemoryMissionTaskStore();
  let executions = 0;
  const input = {
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async () => { executions++; throw new Error('connection lost after write'); },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  };
  const first = await runMissionTaskGraph(input);
  const second = await runMissionTaskGraph(input);
  assert.equal(first.status, 'unknown');
  assert.equal(second.status, 'unknown');
  assert.equal(executions, 1);
});

test('owner cancellation between task claim and dispatch prevents the executor from starting', async () => {
  const controller = new AbortController();
  const compiled = plan([task('mutate')]);
  const baseStore = createMemoryMissionTaskStore();
  const store = {
    getTaskStates: input => baseStore.getTaskStates(input),
    claimTask: async input => {
      const claim = await baseStore.claimTask(input);
      controller.abort();
      return claim;
    },
    settleTask: input => baseStore.settleTask(input)
  };
  let executions = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow, signal: controller.signal,
    executeTask: async () => { executions++; return { changed: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'cancelled');
  assert.equal(executions, 0);
  assert.equal(result.taskStates.mutate.status, 'cancelled');
  assert.equal(result.taskStates.mutate.reason, 'OWNER_CANCELLED_BEFORE_TASK_DISPATCH');
});
test('owner cancellation promptly fences an in-flight task as unknown without running its verifier', async () => {
  const controller = new AbortController();
  const compiled = plan([task('mutate')]);
  const store = createMemoryMissionTaskStore();
  let announceStarted;
  const started = new Promise(resolve => { announceStarted = resolve; });
  let verifications = 0;
  const running = runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow, signal: controller.signal,
    taskTimeoutMs: 60_000,
    executeTask: async () => {
      announceStarted();
      // Simulate a remote side effect that does not promptly honor AbortSignal.
      return new Promise(() => {});
    },
    verifyTask: async ({ resultDigest }) => { verifications++; return { status: 'passed', resultDigest }; }
  });
  await started;
  controller.abort();
  const result = await running;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.taskStates.mutate.status, 'unknown');
  assert.equal(result.taskStates.mutate.reason, 'TASK_CANCELLED_OUTCOME_UNKNOWN');
  assert.equal(verifications, 0);
});
test('completed output without an independent verifier cannot unlock dependencies', async () => {
  const compiled = plan([task('first'), task('second', ['first'])]);
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async () => ({ ok: true }),
    verifyTask: async ({ resultDigest }) => ({ status: 'not_run', resultDigest, reason: 'VERIFIER_UNAVAILABLE' })
  });
  assert.equal(result.status, 'needs_verification');
  assert.equal(result.taskStates.first.verification.status, 'not_run');
  assert.equal(result.taskStates.second, undefined);
});

test('a verifier cannot mark a different result digest as passed', async () => {
  const compiled = plan([task('first'), task('second', ['first'])]);
  const executed = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async ({ task }) => { executed.push(task.id); return { taskId: task.id }; },
    verifyTask: async () => ({ status: 'passed', resultDigest: '0'.repeat(64) })
  });
  assert.equal(result.status, 'needs_verification');
  assert.deepEqual(executed, ['first']);
  assert.equal(result.taskStates.first.verification.status, 'not_run');
  assert.equal(result.taskStates.first.verification.reason, 'VERIFIER_RESULT_DIGEST_MISMATCH');
  assert.equal(result.taskStates.second, undefined);
});

test('rejects a mutated compiled plan before claiming or executing work', async () => {
  const compiled = plan([task('one')]);
  const tampered = { ...compiled, tasks: compiled.tasks.map(item => ({ ...item, goal: 'tampered' })) };
  let executions = 0;
  await assert.rejects(runMissionTaskGraph({
    compiledPlan: tampered, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async () => { executions++; return {}; }, verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  }), /MISSION_COMPILED_PLAN_INVALID/);
  assert.equal(executions, 0);
});

function fakeStorage() {
  const data = new Map();
  return {
    transactionSync(fn) { return fn(); },
    kv: {
      get(key) { return data.get(key); },
      put(key, value) { data.set(key, structuredClone(value)); },
      delete(key) { return data.delete(key); },
      list({ prefix, startAfter = null, limit = null }) {
        let rows = [...data.entries()].filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter)).sort(([a], [b]) => a.localeCompare(b));
        if (Number.isSafeInteger(limit)) rows = rows.slice(0, limit);
        return rows;
      }
    }
  };
}

test('Durable Object task store enforces claim ownership and refuses expired-lease settlement', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectMissionTaskStore({ storage });
  const base = { projectId: 'p1', missionId: 'm1', planDigest: 'a'.repeat(64), taskId: 'build', ownerId: 'operator', maxParallelism: 2, claimId: 'claim-1', leaseExpiresAt: new Date(5000).toISOString(), now: 1000 };
  assert.deepEqual(await store.claimTask(base), { claimed: true });
  assert.deepEqual(await store.claimTask({ ...base, claimId: 'claim-2' }), { claimed: false, reason: 'RUNNING' });
  await assert.rejects(store.settleTask({ ...base, now: 5000, state: { status: 'completed', verification: { status: 'passed' } } }), /MISSION_TASK_LEASE_EXPIRED/);
  const states = await store.getTaskStates(base);
  assert.equal(states.build.status, 'unknown');
  assert.equal(states.build.reason, 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN');
});


test('memory task store preserves the scheduler claim identity in terminal task states', async () => {
  const store = createMemoryMissionTaskStore();
  const identity = { projectId: 'p1', missionId: 'm1', planDigest: 'a'.repeat(64), taskId: 'build' };
  const now = Date.now();
  await store.claimTask({ ...identity, ownerId: 'operator', maxParallelism: 1,
    claimId: 'claim-memory-terminal', leaseExpiresAt: new Date(now + 60_000).toISOString(), now });
  await store.settleTask({ ...identity, claimId: 'claim-memory-terminal', now: now + 1,
    state: { status: 'completed', resultDigest: 'b'.repeat(64), verification: { status: 'passed' } } });
  const states = await store.getTaskStates(identity);
  assert.equal(states.build.claimId, 'claim-memory-terminal');
});

test('Durable Object task store exposes the exact claim identity after terminal settlement', async () => {
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const identity = { projectId: 'p1', missionId: 'm1', planDigest: 'a'.repeat(64), taskId: 'build' };
  const now = 1000;
  await store.claimTask({ ...identity, ownerId: 'operator', maxParallelism: 1,
    claimId: 'claim-durable-terminal', leaseExpiresAt: new Date(now + 60_000).toISOString(), now });
  await store.settleTask({ ...identity, claimId: 'claim-durable-terminal', now: now + 1,
    state: { status: 'completed', resultDigest: 'b'.repeat(64), verification: { status: 'passed' } } });
  const states = await store.getTaskStates(identity);
  assert.equal(states.build.claimId, 'claim-durable-terminal');
});

test('durable task claims reject expired and unbounded leases before writing state', async () => {
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const base = {
    projectId: 'p1', missionId: 'm1', planDigest: 'c'.repeat(64), taskId: 'bounded',
    ownerId: 'operator', maxParallelism: 1, claimId: 'claim-bounded', now: 1000
  };
  await assert.rejects(store.claimTask({
    ...base, leaseExpiresAt: new Date(1000).toISOString()
  }), /MISSION_TASK_CLAIM_INVALID/);
  await assert.rejects(store.claimTask({
    ...base, leaseExpiresAt: new Date(1000 + 20 * 60_000 + 1).toISOString()
  }), /MISSION_TASK_CLAIM_INVALID/);
  assert.deepEqual(await store.getTaskStates(base), {});
});

test('durable task lease renewal rejects expired and excessive extensions without changing the claim', async () => {
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const base = {
    projectId: 'p1', missionId: 'm1', planDigest: 'd'.repeat(64), taskId: 'renew',
    ownerId: 'operator', maxParallelism: 1, claimId: 'claim-renew',
    leaseExpiresAt: new Date(10_000).toISOString(), now: 1000
  };
  assert.deepEqual(await store.claimTask(base), { claimed: true });
  await assert.rejects(store.renewTaskLease({
    ...base, now: 2000, leaseExpiresAt: new Date(2000).toISOString()
  }), /MISSION_TASK_LEASE_RENEWAL_INVALID/);
  await assert.rejects(store.renewTaskLease({
    ...base, now: 2000, leaseExpiresAt: new Date(2000 + 20 * 60_000 + 1).toISOString()
  }), /MISSION_TASK_LEASE_RENEWAL_INVALID/);
  const states = await store.getTaskStates(base);
  assert.equal(states.renew.status, 'running');
  assert.equal(states.renew.leaseExpiresAt, new Date(10_000).toISOString());
});

test('alarm reconciliation quarantines expired task leases and never replays their work', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectMissionTaskStore({ storage });
  const base = { projectId: 'p1', missionId: 'm1', planDigest: 'a'.repeat(64), ownerId: 'operator', maxParallelism: 2 };
  await store.claimTask({ ...base, taskId: 'expired', claimId: 'claim-expired', leaseExpiresAt: new Date(2000).toISOString(), now: 1000 });
  await store.claimTask({ ...base, taskId: 'active', claimId: 'claim-active', leaseExpiresAt: new Date(9000).toISOString(), now: 1000 });
  const result = await store.reconcileExpiredLeases({ now: 3000, limit: 100 });
  assert.equal(result.expired, 1);
  assert.equal(result.pendingScan, false);
  assert.equal(result.nextLeaseExpiresAt, new Date(9000).toISOString());
  const states = await store.getTaskStates(base);
  assert.equal(states.expired.status, 'unknown');
  assert.equal(states.expired.reason, 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN');
  assert.equal(states.active.status, 'running');
  assert.deepEqual(await store.reconcileExpiredLeases({ now: 10000 }), {
    expired: 1, pendingScan: false, nextLeaseExpiresAt: null
  });
  assert.equal((await store.getTaskStates(base)).active.status, 'unknown');
});

test('alarm reconciliation paginates large task histories with a durable cursor', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectMissionTaskStore({ storage });
  const base = { projectId: 'p1', missionId: 'm1', planDigest: 'b'.repeat(64), ownerId: 'operator', maxParallelism: 4 };
  for (let index = 0; index < 3; index++) {
    await store.claimTask({ ...base, taskId: 'task-' + index, claimId: 'claim-' + index, leaseExpiresAt: new Date(2000).toISOString(), now: 1000 });
  }
  const first = await store.reconcileExpiredLeases({ now: 3000, limit: 2 });
  assert.equal(first.expired, 2);
  assert.equal(first.pendingScan, true);
  const second = await store.reconcileExpiredLeases({ now: 3000, limit: 2 });
  assert.equal(second.expired, 1);
  assert.equal(second.pendingScan, false);
  assert.deepEqual(Object.values(await store.getTaskStates(base)).map(state => state.status), ['unknown', 'unknown', 'unknown']);
});

test('approval-required tasks are held before a lease or execution is created', async () => {
  const approvedProfiles = [{ id: 'code', version: '1', permissions: ['workspace.write'], maxRisk: 'write', approvalRequired: true }];
  const compiled = compileMissionPlan({ plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'm1', projectId: 'p1', maxParallelism: 1, tasks: [task('protected')] }, capabilityProfiles: approvedProfiles });
  let executions = 0;
  const store = createMemoryMissionTaskStore();
  const result = await runMissionTaskGraph({ compiledPlan: compiled, store, authorizeTask: async () => ({ allowed: true, approved: false }), executeTask: async () => { executions++; return {}; }, verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest }) });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(executions, 0);
  assert.deepEqual(result.taskStates, {});
});


test('tool-level owner approval pauses a task even when the compiled profile did not require approval', async () => {
  const compiled = plan([task('protected')]);
  const store = createMemoryMissionTaskStore();
  let executions = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store,
    authorizeTask: async () => ({ allowed: false, approved: false, reason: 'OWNER_APPROVAL_REQUIRED' }),
    executeTask: async () => { executions++; return {}; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(result.reason, 'OWNER_APPROVAL_REQUIRED');
  assert.equal(executions, 0);
  assert.deepEqual(result.taskStates, {});
});

test('a policy denial is not misreported as an approval request for a protected task', async () => {
  const approvedProfiles = [{ id: 'code', version: '1', permissions: ['workspace.write'], maxRisk: 'write', approvalRequired: true }];
  const compiled = compileMissionPlan({ plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'm1', projectId: 'p1', maxParallelism: 1, tasks: [task('protected')] }, capabilityProfiles: approvedProfiles });
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: false, reason: 'CAPABILITY_NOT_GRANTED' }),
    executeTask: async () => ({ ok: true }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'CAPABILITY_NOT_GRANTED');
});

test('project coordinator remote adapter forwards durable task operations without creating another store', async () => {
  const calls = [];
  const coordinator = {
    async getMissionTaskStates(input) { calls.push(['get', input]); return { task: { status: 'running' } }; },
    async claimMissionTask(input) { calls.push(['claim', input]); return { claimed: true }; },
    async settleMissionTask(input) { calls.push(['settle', input]); return { settled: true }; },
    async renewMissionTaskLease(input) { calls.push(['renew', input]); return { renewed: true }; }
  };
  const store = createRemoteDurableObjectMissionTaskStore({ coordinator });
  const identity = { projectId: 'p', missionId: 'm', planDigest: 'a'.repeat(64) };
  assert.deepEqual(await store.getTaskStates(identity), { task: { status: 'running' } });
  assert.deepEqual(await store.claimTask({ ...identity, taskId: 'task', claimId: 'c' }), { claimed: true });
  assert.deepEqual(await store.settleTask({ ...identity, taskId: 'task', claimId: 'c', state: { status: 'completed' } }), { settled: true });
  assert.deepEqual(await store.renewTaskLease({ ...identity, taskId: 'task', claimId: 'c' }), { renewed: true });
  assert.deepEqual(calls.map(call => call[0]), ['get', 'claim', 'settle', 'renew']);
});

test('authorization denial is reported as blocked instead of generic claim contention', async () => {
  const compiled = plan([task('restricted')]);
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: false, reason: 'CAPABILITY_NOT_GRANTED' }),
    executeTask: async () => ({ ok: true }), verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'CAPABILITY_NOT_GRANTED');
  assert.deepEqual(result.taskStates, {});
});


test('deferred Runner work remains running until the exact claim is independently settled', async () => {
  const compiled = plan([task('remote-build'), task('release', ['remote-build'])]);
  const store = createMemoryMissionTaskStore();
  const first = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async () => ({ deferred: true, runnerJobId: 'a'.repeat(32) }),
    verifyTask: async () => { throw new Error('deferred work must not be verified by the request worker'); }
  });
  assert.equal(first.status, 'in_progress');
  assert.equal(first.taskStates['remote-build'].status, 'running');
  assert.ok(Date.parse(first.taskStates['remote-build'].leaseExpiresAt) > Date.now());
  assert.equal(first.taskStates.release, undefined);
  const claimId = first.taskStates['remote-build'].claimId;
  const result = { runnerJobId: 'a'.repeat(32) };
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  await store.settleTask({
    missionId: compiled.missionId, projectId: compiled.projectId, planDigest: compiled.planDigest,
    taskId: 'remote-build', claimId,
    state: { status: 'completed', result, resultDigest, verification: { status: 'passed', resultDigest, verifierId: 'independent' } },
    now: Date.now()
  });
  const resumed = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async ({ task }) => ({ taskId: task.id }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest, verifierId: 'independent' })
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.taskStates['remote-build'].verification.status, 'passed');
});

test('Runner settlement awaiting Mission verification does not unlock dependents until rechecked', async () => {
  const compiled = plan([task('remote-build'), task('release', ['remote-build'])]);
  const store = createMemoryMissionTaskStore();
  const first = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async () => ({ deferred: true, runnerJobId: 'c'.repeat(32) }),
    verifyTask: async () => { throw new Error('deferred work must not be verified by the request worker'); }
  });
  const claimId = first.taskStates['remote-build'].claimId;
  const result = { runnerJobId: 'c'.repeat(32), claimId };
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  await store.settleTask({
    missionId: compiled.missionId, projectId: compiled.projectId, planDigest: compiled.planDigest,
    taskId: 'remote-build', claimId,
    state: {
      status: 'completed', result, resultDigest, completedAt: new Date().toISOString(),
      verification: { status: 'not_run', reason: 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION', resultDigest }
    },
    now: Date.now()
  });
  let released = 0;
  let verified = 0;
  const resumed = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async ({ task }) => { released++; return { taskId: task.id }; },
    verifyTask: async ({ task, resultDigest: digestValue }) => {
      verified++;
      if (task.id === 'remote-build') assert.equal(released, 0);
      return { status: 'passed', resultDigest: digestValue, verifierId: 'mission' };
    }
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(verified >= 1, true);
  assert.equal(released, 1);
  assert.equal(resumed.taskStates['remote-build'].verification.status, 'passed');
});

test('deferred task leases can only be renewed by the exact active claim', async () => {
  const compiled = plan([task('remote')]);
  const store = createMemoryMissionTaskStore();
  const first = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    executeTask: async () => ({ deferred: true, runnerJobId: 'b'.repeat(32) }),
    verifyTask: async () => ({ status: 'passed' })
  });
  await assert.rejects(store.renewTaskLease({
    missionId: compiled.missionId, projectId: compiled.projectId, planDigest: compiled.planDigest,
    taskId: 'remote', claimId: 'wrong-claim',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), now: Date.now()
  }), /MISSION_TASK_CLAIM_MISMATCH/);
  assert.equal(first.taskStates.remote.status, 'running');
});


test('scheduler awaits Mission activity persistence before execution and return', async () => {
  const compiled = plan([task('inspect')]);
  const persisted = [];
  let startedPersisted = false;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled,
    store: createMemoryMissionTaskStore(),
    authorizeTask: allow,
    onEvent: async event => {
      await Promise.resolve();
      persisted.push(event.type);
      if (event.type === 'mission.task_started') startedPersisted = true;
    },
    executeTask: async () => {
      assert.equal(startedPersisted, true);
      return { ok: true };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.ok(persisted.includes('mission.task_started'));
  assert.ok(persisted.includes('mission.task_completed'));
});

test('scheduler adapts concurrency to trusted live capacity and respects the plan ceiling', async () => {
  const compiled = plan([task('a'), task('b'), task('c'), task('d')]);
  const active = new Set();
  let peak = 0;
  let budgetCalls = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    getConcurrencyBudget: async input => {
      budgetCalls++;
      assert.equal(input.planMaxParallelism, 2);
      return { maxParallelism: budgetCalls === 1 ? 1 : 2, source: 'test-capacity' };
    },
    executeTask: async ({ task }) => {
      active.add(task.id);
      peak = Math.max(peak, active.size);
      await new Promise(resolve => setTimeout(resolve, 3));
      active.delete(task.id);
      return { taskId: task.id };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(peak, 2);
  assert.ok(budgetCalls >= 2);
});

test('scheduler clamps live concurrency to the immutable plan ceiling', async () => {
  const compiled = plan([task('a'), task('b'), task('c')]);
  const active = new Set();
  let peak = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    getConcurrencyBudget: async () => 4,
    executeTask: async ({ task }) => {
      active.add(task.id);
      peak = Math.max(peak, active.size);
      await new Promise(resolve => setTimeout(resolve, 4));
      active.delete(task.id);
      return { taskId: task.id };
    },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(peak, 2);
});

test('scheduler does not dispatch when live capacity telemetry is unavailable', async () => {
  const compiled = plan([task('a'), task('b'), task('c')]);
  let executions = 0;
  const events = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    onEvent: event => events.push(event),
    getConcurrencyBudget: async () => { throw new Error('capacity service offline'); },
    executeTask: async () => { executions++; return {}; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'in_progress');
  assert.equal(result.reason, 'NO_EXECUTION_CAPACITY');
  assert.equal(executions, 0);
  const unavailable = events.find(event => event.type === 'mission.concurrency_budget_unavailable');
  assert.ok(unavailable);
  assert.equal(unavailable.effectiveParallelism, 0);
  assert.equal(unavailable.error, 'capacity service offline');
});

test('scheduler pauses dispatch when trusted telemetry reports zero execution slots', async () => {
  const compiled = plan([task('a'), task('b')]);
  const events = [];
  let executions = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    onEvent: event => events.push(event),
    getConcurrencyBudget: async () => ({ maxParallelism: 0, source: 'no-runner-capacity' }),
    executeTask: async () => { executions++; return {}; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'in_progress');
  assert.equal(result.reason, 'NO_EXECUTION_CAPACITY');
  assert.equal(executions, 0);
  assert.ok(events.some(event => event.type === 'mission.concurrency_budget' && event.effectiveParallelism === 0));
});


test('Mission generation is carried through durable task claim, executor and settlement', async () => {
  const compiled = plan([task('fenced-task')]);
  const missionFence = {
    missionId: 'm1', runId: 'run-current', attemptId: 'attempt-current', generation: 7
  };
  const base = createMemoryMissionTaskStore();
  const seen = { claim: null, settle: null, executor: null };
  const store = {
    getTaskStates: input => base.getTaskStates(input),
    claimTask: async input => { seen.claim = input.missionFence; return base.claimTask(input); },
    settleTask: async input => { seen.settle = input.missionFence; return base.settleTask(input); }
  };
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, missionFence, authorizeTask: allow,
    executeTask: async input => { seen.executor = input.missionFence; return { ok: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(seen.claim, missionFence);
  assert.deepEqual(seen.executor, missionFence);
  assert.deepEqual(seen.settle, missionFence);
});


test('scheduler checks Mission generation after claim and before executing a task', async () => {
  const compiled = plan([task('fenced-mutation')]);
  const missionFence = {
    missionId: 'm1', runId: 'run-old', attemptId: 'attempt-old', generation: 1
  };
  let executions = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(),
    missionFence,
    assertMissionRunFence: async () => { throw new Error('MISSION_RUN_FENCE_REJECTED'); },
    authorizeTask: allow,
    executeTask: async () => { executions++; return { changed: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(executions, 0);
  assert.equal(result.status, 'unknown');
  assert.equal(result.taskStates['fenced-mutation'].status, 'unknown');
  assert.equal(result.taskStates['fenced-mutation'].reason, 'MISSION_RUN_FENCE_REJECTED');
});


test('durable Runner task claim can renew and settle after its chat Mission is completed', async () => {
  const storage = fakeStorage();
  const missionId = 'm-runner-deferred';
  const fence = { missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 4 };
  const leaseKey = 'nyaninja:mission-run-lease:' +
    createHash('sha256').update(missionId).digest('hex');
  const now = Date.now();
  storage.kv.put(leaseKey, {
    missionId, runId: fence.runId, attemptId: fence.attemptId, generation: fence.generation,
    status: 'running', leaseExpiresAt: new Date(now + 120_000).toISOString()
  });
  const store = createDurableObjectMissionTaskStore({ storage, requireMissionFence: true });
  const base = {
    projectId: 'p-runner', missionId, planDigest: 'a'.repeat(64), taskId: 'repair',
    ownerId: 'commander', maxParallelism: 1, claimId: 'claim-runner-1',
    leaseExpiresAt: new Date(now + 60_000).toISOString(), now, missionFence: fence
  };
  assert.deepEqual(await store.claimTask(base), { claimed: true });
  storage.kv.put(leaseKey, {
    ...storage.kv.get(leaseKey), status: 'completed', settledAt: new Date(now + 1_000).toISOString()
  });
  assert.deepEqual(await store.renewTaskLease({
    ...base, now: now + 2_000, leaseExpiresAt: new Date(now + 120_000).toISOString()
  }), { renewed: true });
  assert.deepEqual(await store.settleTask({
    ...base, now: now + 3_000,
    state: { status: 'completed', result: { runnerJobId: 'e'.repeat(32) } }
  }), { settled: true });
  assert.equal((await store.getTaskStates(base)).repair.status, 'completed');
  await assert.rejects(() => store.claimTask({
    ...base, taskId: 'another-task', claimId: 'claim-runner-2',
    leaseExpiresAt: new Date(now + 60_000).toISOString(), now: now + 4_000
  }), /MISSION_RUN_FENCE_REJECTED/);
});

test('completed-generation Runner task writes are rejected after a new Mission generation takes over', async () => {
  const storage = fakeStorage();
  const missionId = 'm-runner-takeover';
  const oldFence = { missionId, runId: 'run-old', attemptId: 'attempt-old', generation: 2 };
  const leaseKey = 'nyaninja:mission-run-lease:' +
    createHash('sha256').update(missionId).digest('hex');
  const now = Date.now();
  storage.kv.put(leaseKey, {
    missionId, runId: 'run-new', attemptId: 'attempt-new', generation: 3,
    status: 'running', leaseExpiresAt: new Date(now + 120_000).toISOString()
  });
  const store = createDurableObjectMissionTaskStore({ storage, requireMissionFence: true });
  await assert.rejects(() => store.renewTaskLease({
    projectId: 'p-runner', missionId, planDigest: 'b'.repeat(64), taskId: 'repair',
    claimId: 'claim-old', now, leaseExpiresAt: new Date(now + 60_000).toISOString(),
    missionFence: oldFence
  }), /MISSION_RUN_FENCE_REJECTED/);
});

test('transient verifier outage retries the same digest without replaying the tool or releasing dependencies early', async () => {
  const compiled = plan([task('build'), task('release', ['build'])]);
  const events = [];
  const executions = [];
  const digests = [];
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    onEvent: event => events.push(event),
    executeTask: async ({ task }) => { executions.push(task.id); return { output: task.id }; },
    verifyTask: async ({ task, resultDigest, result }) => {
      if (task.id === 'build') {
        digests.push(resultDigest);
        assert.deepEqual(executions, ['build']);
        assert.deepEqual(result, { output: 'build' });
        if (digests.length === 1) throw new Error('connection lost');
      }
      return { status: 'passed', resultDigest };
    }
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(executions, ['build', 'release']);
  assert.equal(digests.length, 2);
  assert.equal(digests[0], digests[1]);
  assert.equal(events.filter(event => event.type === 'mission.task_verification_retry').length, 1);
});

test('persistent verifier outage is bounded and keeps dependent work blocked', async () => {
  const compiled = plan([task('build'), task('release', ['build'])]);
  let executions = 0, verifications = 0;
  const input = {
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async () => { executions++; return { ok: true }; },
    verifyTask: async ({ resultDigest }) => { verifications++; return { status: 'not_run', reason: 'VERIFIER_UNAVAILABLE', resultDigest }; }
  };
  assert.equal((await runMissionTaskGraph(input)).status, 'needs_verification');
  assert.equal((await runMissionTaskGraph(input)).status, 'needs_verification');
  assert.equal(executions, 1);
  assert.equal(verifications, 2);
});

test('cancellation while waiting for the run fence cannot dispatch a late mutation', async () => {
  const controller = new AbortController();
  let releaseFence, announceFence;
  const fenceEntered = new Promise(resolve => { announceFence = resolve; });
  const fenceWait = new Promise(resolve => { releaseFence = resolve; });
  let executions = 0;
  const pending = runMissionTaskGraph({
    compiledPlan: plan([task('mutate')]), store: createMemoryMissionTaskStore(), authorizeTask: allow,
    signal: controller.signal,
    assertMissionRunFence: async () => { announceFence(); await fenceWait; },
    executeTask: async () => { executions++; return { changed: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  await fenceEntered;
  controller.abort();
  const result = await pending;
  releaseFence();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.status, 'cancelled');
  assert.equal(result.taskStates.mutate.status, 'cancelled');
  assert.equal(executions, 0);
});

test('cancellation during verifier retry telemetry prevents a new verification or downstream dispatch', async () => {
  const controller = new AbortController();
  let verifications = 0, executions = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: plan([task('build'), task('release', ['build'])]), store: createMemoryMissionTaskStore(),
    authorizeTask: allow, signal: controller.signal,
    onEvent: event => { if (event.type === 'mission.task_verification_retry') controller.abort(); },
    executeTask: async () => { executions++; return { ok: true }; },
    verifyTask: async () => { verifications++; throw new Error('connection lost'); }
  });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.taskStates.build.status, 'completed');
  assert.equal(result.taskStates.build.verification.status, 'not_run');
  assert.equal(verifications, 1);
  assert.equal(executions, 1);
});

test('restart verifies persisted output through the coordinator without re-executing the write', async () => {
  const storage = fakeStorage();
  const compiledPlan = plan([task('build'), task('review', ['build'])]);
  const actions = [];
  let online = false;
  const start = Date.now();
  const run = () => {
    const durable = createDurableObjectMissionTaskStore({ storage });
    const store = createRemoteDurableObjectMissionTaskStore({ coordinator: {
      getMissionTaskStates: durable.getTaskStates, claimMissionTask: durable.claimTask,
      settleMissionTask: durable.settleTask, renewMissionTaskLease: durable.renewTaskLease,
      recheckMissionTask: durable.recheckTask
    } });
    return runMissionTaskGraph({ compiledPlan, store, authorizeTask: allow, now: () => start + (online ? 60000 : 0),
      executeTask: async ({ task }) => { actions.push(task.id); return { id: task.id }; },
      verifyTask: async ({ task, result, resultDigest }) => {
        assert.equal(result.id, task.id);
        if (!online) throw Error('offline');
        return { status: 'passed', resultDigest };
      } });
  };
  const initial = await run();
  assert.equal(initial.status, 'needs_verification');
  assert.equal(initial.recheckEligibleAt, start + 30000);
  online = true;
  const resumed = await run();
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.taskStates.build.claimId, initial.taskStates.build.claimId);
  assert.deepEqual(actions, ['build', 'review']);
});

test('retry budget persists across runs, wrong digests never unlock dependencies', async () => {
  for (const mismatch of [true, false]) {
    const store = createMemoryMissionTaskStore();
    const compiledPlan = plan([task('write'), task('next', ['write'])]);
    let checks = 0, writes = 0;
    for (let i = 0; i < 6; i++) {
      const result = await runMissionTaskGraph({ compiledPlan, store, authorizeTask: allow,
        now: () => i * 150000, executeTask: async () => ({ n: ++writes }),
        verifyTask: async () => {
          if (++checks > 2 && mismatch) return { status: 'passed', resultDigest: 'a'.repeat(64) };
          throw Error('offline');
        } });
      assert.equal(result.status, 'needs_verification');
    }
    assert.equal(writes, 1);
    assert.equal(checks, mismatch ? 3 : 5);
  }
});

test('production durable task store records confirmed pre-dispatch cancellation instead of leaving a running lease', async () => {
  const controller = new AbortController();
  const compiled = plan([task('mutate')]);
  const durable = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const store = {
    getTaskStates: input => durable.getTaskStates(input),
    claimTask: async input => {
      const claim = await durable.claimTask(input);
      controller.abort();
      return claim;
    },
    settleTask: input => durable.settleTask(input)
  };
  let executions = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, signal: controller.signal, authorizeTask: allow,
    executeTask: async () => { executions++; return { changed: true }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.taskStates.mutate.status, 'cancelled');
  assert.equal(result.taskStates.mutate.reason, 'OWNER_CANCELLED_BEFORE_TASK_DISPATCH');
  assert.equal(executions, 0);
});

test('cancelled resumed verification preserves persisted output and permits later recovery without replay', async () => {
  const compiledPlan = plan([task('build'), task('review', ['build'])]);
  const store = createMemoryMissionTaskStore();
  const controller = new AbortController();
  let clock = Date.now();
  const executions = [];
  const base = { compiledPlan, store, authorizeTask: allow, now: () => clock,
    executeTask: async ({task}) => { executions.push(task.id); return {id:task.id}; } };
  const initial = await runMissionTaskGraph({...base, verifyTask: async () => { throw Error('offline'); }});
  assert.equal(initial.status, 'needs_verification');
  clock += 60000;
  let checks = 0;
  const cancelled = await runMissionTaskGraph({...base, signal:controller.signal,
    assertMissionRunFence: async () => controller.abort(),
    verifyTask: async ({resultDigest}) => { checks++; return {status:'passed',resultDigest}; }});
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(checks, 0);
  assert.deepEqual(executions, ['build']);
  const resumed = await runMissionTaskGraph({...base,
    verifyTask: async ({resultDigest}) => ({status:'passed',resultDigest})});
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.taskStates.build.resultDigest, initial.taskStates.build.resultDigest);
  assert.equal(resumed.taskStates.build.claimId, initial.taskStates.build.claimId);
  assert.deepEqual(executions, ['build','review']);
});

test('dependents cannot consume stale, foreign, tampered or expired verification results', async () => {
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'm-iso', projectId: 'p1', maxParallelism: 1,
      tasks: [
        { id: 'write', goal: 'Write', capability: { id: 'code', version: '1' }, risk: 'write', permissions: ['workspace.write'], dependsOn: [], context: {}, resultSchema: 'nyaninja/task-result/v1' },
        { id: 'next', goal: 'Consume', capability: { id: 'code', version: '1' }, risk: 'write', permissions: ['workspace.write'], dependsOn: ['write'],
          context: { toolArguments: { from: 'placeholder' }, inputBindings: [{ fromTaskId: 'write', fromPath: '/value', toPath: '/from' }] },
          resultSchema: 'nyaninja/task-result/v1' }
      ]
    },
    capabilityProfiles: profiles
  });
  const store = createMemoryMissionTaskStore();
  const first = await runMissionTaskGraph({
    compiledPlan, store, authorizeTask: allow,
    executeTask: async () => ({ value: 'ok' }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(first.status, 'completed');

  const tampered = createMemoryMissionTaskStore();
  const tamperNow = Date.now();
  await tampered.claimTask({
    missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest, taskId: 'write',
    claimId: 'claim-tampered-0001', ownerId: 'operator', maxParallelism: 1,
    leaseExpiresAt: new Date(tamperNow + 60_000).toISOString(), now: tamperNow
  });
  await tampered.settleTask({
    missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest, taskId: 'write',
    claimId: 'claim-tampered-0001', now: tamperNow + 1,
    state: { status: 'completed', result: { value: 'ok' }, resultDigest: 'a'.repeat(64), verification: { status: 'passed', resultDigest: 'a'.repeat(64) } }
  });
  let consumed = 0;
  const blocked = await runMissionTaskGraph({
    compiledPlan, store: tampered, authorizeTask: allow,
    executeTask: async () => { consumed++; return { value: 'nope' }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.notEqual(blocked.status, 'completed');
  assert.equal(consumed, 0);

  const foreign = createMemoryMissionTaskStore();
  const otherPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'm-other', projectId: 'p1', maxParallelism: 1,
      tasks: [{ id: 'write', goal: 'Write', capability: { id: 'code', version: '1' }, risk: 'write', permissions: ['workspace.write'], dependsOn: [], context: {}, resultSchema: 'nyaninja/task-result/v1' }]
    },
    capabilityProfiles: profiles
  });
  await runMissionTaskGraph({
    compiledPlan: otherPlan, store: foreign, authorizeTask: allow,
    executeTask: async () => ({ value: 'foreign' }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  const isolated = await foreign.getTaskStates({ missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest });
  assert.equal(isolated.write, undefined);

  const expired = createMemoryMissionTaskStore();
  const expiredNow = Date.now() - 120_000;
  await expired.claimTask({
    missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest, taskId: 'write',
    claimId: 'claim-expired-0001', ownerId: 'operator', maxParallelism: 1,
    leaseExpiresAt: new Date(expiredNow + 1_000).toISOString(), now: expiredNow
  });
  let expiredConsumed = 0;
  const expiredRun = await runMissionTaskGraph({
    compiledPlan, store: expired, authorizeTask: allow, now: () => Date.now(),
    executeTask: async () => { expiredConsumed++; return { value: 'replay' }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.notEqual(expiredRun.status, 'completed');
  assert.equal(expiredConsumed, 0);
  assert.notEqual(expiredRun.taskStates.next?.status, 'completed');
  const expiredClaim = await expired.claimTask({
    missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest, taskId: 'write',
    claimId: 'claim-expired-0002', ownerId: 'operator', maxParallelism: 1,
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), now: Date.now()
  });
  assert.equal(expiredClaim.claimed, false);
  assert.equal((await expired.getTaskStates({ missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest })).write.status, 'unknown');

  const failedDep = createMemoryMissionTaskStore();
  const failedNow = Date.now();
  await failedDep.claimTask({
    missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest, taskId: 'write',
    claimId: 'claim-failed-0001', ownerId: 'operator', maxParallelism: 1,
    leaseExpiresAt: new Date(failedNow + 60_000).toISOString(), now: failedNow
  });
  await failedDep.settleTask({
    missionId: 'm-iso', projectId: 'p1', planDigest: compiledPlan.planDigest, taskId: 'write',
    claimId: 'claim-failed-0001', now: failedNow + 1,
    state: { status: 'failed', reason: 'VERIFICATION_FAILED' }
  });
  let failedConsumed = 0;
  const failedRun = await runMissionTaskGraph({
    compiledPlan, store: failedDep, authorizeTask: allow,
    executeTask: async () => { failedConsumed++; return { value: 'nope' }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.notEqual(failedRun.status, 'completed');
  assert.equal(failedConsumed, 0);
});

test('resume reconciles an unknown read and never reopens an unknown write', async () => {
  const readProfiles = [{ id: 'observe', version: '1', permissions: ['workspace.read'], maxRisk: 'read' }];
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'm-resume', projectId: 'p1', maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Read the current file', capability: { id: 'observe', version: '1' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: [], context: {},
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: readProfiles
  });
  const store = createMemoryMissionTaskStore();
  const now = Date.now();
  await store.claimTask({
    missionId: 'm-resume', projectId: 'p1', planDigest: compiled.planDigest, taskId: 'inspect',
    claimId: 'claim-read-unknown', ownerId: 'operator', maxParallelism: 1,
    leaseExpiresAt: new Date(now + 60_000).toISOString(), now
  });
  await store.settleTask({
    missionId: 'm-resume', projectId: 'p1', planDigest: compiled.planDigest, taskId: 'inspect',
    claimId: 'claim-read-unknown', now: now + 1,
    state: { status: 'unknown', reason: 'TASK_CANCELLED_OUTCOME_UNKNOWN' }
  });
  let reads = 0;
  const resumed = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow, isReobservableTask: () => true,
    executeTask: async () => { reads += 1; return { value: 'observed' }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(reads, 1);
  assert.equal(resumed.taskStates.inspect.verification.status, 'passed');

  const writePlan = plan([task('mutate')]);
  const writeStore = createMemoryMissionTaskStore();
  await writeStore.claimTask({
    missionId: 'm1', projectId: 'p1', planDigest: writePlan.planDigest, taskId: 'mutate',
    claimId: 'claim-write-unknown', ownerId: 'operator', maxParallelism: 1,
    leaseExpiresAt: new Date(now + 60_000).toISOString(), now
  });
  await writeStore.settleTask({
    missionId: 'm1', projectId: 'p1', planDigest: writePlan.planDigest, taskId: 'mutate',
    claimId: 'claim-write-unknown', now: now + 1,
    state: { status: 'unknown', reason: 'TASK_CANCELLED_OUTCOME_UNKNOWN' }
  });
  let writes = 0;
  const blocked = await runMissionTaskGraph({
    compiledPlan: writePlan, store: writeStore, authorizeTask: allow, isReobservableTask: () => true,
    executeTask: async () => { writes += 1; return { value: 'mutated' }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(blocked.status, 'unknown');
  assert.equal(writes, 0);
  assert.equal(blocked.taskStates.mutate.status, 'unknown');
});
