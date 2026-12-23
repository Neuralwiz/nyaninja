import { canonicalJson } from '../core/journal.mjs';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (left, right) => canonicalJson(left) === canonicalJson(right);

function validateResolvedJobInput(resolved) {
  if (!isRecord(resolved) || !isRecord(resolved.source) ||
      !isRecord(resolved.task) || !isRecord(resolved.evaluator) ||
      !isRecord(resolved.workspaceSnapshot)) fail('MISSION_RUNNER_JOB_SPEC_INVALID');

  if (typeof resolved.source.repository !== 'string' ||
      resolved.source.repository.split('/').length !== 2 ||
      !resolved.source.repository.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part)) ||
      !/^[a-f0-9]{40}$/i.test(resolved.source.commitSha ?? '')) {
    fail('MISSION_RUNNER_SOURCE_INVALID');
  }
  if (typeof resolved.task.kind !== 'string' ||
      !/^[a-z][a-z0-9-]{0,39}$/.test(resolved.task.kind) ||
      typeof resolved.task.instructions !== 'string' ||
      !resolved.task.instructions.trim() || resolved.task.instructions.length > 8000) {
    fail('MISSION_RUNNER_TASK_SPEC_INVALID');
  }
  const paths = resolved.task.allowedWritePaths;
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 32 ||
      !paths.every(path => typeof path === 'string' && path.length <= 500 &&
        path.length > 0 && !path.startsWith('/') &&
        ![...path].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || char.charCodeAt(0) === 92) &&
        path.split('/').every(part => part && part !== '.' && part !== '..'))) {
    fail('MISSION_RUNNER_WRITE_SCOPE_INVALID');
  }
  if (new Set(paths).size !== paths.length) fail('MISSION_RUNNER_WRITE_SCOPE_DUPLICATE');
  if (typeof resolved.evaluator.id !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(resolved.evaluator.id) ||
      !/^[a-f0-9]{64}$/.test(resolved.evaluator.sha256 ?? '') ||
      !Array.isArray(resolved.evaluator.argv) || resolved.evaluator.argv.length < 1 ||
      resolved.evaluator.argv.length > 24 ||
      !resolved.evaluator.argv.every(arg => typeof arg === 'string' && arg.length <= 500)) {
    fail('MISSION_RUNNER_EVALUATOR_INVALID');
  }
  const snapshot = resolved.workspaceSnapshot;
  if (!/^[a-f0-9]{32}$/.test(snapshot.snapshotId ?? '') ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
      !/^[a-f0-9]{64}$/.test(snapshot.manifestSha256 ?? '')) {
    fail('MISSION_RUNNER_WORKSPACE_SNAPSHOT_INVALID');
  }
}

/**
 * Adapt a claimed Mission task to the existing Runner Bridge.
 *
 * The resolver is trusted runtime configuration: model-authored task context may
 * influence its decision, but it never supplies Runner identity, claim linkage,
 * idempotency, write roots, source revision or evaluator authority directly.
 * The scheduler remains the owner of the task claim; Runner reconciliation later
 * settles that exact claim through the existing RepairCoordinator.
 */
export function createMissionTaskRunnerExecutor({
  coordinator,
  resolveJobInput,
  leaseMs = 5 * 60_000
} = {}) {
  if (typeof coordinator?.enqueue !== 'function') fail('MISSION_RUNNER_COORDINATOR_REQUIRED');
  if (typeof resolveJobInput !== 'function') fail('MISSION_RUNNER_JOB_RESOLVER_REQUIRED');
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 30_000 || leaseMs > 15 * 60_000) {
    fail('MISSION_RUNNER_DEFERRED_LEASE_INVALID');
  }

  return Object.freeze({
    async executeTask(input = {}) {
      if (!isRecord(input.task) ||
          typeof input.projectId !== 'string' || !input.projectId.trim() ||
          typeof input.missionId !== 'string' || !input.missionId.trim() ||
          typeof input.planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.planDigest) ||
          typeof input.taskId !== 'string' || input.taskId !== input.task.id ||
          typeof input.claimId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(input.claimId) ||
          typeof input.idempotencyKey !== 'string' || !/^task_[a-f0-9]{40}$/.test(input.idempotencyKey)) {
        fail('MISSION_RUNNER_TASK_IDENTITY_INVALID');
      }
      const fence = input.missionFence;
      if (!isRecord(fence) || fence.missionId !== input.missionId ||
          typeof fence.runId !== 'string' || !fence.runId.trim() ||
          typeof fence.attemptId !== 'string' || !fence.attemptId.trim() ||
          !Number.isSafeInteger(fence.generation) || fence.generation < 1) {
        fail('MISSION_RUNNER_FENCE_REQUIRED');
      }
      if (input.signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_ENQUEUE');
      if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();

      if (input.signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_ENQUEUE');
      const resolved = await resolveJobInput({
        task: structuredClone(input.task),
        dependencyResults: structuredClone(input.dependencyResults ?? {}),
        projectId: input.projectId,
        missionId: input.missionId,
        planDigest: input.planDigest,
        taskId: input.taskId,
        signal: input.signal ?? null
      });
      validateResolvedJobInput(resolved);
      if (input.signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_ENQUEUE');
      if (typeof input.assertMissionRunFence === 'function') await input.assertMissionRunFence();

      if (input.signal?.aborted) fail('MISSION_RUNNER_CANCELLED_BEFORE_ENQUEUE');

      // Construct the bridge payload from trusted resolved execution fields and
      // scheduler-owned identity. Never spread a model- or resolver-owned object.
      const runnerInput = {
        projectId: input.projectId,
        missionId: input.missionId,
        runId: fence.runId,
        source: {
          repository: resolved.source.repository,
          commitSha: resolved.source.commitSha
        },
        task: {
          kind: resolved.task.kind,
          instructions: resolved.task.instructions,
          allowedWritePaths: Array.isArray(resolved.task.allowedWritePaths)
            ? [...resolved.task.allowedWritePaths] : resolved.task.allowedWritePaths
        },
        evaluator: {
          id: resolved.evaluator.id,
          sha256: resolved.evaluator.sha256,
          argv: Array.isArray(resolved.evaluator.argv) ? [...resolved.evaluator.argv] : resolved.evaluator.argv
        },
        workspaceSnapshot: {
          snapshotId: resolved.workspaceSnapshot.snapshotId,
          revision: resolved.workspaceSnapshot.revision,
          manifestSha256: resolved.workspaceSnapshot.manifestSha256
        },
        idempotencyKey: input.idempotencyKey,
        missionTask: {
          taskId: input.taskId,
          planDigest: input.planDigest,
          claimId: input.claimId
        }
      };
      const queued = await coordinator.enqueue(runnerInput, fence);
      const job = queued?.job;
      if (!isRecord(job) || !/^[a-f0-9]{32}$/.test(job.jobId ?? '') ||
          job.projectId !== input.projectId || job.missionId !== input.missionId ||
          job.runId !== fence.runId || !same(job.missionTask, runnerInput.missionTask) ||
          !same(job.missionFence, fence) || job.payloadDigest == null) {
        // Enqueue may have committed; throwing lets the scheduler preserve an
        // unknown outcome rather than pretending this claim was safely deferred.
        fail('MISSION_RUNNER_ENQUEUE_BINDING_MISMATCH');
      }
      return Object.freeze({
        deferred: true,
        runnerJobId: job.jobId,
        leaseMs,
        created: queued.created === true
      });
    }
  });
}
