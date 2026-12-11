import { verifyMissionRecoveryEnvelope } from '../core/mission-task-scheduler.mjs';

const JOB_ID = /^[a-f0-9]{32}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const clone = value => structuredClone(value);
const fail = code => { throw new Error(code); };

/**
 * Adapt a compiled Mission task to the existing durable Runner Bridge.
 *
 * The resolver supplies only provider-specific execution material (repository,
 * pinned source, workspace snapshot, evaluator and bounded instructions). The
 * Mission identity and idempotency tuple are always injected here, never trusted
 * from the resolver. A deferred return leaves the durable Mission task leased;
 * Runner settlement later writes the exact claim into that same task row.
 */
export function createMissionRunnerExecutor({
  bridge,
  resolveJobInput,
  runnerBindingId = 'mission-runner-bridge',
  runnerBindingVersion = '1',
  leaseMs = 5 * 60_000
} = {}) {
  if (typeof bridge?.enqueue !== 'function' || typeof resolveJobInput !== 'function') {
    fail('MISSION_RUNNER_EXECUTOR_ADAPTERS_REQUIRED');
  }
  if (typeof runnerBindingId !== 'string' || !runnerBindingId.trim() || runnerBindingId.length > 120 ||
      typeof runnerBindingVersion !== 'string' || !runnerBindingVersion.trim() || runnerBindingVersion.length > 64 ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 30_000 || leaseMs > 15 * 60_000) {
    fail('MISSION_RUNNER_EXECUTOR_CONFIG_INVALID');
  }

  return async function executeMissionTaskOnRunner(input = {}) {
    const { task, missionId, projectId, planDigest, taskId, claimId, idempotencyKey, recoveryEnvelope } = input;
    if (!task || task.id !== taskId || typeof missionId !== 'string' || !missionId ||
        typeof projectId !== 'string' || !projectId || !DIGEST.test(planDigest ?? '') ||
        typeof claimId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(claimId) ||
        !verifyMissionRecoveryEnvelope(recoveryEnvelope, {
          missionId, projectId, planDigest, taskId,
          capability: task.capability,
          worker: task.worker ?? null
        }) ||
        recoveryEnvelope.executionBinding.kind !== 'runner-bridge' ||
        recoveryEnvelope.executionBinding.id !== runnerBindingId ||
        recoveryEnvelope.executionBinding.version !== runnerBindingVersion ||
        recoveryEnvelope.idempotencyKey !== idempotencyKey) {
      fail('MISSION_RUNNER_RECOVERY_IDENTITY_MISMATCH');
    }

    const providerInput = await resolveJobInput({
      task: clone(task), missionId, projectId, planDigest, taskId, claimId,
      dependencyResults: clone(input.dependencyResults ?? {}),
      recoveryEnvelope: clone(recoveryEnvelope),
      signal: input.signal ?? null
    });
    if (!providerInput || typeof providerInput !== 'object' || Array.isArray(providerInput)) {
      fail('MISSION_RUNNER_JOB_INPUT_INVALID');
    }
    const jobInput = {
      ...providerInput,
      projectId,
      missionId,
      missionTask: { taskId, planDigest, claimId },
      idempotencyKey
    };
    if (typeof jobInput.runId !== 'string' || !jobInput.runId.trim() || jobInput.runId.length > 160 ||
        !jobInput.workspaceSnapshot || !/^[a-f0-9]{32}$/.test(jobInput.workspaceSnapshot.snapshotId ?? '') ||
        !Number.isSafeInteger(jobInput.workspaceSnapshot.revision) ||
        !DIGEST.test(jobInput.workspaceSnapshot.manifestSha256 ?? '') ||
        !jobInput.source || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(jobInput.source.repository ?? '') ||
        !/^[a-f0-9]{40,64}$/i.test(jobInput.source.commitSha ?? '') ||
        !jobInput.task || typeof jobInput.task.kind !== 'string' ||
        typeof jobInput.task.instructions !== 'string' ||
        !Array.isArray(jobInput.task.allowedWritePaths) || jobInput.task.allowedWritePaths.length > 32 ||
        (jobInput.task.allowedWritePaths.length === 0 && task.risk !== 'read') ||
        !jobInput.evaluator || typeof jobInput.evaluator.id !== 'string' ||
        !DIGEST.test(jobInput.evaluator.sha256 ?? '') || !Array.isArray(jobInput.evaluator.argv) ||
        jobInput.evaluator.argv.length < 1) {
      fail('MISSION_RUNNER_JOB_INPUT_INVALID');
    }

    const queued = await bridge.enqueue(jobInput);
    const jobId = queued?.job?.jobId;
    if (!JOB_ID.test(jobId ?? '') || queued.job.projectId !== projectId ||
        queued.job.missionId !== missionId ||
        queued.job.missionTask?.taskId !== taskId ||
        queued.job.missionTask?.planDigest !== planDigest ||
        queued.job.missionTask?.claimId !== claimId ||
        queued.job.idempotencyKey !== idempotencyKey) {
      fail('MISSION_RUNNER_ENQUEUE_IDENTITY_MISMATCH');
    }
    return Object.freeze({ deferred: true, runnerJobId: jobId, leaseMs });
  };
}
