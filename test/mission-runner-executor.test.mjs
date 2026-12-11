import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMissionRecoveryEnvelope } from '../src/core/mission-task-scheduler.mjs';
import { createMissionRunnerExecutor } from '../src/runner/mission-runner-executor.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const profiles = [{ id: 'code', version: '1', permissions: ['workspace.write'], maxRisk: 'write' }];
const compiled = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
    maxParallelism: 1,
    tasks: [{
      id: 'repair', goal: 'Repair the failing test', capability: { id: 'code', version: '1' },
      risk: 'write', permissions: ['workspace.write'], dependsOn: [], context: {},
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles: profiles
});
const task = compiled.tasks[0];
const binding = {
  schema: 'nyaninja/executor-binding/v1',
  kind: 'runner-bridge',
  id: 'mission-runner-bridge',
  version: '1',
  capability: task.capability,
  worker: task.worker ?? null,
  toolContractDigest: digest('runner-job-contract-v1')
};
const envelope = createMissionRecoveryEnvelope({ compiledPlan: compiled, task, executionBinding: binding });
const providerJob = {
  runId: 'run-1',
  source: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) },
  task: {
    kind: 'repository-repair',
    instructions: 'Apply the bounded repair and run the pinned evaluator.',
    allowedWritePaths: ['src/**']
  },
  evaluator: { id: 'node-test', sha256: 'b'.repeat(64), argv: ['node', '--test'] },
  workspaceSnapshot: { snapshotId: '1'.repeat(32), revision: 7, manifestSha256: 'c'.repeat(64) }
};

test('Mission Runner executor binds enqueue to the exact durable task claim and recovery key', async () => {
  const calls = [];
  const bridge = {
    async enqueue(input) {
      calls.push(input);
      return {
        created: true,
        job: {
          ...input, jobId: 'd'.repeat(32)
        }
      };
    }
  };
  const execute = createMissionRunnerExecutor({
    bridge,
    resolveJobInput: async () => structuredClone(providerJob)
  });
  const result = await execute({
    task, missionId: compiled.missionId, projectId: compiled.projectId,
    planDigest: compiled.planDigest, taskId: task.id, claimId: 'claim_1234567890123456',
    idempotencyKey: envelope.idempotencyKey, recoveryEnvelope: envelope, dependencyResults: {}
  });
  assert.deepEqual(result, { deferred: true, runnerJobId: 'd'.repeat(32), leaseMs: 5 * 60_000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].missionTask.taskId, task.id);
  assert.equal(calls[0].missionTask.planDigest, compiled.planDigest);
  assert.equal(calls[0].missionTask.claimId, 'claim_1234567890123456');
  assert.equal(calls[0].idempotencyKey, envelope.idempotencyKey);
});

test('Mission Runner executor rejects a changed plan, worker, executor binding or claim before enqueue', async () => {
  let calls = 0;
  const execute = createMissionRunnerExecutor({
    bridge: { enqueue: async () => { calls++; throw new Error('must-not-enqueue'); } },
    resolveJobInput: async () => structuredClone(providerJob)
  });
  await assert.rejects(execute({
    task, missionId: compiled.missionId, projectId: compiled.projectId,
    planDigest: '0'.repeat(64), taskId: task.id, claimId: 'claim_1234567890123456',
    idempotencyKey: envelope.idempotencyKey, recoveryEnvelope: envelope
  }), /MISSION_RUNNER_RECOVERY_IDENTITY_MISMATCH/);
  await assert.rejects(execute({
    task, missionId: compiled.missionId, projectId: compiled.projectId,
    planDigest: compiled.planDigest, taskId: task.id, claimId: 'claim_1234567890123456',
    idempotencyKey: 'task_' + 'f'.repeat(40), recoveryEnvelope: envelope
  }), /MISSION_RUNNER_RECOVERY_IDENTITY_MISMATCH/);
  assert.equal(calls, 0);
});

test('Mission Runner executor fails closed when provider snapshot or pinned evaluator is missing', async () => {
  const execute = createMissionRunnerExecutor({
    bridge: { enqueue: async () => { throw new Error('must-not-enqueue'); } },
    resolveJobInput: async () => ({ ...providerJob, workspaceSnapshot: null })
  });
  await assert.rejects(execute({
    task, missionId: compiled.missionId, projectId: compiled.projectId,
    planDigest: compiled.planDigest, taskId: task.id, claimId: 'claim_1234567890123456',
    idempotencyKey: envelope.idempotencyKey, recoveryEnvelope: envelope
  }), /MISSION_RUNNER_JOB_INPUT_INVALID/);
});


test('Mission Runner executor allows an empty write scope only for read-only tasks', async () => {
  const readPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-read', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Inspect the repository without changing it',
        capability: { id: 'inspect', version: '1' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: [], context: {},
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: [{ id: 'inspect', version: '1', permissions: ['workspace.read'], maxRisk: 'read' }]
  });
  const readTask = readPlan.tasks[0];
  const readBinding = {
    schema: 'nyaninja/executor-binding/v1', kind: 'runner-bridge',
    id: 'mission-runner-bridge', version: '1',
    capability: readTask.capability, worker: null,
    toolContractDigest: digest('runner-job-contract-v1')
  };
  const readEnvelope = createMissionRecoveryEnvelope({ compiledPlan: readPlan, task: readTask, executionBinding: readBinding });
  const calls = [];
  const executeRead = createMissionRunnerExecutor({
    bridge: { enqueue: async input => {
      calls.push(input);
      return { created: true, job: { ...input, jobId: 'e'.repeat(32) } };
    } },
    resolveJobInput: async () => ({
      ...structuredClone(providerJob),
      task: { ...providerJob.task, kind: 'inspect-repository', allowedWritePaths: [] }
    })
  });
  const result = await executeRead({
    task: readTask, missionId: readPlan.missionId, projectId: readPlan.projectId,
    planDigest: readPlan.planDigest, taskId: readTask.id, claimId: 'claim_1234567890123456',
    idempotencyKey: readEnvelope.idempotencyKey, recoveryEnvelope: readEnvelope
  });
  assert.equal(result.deferred, true);
  assert.deepEqual(calls[0].task.allowedWritePaths, []);

  const executeWrite = createMissionRunnerExecutor({
    bridge: { enqueue: async () => { throw new Error('must-not-enqueue'); } },
    resolveJobInput: async () => ({
      ...structuredClone(providerJob),
      task: { ...providerJob.task, allowedWritePaths: [] }
    })
  });
  await assert.rejects(executeWrite({
    task, missionId: compiled.missionId, projectId: compiled.projectId,
    planDigest: compiled.planDigest, taskId: task.id, claimId: 'claim_1234567890123456',
    idempotencyKey: envelope.idempotencyKey, recoveryEnvelope: envelope
  }), /MISSION_RUNNER_JOB_INPUT_INVALID/);
});
