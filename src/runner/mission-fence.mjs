/** Compare a scheduler-owned fence with the current durable Mission lease. */
export function assertExpectedMissionFence(lease, expectedFence) {
  if (expectedFence == null) return null;
  if (!lease || !expectedFence ||
      lease.status !== 'running' ||
      lease.missionId !== expectedFence.missionId ||
      lease.runId !== expectedFence.runId ||
      lease.attemptId !== expectedFence.attemptId ||
      lease.generation !== expectedFence.generation ||
      !Number.isSafeInteger(expectedFence.generation) ||
      expectedFence.generation < 1) {
    throw new Error('RUNNER_MISSION_FENCE_REJECTED');
  }
  return Object.freeze({
    missionId: lease.missionId,
    runId: lease.runId,
    attemptId: lease.attemptId,
    generation: lease.generation
  });
}

/** Only an explicit stale-generation rejection is terminal during deferred settlement. */
export function isDeferredTaskFenceRejection(error) {
  return error?.message === 'MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED';
}
