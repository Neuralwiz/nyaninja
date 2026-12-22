import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionTaskRunnerExecutor } from '../src/runner/mission-task-runner-executor.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore, runMissionTaskGraph } from '../src/core/mission-task-scheduler.mjs';

const fence = {
  missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 2
};
const spec = {
  source: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) },
  task: { kind: 'source-repair', instructions: 'Repair the failing test.', allowedWritePaths: ['src/repair'] },
  evaluator: { id: 'node-test', sha256: 'b'.repeat(64), argv: ['node', '--test', 'test/repair.test.mjs'] },
  workspaceSnapshot: { snapshotId: 'c'.repeat(32), revision: 7, manifestSha256: 'd'.repeat(64) }
};
function makeCoordinator({ alter = null } = {}) {
  const calls = [];
  const fences = [];
  return {
    calls,
    fences,
    async enqueue(input, missionFence = null) {
      calls.push(structuredClone(input));
      fences.push(missionFence == null ? null : structuredClone(missionFence));
      const job = {
        jobId: 'e'.repeat(32), projectId: input.projectId, missionId: input.missionId,
        runId: input.runId, missionTask: structuredClone(input.missionTask),
        missionFence: structuredClone(fence), payloadDigest: 'f'.repeat(64),
        ...(alter ? alter(input) : {})
      };
      return { job, created: true };
    }
  };
}
const plan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
    maxParallelism: 1,
    tasks: [{
      id: 'repair', goal: 'Repair the project', capability: { id: 'code', version: '1' },
      risk: 'write', permissions: ['workspace.write'], dependsOn: [],
      context: {}, resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles: [{ id: 'code', version: '1', permissions: ['workspace.write'], maxRisk: 'write' }]
});

test('Runner executor builds the exact Mission claim link from scheduler-owned identity', async () => {
  const coordinator = makeCoordinator();
  const resolvedInputs = [];
  const executor = createMissionTaskRunnerExecutor({
    coordinator,
    resolveJobInput: async input => { resolvedInputs.push(input); return spec; }
  });
  const result = await executor.executeTask({
    task: { id: 'repair', context: { untrusted: true } },
    projectId: 'project-1', missionId: 'mission-1', planDigest: '1'.repeat(64),
    taskId: 'repair', claimId: 'claim_0123456789abcdef',
    idempotencyKey: 'task_' + '2'.repeat(40),
    missionFence: fence, dependencyResults: {}
  });
  assert.equal(result.deferred, true);
  assert.equal(result.runnerJobId, 'e'.repeat(32));
  assert.equal(coordinator.calls.length, 1);
  assert.deepEqual(coordinator.fences[0], fence);
  assert.deepEqual(coordinator.calls[0].missionTask, {
    taskId: 'repair', planDigest: '1'.repeat(64), claimId: 'claim_0123456789abcdef'
  });
  assert.equal(coordinator.calls[0].runId, 'run-1');
  assert.equal(coordinator.calls[0].idempotencyKey, 'task_' + '2'.repeat(40));
  assert.deepEqual(resolvedInputs[0].task, { id: 'repair', context: { untrusted: true } });
  assert.equal(Object.hasOwn(coordinator.calls[0], 'untrusted'), false);
});

test('Runner executor requires the active Mission run fence before resolving or enqueueing', async () => {
  const coordinator = makeCoordinator();
  let resolved = 0;
  const executor = createMissionTaskRunnerExecutor({
    coordinator, resolveJobInput: async () => { resolved++; return spec; }
  });
  await assert.rejects(() => executor.executeTask({
    task: { id: 'repair' }, projectId: 'project-1', missionId: 'mission-1',
    planDigest: '1'.repeat(64), taskId: 'repair', claimId: 'claim_0123456789abcdef',
    idempotencyKey: 'task_' + '2'.repeat(40)
  }), /MISSION_RUNNER_FENCE_REQUIRED/);
  assert.equal(resolved, 0);
  assert.equal(coordinator.calls.length, 0);
});

test('Runner executor rejects a coordinator response linked to another Mission task', async () => {
  const coordinator = makeCoordinator({ alter: () => ({ missionTask: { taskId: 'other-task' } }) });
  const executor = createMissionTaskRunnerExecutor({ coordinator, resolveJobInput: async () => spec });
  await assert.rejects(() => executor.executeTask({
    task: { id: 'repair' }, projectId: 'project-1', missionId: 'mission-1',
    planDigest: '1'.repeat(64), taskId: 'repair', claimId: 'claim_0123456789abcdef',
    idempotencyKey: 'task_' + '2'.repeat(40), missionFence: fence
  }), /MISSION_RUNNER_ENQUEUE_BINDING_MISMATCH/);
});

