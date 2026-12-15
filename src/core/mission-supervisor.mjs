import { deriveTaskReadiness, verifyCompiledMissionPlan } from './mission-task-graph.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const TERMINAL = new Set(['completed', 'cancelled', 'failed']);
const MAX_PARALLELISM = 4;
const decision = (action, reason, extra = {}) => Object.freeze({
  schema: 'nyaninja/mission-continuation-decision/v1', action, reason, ...extra
});

/**
 * Read-only policy kernel for the existing Mission execution path.
 * It never dispatches tools, writes events, consumes permits or invokes a model.
 */
export function decideMissionContinuation({
  mission, taskStates, lease, expectedFence, now = Date.now(),
  remainingBudgetMs, activeTaskCount = 0, availableParallelism = null,
  continuationCount = 0, maxContinuations = 32
} = {}) {
  if (!isRecord(mission) || typeof mission.projectId !== 'string' ||
      typeof mission.missionId !== 'string' || typeof mission.state !== 'string' ||
      !isRecord(mission.compiledPlan) || typeof mission.planDigest !== 'string' ||
      mission.compiledPlan.planDigest !== mission.planDigest ||
      !verifyCompiledMissionPlan(mission.compiledPlan, {
        projectId: mission.projectId, missionId: mission.missionId
      })) return decision('stop', 'MISSION_PROJECTION_OR_PLAN_INVALID');

  if (!Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(remainingBudgetMs) || remainingBudgetMs < 0 ||
      !Number.isSafeInteger(activeTaskCount) || activeTaskCount < 0 || activeTaskCount > 4 ||
      (availableParallelism !== null && (!Number.isSafeInteger(availableParallelism) || availableParallelism < 0 || availableParallelism > 4)) ||
      !Number.isSafeInteger(continuationCount) || continuationCount < 0 ||
      !Number.isSafeInteger(maxContinuations) || maxContinuations < 1 || maxContinuations > 256) {
    return decision('stop', 'MISSION_SUPERVISOR_BUDGET_INVALID');
  }
  if (TERMINAL.has(mission.state)) return decision('stop', 'MISSION_TERMINAL', { missionState: mission.state });
  if (mission.state === 'waiting_for_input') return decision('wait', 'OWNER_INPUT_REQUIRED');
  if (mission.state === 'waiting_for_approval' || mission.pendingApproval) {
    return decision('wait', 'OWNER_APPROVAL_REQUIRED');
  }
  if (!['planned', 'executing', 'verifying'].includes(mission.state)) {
    return decision('stop', 'MISSION_NOT_EXECUTABLE', { missionState: mission.state });
  }
  if (remainingBudgetMs === 0) return decision('stop', 'MISSION_BUDGET_EXHAUSTED');
  if (continuationCount >= maxContinuations) return decision('stop', 'MISSION_CONTINUATION_LIMIT_REACHED');

  const fence = validateFence(mission, lease, expectedFence, now);
  if (!fence.ok) return decision('stop', fence.reason);

  let readiness;
  try { readiness = deriveTaskReadiness(mission.compiledPlan, taskStates); }
  catch (error) {
    return decision('stop', 'MISSION_TASK_STATE_INVALID', {
      errorCode: typeof error?.message === 'string' ? error.message.slice(0, 120) : 'UNKNOWN'
    });
  }

  const unknown = readiness.filter(item => item.status === 'unknown');
  if (unknown.length) return decision('stop', 'AMBIGUOUS_TASK_OUTCOME_NEVER_REPLAY', {
    taskIds: unknown.map(item => item.taskId)
  });

  // A dependent task is reported as blocked while its predecessor is
  // completed-but-unverified. That is not a task failure: verify the source
  // result first, then derive readiness again before any dependent dispatch.
  const failed = readiness.filter(item =>
    ['failed', 'cancelled', 'verification_failed'].includes(item.status) ||
    (item.status === 'blocked' && !String(item.reason || '').startsWith('DEPENDENCY_NOT_VERIFIED:'))
  );
  if (failed.length) return decision('replan', 'TASK_FAILURE_REQUIRES_NEW_REVIEWED_PLAN', {
    taskIds: failed.map(item => item.taskId)
  });

  const needsVerification = readiness.filter(item => item.status === 'needs_verification');
  if (needsVerification.length) return decision('verify', 'TASK_RESULTS_REQUIRE_INDEPENDENT_VERIFICATION', {
    taskIds: needsVerification.map(item => item.taskId)
  });

  const running = readiness.filter(item => item.status === 'running');
  const parallelism = availableParallelism === null
    ? mission.compiledPlan.maxParallelism : availableParallelism;
  const slots = Math.max(0, Math.min(parallelism, MAX_PARALLELISM) - activeTaskCount);
  const ready = readiness.filter(item => item.status === 'ready').slice(0, slots).map(item => item.taskId);
  // Fill every available slot before waiting for already-running work. A live
  // worker must not serialize otherwise-independent tasks behind itself.
  if (ready.length) return decision('continue', 'READY_TASKS_AVAILABLE', {
    taskIds: ready, fence: fence.value, planDigest: mission.planDigest
  });
  if (running.length) return decision('wait', 'TASKS_STILL_OWNED_BY_ACTIVE_WORKERS', {
    taskIds: running.map(item => item.taskId)
  });

  if (readiness.length && readiness.every(item => item.status === 'verified')) {
    return decision('verify', 'ALL_TASKS_VERIFIED_MISSION_FINALIZATION_REQUIRED', {
      scope: 'mission', planDigest: mission.planDigest
    });
  }
  return decision('stop', 'MISSION_TASK_GRAPH_STALLED', {
    readiness: readiness.map(({ taskId, status, reason }) => ({ taskId, status, reason }))
  });
}

function validateFence(mission, lease, expectedFence, now) {
  if (!isRecord(lease) || !isRecord(expectedFence) || lease.status !== 'running' ||
      lease.missionId !== mission.missionId ||
      typeof lease.runId !== 'string' || !lease.runId ||
      typeof lease.attemptId !== 'string' || !lease.attemptId ||
      !Number.isSafeInteger(lease.generation) || lease.generation < 1 ||
      typeof lease.leaseExpiresAt !== 'string' ||
      !Number.isFinite(Date.parse(lease.leaseExpiresAt)) || Date.parse(lease.leaseExpiresAt) <= now) {
    return { ok: false, reason: 'MISSION_RUN_LEASE_NOT_LIVE' };
  }
  if (expectedFence.missionId !== lease.missionId ||
      expectedFence.runId !== lease.runId ||
      expectedFence.attemptId !== lease.attemptId ||
      expectedFence.generation !== lease.generation) {
    return { ok: false, reason: 'MISSION_RUN_GENERATION_MISMATCH' };
  }
  return { ok: true, value: {
    missionId: lease.missionId, runId: lease.runId,
    attemptId: lease.attemptId, generation: lease.generation
  }};
}
