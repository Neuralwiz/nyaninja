import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore, createDurableObjectMissionTaskStore, createRemoteDurableObjectMissionTaskStore, runMissionTaskGraph, createMissionRecoveryEnvelope, verifyMissionRecoveryEnvelope } from '../src/core/mission-task-scheduler.mjs';

const profiles = [{ id: 'code', version: '1', permissions: ['workspace.write', 'tests.run'], maxRisk: 'write' }];
const task = (id, dependsOn = []) => ({ id, goal: `Complete ${id}`, capability: { id: 'code', version: '1' }, risk: 'write', permissions: ['workspace.write'], dependsOn, context: {}, resultSchema: 'nyaninja/task-result/v1' });
const plan = tasks => compileMissionPlan({ plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'm1', projectId: 'p1', maxParallelism: 2, tasks }, capabilityProfiles: profiles });
const allow = async () => ({ allowed: true, approved: true });

test('recovery envelope is stable for the same immutable execution identity and changes with executor version', () => {
  const compiled = plan([task('build')]);
  const buildTask = compiled.tasks.find(item => item.id === 'build');
  const bindingV1 = {
    schema: 'nyaninja/executor-binding/v1', kind: 'tool-registry-binding',
    id: 'workspace.build', version: '2.1.0',
    capability: { id: 'code', version: '1' }, worker: null,
    toolContractDigest: 'a'.repeat(64)
  };
  const first = createMissionRecoveryEnvelope({ compiledPlan: compiled, task: buildTask, executionBinding: bindingV1 });
  const resumed = createMissionRecoveryEnvelope({ compiledPlan: compiled, task: buildTask, executionBinding: bindingV1 });
  const upgraded = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: buildTask, executionBinding: { ...bindingV1, version: '2.2.0' }
  });
  assert.equal(verifyMissionRecoveryEnvelope(first), true);
  assert.equal(first.digest, resumed.digest);
  assert.equal(first.idempotencyKey, resumed.idempotencyKey);
  assert.notEqual(first.digest, upgraded.digest);
  assert.notEqual(first.idempotencyKey, upgraded.idempotencyKey);
  const verifierV1 = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: buildTask,
    executionBinding: { ...bindingV1, verifierBinding: { id: 'verify_probe', version: '1.0.0', evaluatorDigest: 'b'.repeat(64) } }
  });
  const verifierV2 = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: buildTask,
    executionBinding: { ...bindingV1, verifierBinding: { id: 'verify_probe', version: '2.0.0', evaluatorDigest: 'c'.repeat(64) } }
  });
  assert.equal(verifierV1.idempotencyKey, verifierV2.idempotencyKey);
  assert.notEqual(verifierV1.digest, verifierV2.digest);
  assert.equal(verifyMissionRecoveryEnvelope(verifierV1), true);
  assert.equal(verifyMissionRecoveryEnvelope(verifierV2), true);
  assert.equal(verifyMissionRecoveryEnvelope({ ...first, taskId: 'other' }), false);
});