test('Mission scheduler retains the exact claimed task as deferred Runner work', async () => {
  const coordinator = makeCoordinator();
  const executor = createMissionTaskRunnerExecutor({ coordinator, resolveJobInput: async () => spec });
  const result = await runMissionTaskGraph({
    compiledPlan: plan, store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: input => executor.executeTask(input),
    verifyTask: async () => { throw new Error('deferred Runner work must not be locally verified'); },
    missionFence: fence
  });
  assert.equal(result.status, 'in_progress');
  assert.equal(result.reason, 'TASKS_OWNED_BY_ACTIVE_WORKER');
  assert.equal(result.taskStates.repair.status, 'running');
  assert.equal(result.taskStates.repair.claimId, coordinator.calls[0].missionTask.claimId);
  assert.equal(result.taskStates.repair.result, undefined);
});


test('Runner executor rejects unsafe resolver write scopes before enqueue', async () => {
  for (const allowedWritePaths of [['../outside'], ['/absolute/path'], ['src\\\\repair'], ['src//repair']]) {
    const coordinator = makeCoordinator();
    const executor = createMissionTaskRunnerExecutor({
      coordinator,
      resolveJobInput: async () => ({
        ...spec, task: { ...spec.task, allowedWritePaths }
      })
    });
    await assert.rejects(() => executor.executeTask({
      task: { id: 'repair' }, projectId: 'project-1', missionId: 'mission-1',
      planDigest: '1'.repeat(64), taskId: 'repair', claimId: 'claim_0123456789abcdef',
      idempotencyKey: 'task_' + '2'.repeat(40), missionFence: fence
    }), /MISSION_RUNNER_WRITE_SCOPE_INVALID/);
    assert.equal(coordinator.calls.length, 0);
  }
});

test('Runner executor requires pinned source, evaluator and immutable snapshot digests', async () => {
  const invalidSpecs = [
    { ...spec, source: { ...spec.source, commitSha: 'branch-name' } },
    { ...spec, evaluator: { ...spec.evaluator, sha256: 'not-pinned' } },
    { ...spec, evaluator: { ...spec.evaluator, argv: [] } },
    { ...spec, workspaceSnapshot: { ...spec.workspaceSnapshot, manifestSha256: null } },
    { ...spec, workspaceSnapshot: { ...spec.workspaceSnapshot, revision: -1 } }
  ];
  for (const invalid of invalidSpecs) {
    const coordinator = makeCoordinator();
    const executor = createMissionTaskRunnerExecutor({
      coordinator, resolveJobInput: async () => invalid
    });
    await assert.rejects(() => executor.executeTask({
      task: { id: 'repair' }, projectId: 'project-1', missionId: 'mission-1',
      planDigest: '1'.repeat(64), taskId: 'repair', claimId: 'claim_0123456789abcdef',
      idempotencyKey: 'task_' + '2'.repeat(40), missionFence: fence
    }));
    assert.equal(coordinator.calls.length, 0);
  }
});

test('Runner never enqueues after cancellation during either asynchronous fence check', async () => {
  for (const abortAt of [1, 2]) {
    const controller = new AbortController();
    const coordinator = makeCoordinator();
    let checks = 0, resolutions = 0;
    const executor = createMissionTaskRunnerExecutor({ coordinator,
      resolveJobInput: async () => { resolutions++; return spec; } });
    await assert.rejects(() => executor.executeTask({
      task: { id: 'repair' }, projectId: 'project-1', missionId: 'mission-1',
      planDigest: '1'.repeat(64), taskId: 'repair', claimId: 'claim_0123456789abcdef',
      idempotencyKey: 'task_' + '2'.repeat(40), missionFence: fence, signal: controller.signal,
      assertMissionRunFence: async () => { if (++checks === abortAt) controller.abort(); }
    }), /MISSION_RUNNER_CANCELLED_BEFORE_ENQUEUE/);
    assert.equal(coordinator.calls.length, 0);
    assert.equal(resolutions, abortAt - 1);
  }
});