test('scheduler passes one recovery identity to executor and independent verifier', async () => {
  const compiled = plan([task('inspect')]);
  const store = createMemoryMissionTaskStore();
  let execution = null;
  let verification = null;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store, authorizeTask: allow,
    resolveExecutionBinding: ({ task: current }) => ({
      schema: 'nyaninja/executor-binding/v1', kind: 'fixture',
      id: 'inspect-tool', version: '4.0.0',
      capability: current.capability, worker: current.worker ?? null
    }),
    executeTask: async input => {
      execution = input;
      return { ok: true };
    },
    verifyTask: async input => {
      verification = input;
      return { status: 'passed', resultDigest: input.resultDigest }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(execution.recoveryEnvelope.digest, verification.recoveryEnvelope.digest);
  assert.equal(execution.idempotencyKey, execution.recoveryEnvelope.idempotencyKey);
  assert.equal(result.taskStates.inspect.recoveryEnvelope.digest, execution.recoveryEnvelope.digest);
});

test('expired lease quarantine preserves the exact recovery envelope for later reconciliation', async () => {
  const compiled = plan([task('mutate')]);
  const mutate = compiled.tasks.find(item => item.id === 'mutate');
  const recoveryEnvelope = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: mutate,
    executionBinding: {
      schema: 'nyaninja/executor-binding/v1', kind: 'fixture',
      id: 'external-write', version: '3'
    }
  });
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const base = {
    projectId: compiled.projectId, missionId: compiled.missionId, planDigest: compiled.planDigest,
    taskId: 'mutate', ownerId: 'operator', maxParallelism: 1, claimId: 'claim-recovery',
    leaseExpiresAt: new Date(2000).toISOString(), recoveryEnvelope, now: 1000
  };
  assert.deepEqual(await store.claimTask(base), { claimed: true });
  await assert.rejects(store.settleTask({
    ...base, now: 2000, state: { status: 'completed', verification: { status: 'passed' } }
  }), /MISSION_TASK_LEASE_EXPIRED/);
  const state = (await store.getTaskStates(base)).mutate;
  assert.equal(state.status, 'unknown');
  assert.equal(state.recoveryEnvelope.digest, recoveryEnvelope.digest);
  assert.equal(verifyMissionRecoveryEnvelope(state.recoveryEnvelope, {
    missionId: compiled.missionId, projectId: compiled.projectId,
    planDigest: compiled.planDigest, taskId: 'mutate'
  }), true);
});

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
  assert.ok(events.some(event => event.type === 'mission.task_completed' && event.verification === 'passed'));
  assert.equal(Object.values(result.taskStates).filter(state => state.verification?.status === 'passed').length, 4);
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
  assert.equal(received[0].inspect.provenance.schema, 'nyaninja/knowledge-handoff/v1');
  assert.equal(received[0].inspect.provenance.taskId, 'inspect');
  assert.equal(received[0].inspect.provenance.verificationStatus, 'passed');
  assert.match(received[0].inspect.provenance.verificationDigest, /^[a-f0-9]{64}$/);
  assert.match(received[0].inspect.provenance.sourceEvidenceDigest, /^[a-f0-9]{64}$/);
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
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'DEPENDENCY_RESULT_NOT_VERIFIED_OR_INTEGRITY_INVALID');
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
    async reconcileMissionTask(input) { calls.push(['reconcile', input]); return { reconciled: true, status: 'completed' }; },
    async renewMissionTaskLease(input) { calls.push(['renew', input]); return { renewed: true }; }
  };
  const store = createRemoteDurableObjectMissionTaskStore({ coordinator });
  const identity = { projectId: 'p', missionId: 'm', planDigest: 'a'.repeat(64) };
  assert.deepEqual(await store.getTaskStates(identity), { task: { status: 'running' } });
  assert.deepEqual(await store.claimTask({ ...identity, taskId: 'task', claimId: 'c' }), { claimed: true });
  assert.deepEqual(await store.settleTask({ ...identity, taskId: 'task', claimId: 'c', state: { status: 'completed' } }), { settled: true });
  assert.deepEqual(await store.reconcileTask({ ...identity, taskId: 'task', recoveryEnvelopeDigest: 'a'.repeat(64) }), { reconciled: true, status: 'completed' });
  assert.deepEqual(await store.renewTaskLease({ ...identity, taskId: 'task', claimId: 'c' }), { renewed: true });
  assert.deepEqual(calls.map(call => call[0]), ['get', 'claim', 'settle', 'reconcile', 'renew']);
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
  await store.settleTask({
    missionId: compiled.missionId, projectId: compiled.projectId, planDigest: compiled.planDigest,
    taskId: 'remote-build', claimId,
    state: { status: 'completed', verification: { status: 'passed', verifierId: 'independent' } },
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


test('bot-specific parallelism is enforced when the Mission allows more concurrency', async () => {
  const botProfiles = [{
    id: 'builder', version: '1.0.0', role: 'Builder', description: 'Builds in isolated snapshots.',
    mode: 'mission_worker', maxRisk: 'write', capabilities: [{ id: 'code', version: '1' }],
    permissions: ['workspace.write'], workspaceScope: 'task_snapshot',
    limits: { maxParallelTasks: 1, maxModelCostMicroUsd: 300_000, maxExecutionMs: 120_000, maxSteps: 12, maxOutputBytes: 64 * 1024 }
  }];
  const compiled = compileMissionPlan({
    plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'm-bots', projectId: 'p1', maxParallelism: 2, tasks: [task('a'), task('b')] },
    capabilityProfiles: profiles, botProfiles
  });
  let active = 0, maxActive = 0;
  const result = await runMissionTaskGraph({
    compiledPlan: compiled, store: createMemoryMissionTaskStore(), authorizeTask: allow,
    executeTask: async ({ task }) => { active++; maxActive = Math.max(maxActive, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; return { taskId: task.id }; },
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  assert.equal(result.status, 'completed');
  assert.equal(maxActive, 1);
});

test('durable task claims atomically enforce the assigned bot concurrency ceiling', async () => {
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const base = { projectId: 'p1', missionId: 'm-bot-limit', planDigest: 'c'.repeat(64), ownerId: 'operator',
    maxParallelism: 2, workerId: 'builder', workerVersion: '1.0.0', maxWorkerParallelism: 1 };
  const first = { ...base, taskId: 'first', claimId: 'claim-first', leaseExpiresAt: new Date(5000).toISOString(), now: 1000 };
  const second = { ...base, taskId: 'second', claimId: 'claim-second', leaseExpiresAt: new Date(5000).toISOString(), now: 1000 };
  assert.deepEqual(await store.claimTask(first), { claimed: true });
  assert.deepEqual(await store.claimTask(second), { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' });
  await store.settleTask({ ...first, now: 2000, state: { status: 'completed', result: { ok: true }, resultDigest: 'd'.repeat(64), verification: { status: 'passed' } } });
  assert.deepEqual(await store.claimTask({ ...second, now: 2001 }), { claimed: true });
});


test('durable bot concurrency is project-wide across Missions and releases on settlement', async () => {
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const first = {
    projectId: 'p-global', missionId: 'mission-one', planDigest: 'a'.repeat(64), taskId: 'task-one',
    claimId: 'claim-one', ownerId: 'operator', maxParallelism: 2,
    workerId: 'builder', workerVersion: '1.0.0', maxWorkerParallelism: 1,
    leaseExpiresAt: new Date(5000).toISOString(), now: 1000
  };
  const second = {
    ...first, missionId: 'mission-two', planDigest: 'b'.repeat(64), taskId: 'task-two',
    claimId: 'claim-two'
  };
  assert.deepEqual(await store.claimTask(first), { claimed: true });
  assert.deepEqual(await store.claimTask(second), { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' });
  await store.settleTask({
    ...first, now: 2000,
    state: { status: 'completed', result: { ok: true }, resultDigest: 'c'.repeat(64), verification: { status: 'passed' } }
  });
  assert.deepEqual(await store.claimTask({ ...second, now: 2001, leaseExpiresAt: new Date(6000).toISOString() }), { claimed: true });
});

test('memory task store mirrors project-wide bot concurrency across Missions', async () => {
  const store = createMemoryMissionTaskStore();
  const first = {
    projectId: 'p-global', missionId: 'mission-one', planDigest: 'a'.repeat(64), taskId: 'task-one',
    claimId: 'claim-one', ownerId: 'operator', maxParallelism: 2,
    workerId: 'builder', workerVersion: '1.0.0', maxWorkerParallelism: 1,
    leaseExpiresAt: new Date(5000).toISOString(), now: 1000
  };
  const second = {
    ...first, missionId: 'mission-two', planDigest: 'b'.repeat(64), taskId: 'task-two',
    claimId: 'claim-two'
  };
  assert.deepEqual(await store.claimTask(first), { claimed: true });
  assert.deepEqual(await store.claimTask(second), { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' });
  await store.settleTask({
    ...first, now: 2000,
    state: { status: 'completed', result: { ok: true }, resultDigest: 'c'.repeat(64), verification: { status: 'passed' } }
  });
  assert.deepEqual(await store.claimTask({ ...second, now: 2001 }), { claimed: true });
});


test('durable bot concurrency is project-wide across Missions and releases on settlement', async () => {
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const first = {
    projectId: 'p-global', missionId: 'mission-one', planDigest: 'a'.repeat(64), taskId: 'task-one',
    claimId: 'claim-one', ownerId: 'operator', maxParallelism: 2,
    workerId: 'builder', workerVersion: '1.0.0', maxWorkerParallelism: 1,
    leaseExpiresAt: new Date(5000).toISOString(), now: 1000
  };
  const second = {
    ...first, missionId: 'mission-two', planDigest: 'b'.repeat(64), taskId: 'task-two',
    claimId: 'claim-two'
  };
  assert.deepEqual(await store.claimTask(first), { claimed: true });
  assert.deepEqual(await store.claimTask(second), { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' });
  await store.settleTask({
    ...first, now: 2000,
    state: { status: 'completed', result: { ok: true }, resultDigest: 'c'.repeat(64), verification: { status: 'passed' } }
  });
  assert.deepEqual(await store.claimTask({ ...second, now: 2001, leaseExpiresAt: new Date(6000).toISOString() }), { claimed: true });
});

test('memory task store mirrors project-wide bot concurrency across Missions', async () => {
  const store = createMemoryMissionTaskStore();
  const first = {
    projectId: 'p-global', missionId: 'mission-one', planDigest: 'a'.repeat(64), taskId: 'task-one',
    claimId: 'claim-one', ownerId: 'operator', maxParallelism: 2,
    workerId: 'builder', workerVersion: '1.0.0', maxWorkerParallelism: 1,
    leaseExpiresAt: new Date(5000).toISOString(), now: 1000
  };
  const second = {
    ...first, missionId: 'mission-two', planDigest: 'b'.repeat(64), taskId: 'task-two',
    claimId: 'claim-two'
  };
  assert.deepEqual(await store.claimTask(first), { claimed: true });
  assert.deepEqual(await store.claimTask(second), { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' });
  await store.settleTask({
    ...first, now: 2000,
    state: { status: 'completed', result: { ok: true }, resultDigest: 'c'.repeat(64), verification: { status: 'passed' } }
  });
  assert.deepEqual(await store.claimTask({ ...second, now: 2001 }), { claimed: true });
});

function reconciliationProof(envelope, outcome, observedStatus, completed = {}) {
  const body = {
    schema: 'nyaninja/task-reconciliation/v1',
    outcome,
    recoveryEnvelopeDigest: envelope.digest,
    idempotencyKey: envelope.idempotencyKey,
    verifier: { id: 'read_probe', version: '1.0.0', evaluatorDigest: 'e'.repeat(64) },
    evidence: {
      source: 'provider-operation-lookup',
      operationKey: envelope.idempotencyKey,
      observedStatus,
      authoritative: true,
      sourceDigest: 'f'.repeat(64)
    },
    observedAt: '2026-12-11T12:00:00.000Z',
    ...(outcome === 'completed' ? { resultDigest: completed.resultDigest, verificationDigest: completed.verificationDigest } : {})
  };
  return {
    ...body,
    evidenceDigest: createHash('sha256').update(canonicalJson(body)).digest('hex')
  };
}

test('Durable Object atomically reconciles an unknown task to completed only with bound independent verification', async () => {
  const compiled = plan([task('mutate')]);
  const mutate = compiled.tasks[0];
  const recoveryEnvelope = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: mutate,
    executionBinding: {
      schema: 'nyaninja/executor-binding/v1', kind: 'fixture', id: 'external-write', version: '3',
      verifierBinding: { id: 'read_probe', version: '1.0.0', evaluatorDigest: 'e'.repeat(64) }
    }
  });
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const base = {
    projectId: compiled.projectId, missionId: compiled.missionId, planDigest: compiled.planDigest,
    taskId: mutate.id, ownerId: 'operator', maxParallelism: 1, claimId: 'claim-1',
    leaseExpiresAt: new Date(2000).toISOString(), recoveryEnvelope, now: 1000
  };
  assert.deepEqual(await store.claimTask(base), { claimed: true });
  assert.equal((await store.reconcileExpiredLeases({ now: 2000 })).expired, 1);
  const result = { committed: true, operationId: 'provider-op-1' };
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  const verification = { status: 'passed', resultDigest, evaluatorDigest: 'e'.repeat(64) };
  const verificationDigest = createHash('sha256').update(canonicalJson(verification)).digest('hex');
  const input = {
    ...base, recoveryEnvelopeDigest: recoveryEnvelope.digest,
    reconciliation: reconciliationProof(recoveryEnvelope, 'completed', 'committed', { resultDigest, verificationDigest }),
    result, resultDigest, verification, now: 3000
  };
  assert.deepEqual(await store.reconcileTask(input), { reconciled: true, status: 'completed' });
  const state = (await store.getTaskStates(base)).mutate;
  assert.equal(state.status, 'completed');
  assert.equal(state.resultDigest, resultDigest);
  assert.equal(state.verification.status, 'passed');
  assert.equal(state.reconciliation.evidenceDigest, input.reconciliation.evidenceDigest);
  assert.deepEqual(await store.reconcileTask(input), { reconciled: false, reason: 'ALREADY_RECONCILED', status: 'completed' });
});

test('Durable Object permits a retry only after authoritative absence evidence and reuses the same idempotency key', async () => {
  const compiled = plan([task('mutate')]);
  const mutate = compiled.tasks[0];
  const recoveryEnvelope = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: mutate,
    executionBinding: {
      schema: 'nyaninja/executor-binding/v1', kind: 'fixture', id: 'external-write', version: '3',
      verifierBinding: { id: 'read_probe', version: '1.0.0', evaluatorDigest: 'e'.repeat(64) }
    }
  });
  const store = createDurableObjectMissionTaskStore({ storage: fakeStorage() });
  const base = {
    projectId: compiled.projectId, missionId: compiled.missionId, planDigest: compiled.planDigest,
    taskId: mutate.id, ownerId: 'operator', maxParallelism: 1, claimId: 'claim-1',
    leaseExpiresAt: new Date(2000).toISOString(), recoveryEnvelope, now: 1000
  };
  await store.claimTask(base);
  await store.reconcileExpiredLeases({ now: 2000 });
  const reconciliation = reconciliationProof(recoveryEnvelope, 'not_executed', 'absent');
  const reconciliationInput = {
    ...base, recoveryEnvelopeDigest: recoveryEnvelope.digest, reconciliation, now: 3000
  };
  assert.deepEqual(await store.reconcileTask(reconciliationInput), { reconciled: true, status: 'pending' });
  assert.deepEqual(await store.reconcileTask(reconciliationInput), {
    reconciled: false, reason: 'ALREADY_RECONCILED', status: 'pending'
  });
  const retried = await store.claimTask({
    ...base, claimId: 'claim-2', now: 3001, leaseExpiresAt: new Date(9000).toISOString()
  });
  assert.deepEqual(retried, { claimed: true });
  const state = (await store.getTaskStates(base)).mutate;
  assert.equal(state.status, 'running');
  assert.equal(state.claimId, 'claim-2');
  assert.equal(state.recoveryAttempt, 1);
  assert.equal(state.recoveryEnvelope.idempotencyKey, recoveryEnvelope.idempotencyKey);
  assert.equal(state.reconciliation.evidenceDigest, reconciliation.evidenceDigest);
});

test('reconciliation rejects stale recovery identities and does not change an unknown task', async () => {
  const compiled = plan([task('mutate')]);
  const mutate = compiled.tasks[0];
  const recoveryEnvelope = createMissionRecoveryEnvelope({
    compiledPlan: compiled, task: mutate,
    executionBinding: {
      schema: 'nyaninja/executor-binding/v1', kind: 'fixture', id: 'external-write', version: '3',
      verifierBinding: { id: 'read_probe', version: '1.0.0', evaluatorDigest: 'e'.repeat(64) }
    }
  });
  const store = createMemoryMissionTaskStore();
  const base = {
    projectId: compiled.projectId, missionId: compiled.missionId, planDigest: compiled.planDigest,
    taskId: mutate.id, ownerId: 'operator', maxParallelism: 1, claimId: 'claim-1',
    leaseExpiresAt: new Date(2000).toISOString(), recoveryEnvelope, now: 1000
  };
  await store.claimTask(base);
  await assert.rejects(store.settleTask({
    ...base, now: 2000, state: { status: 'unknown', reason: 'TASK_TIMEOUT_OUTCOME_UNKNOWN' }
  }), /MISSION_TASK_LEASE_EXPIRED/);
  const proof = reconciliationProof(recoveryEnvelope, 'not_executed', 'absent');
  await assert.rejects(store.reconcileTask({
    ...base, recoveryEnvelopeDigest: '0'.repeat(64), reconciliation: proof, now: 3000
  }), /MISSION_TASK_RECONCILIATION_IDENTITY_MISMATCH/);
  assert.equal((await store.getTaskStates(base)).mutate.status, 'unknown');
});
