import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { deriveTaskReadiness, verifyCompiledMissionPlan } from './mission-task-graph.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const DIGEST = /^[a-f0-9]{64}$/;

function validateCheckpoint(checkpoint, { projectId, missionId, planDigest, taskStates, runFence }) {
  if (!isRecord(checkpoint) ||
      checkpoint.schema !== 'nyaninja/mission-continuation-checkpoint/v1' ||
      checkpoint.projectId !== projectId || checkpoint.missionId !== missionId ||
      checkpoint.planDigest !== planDigest ||
      checkpoint.runId !== runFence?.runId || checkpoint.attemptId !== runFence?.attemptId ||
      checkpoint.generation !== runFence?.generation ||
      !Number.isSafeInteger(checkpoint.sequence) || checkpoint.sequence < 1 ||
      checkpoint.integrity !== 'digest_checked' || !DIGEST.test(checkpoint.digest ?? '')) return false;
  try {
    if (checkpoint.taskStatesDigest !== sha256(canonicalJson(taskStates))) return false;
    const { digest, ...body } = checkpoint;
    return sha256(canonicalJson(body)) === digest;
  } catch { return false; }
}

function validateAuthorization(authorization, { missionId, planDigest, now }) {
  if (!isRecord(authorization) ||
      authorization.schema !== 'nyaninja/mission-autonomous-continuation-authorization/v1' ||
      authorization.enabled !== true ||
      authorization.missionId !== missionId ||
      authorization.planDigest !== planDigest ||
      !Number.isSafeInteger(authorization.expiresAt) || authorization.expiresAt <= now ||
      !Number.isSafeInteger(authorization.maxWakeups) || authorization.maxWakeups < 1 || authorization.maxWakeups > 100 ||
      !Number.isSafeInteger(authorization.usedWakeups) || authorization.usedWakeups < 0 ||
      authorization.usedWakeups >= authorization.maxWakeups ||
      !Number.isSafeInteger(authorization.maxRunMs) || authorization.maxRunMs < 1_000 || authorization.maxRunMs > 15 * 60_000 ||
      !Number.isSafeInteger(authorization.maxToolCalls) || authorization.maxToolCalls < 1 || authorization.maxToolCalls > 500 ||
      !Number.isSafeInteger(authorization.maxModelCostMicroUsd) || authorization.maxModelCostMicroUsd < 0 ||
      authorization.maxModelCostMicroUsd > 100_000_000) return false;
  return true;
}

// Shared frontier for the durable claim and the freshly loaded Operator focus.
// This is observation, not authorization: approval, budgets and fences remain
// independently enforced by the supervisor and caller.
function assessMissionFrontier(readiness, maxParallelism) {
  if (readiness.every(item => item.status === 'verified')) return { status: 'complete', reason: 'ALL_MISSION_TASKS_VERIFIED' };
  const failed = readiness.find(item =>
    ['failed', 'cancelled', 'verification_failed', 'unknown'].includes(item.status) ||
    (item.status === 'blocked' && !String(item.reason ?? '').startsWith('DEPENDENCY_NOT_VERIFIED:'))
  );
  if (failed) return { status: 'blocked', reason: 'MISSION_TASK_GRAPH_BLOCKED',
    taskId: failed.taskId, taskStatus: failed.status, detail: failed.reason };
  const unverified = readiness.find(item => item.status === 'needs_verification');
  if (unverified) return { status: 'verify', reason: 'MISSION_TASK_REQUIRES_VERIFICATION',
    taskId: unverified.taskId, detail: unverified.reason };
  const blocked = readiness.find(item => item.status === 'blocked');
  if (blocked) return { status: 'blocked', reason: 'MISSION_TASK_GRAPH_BLOCKED',
    taskId: blocked.taskId, taskStatus: blocked.status, detail: blocked.reason };
  const running = readiness.filter(item => item.status === 'running');
  if (running.length) return { status: 'wait', reason: 'MISSION_TASKS_STILL_RUNNING', taskIds: running.map(item => item.taskId) };
  const ready = readiness.filter(item => item.status === 'ready').map(item => item.taskId);
  if (ready.length) return { status: 'continue', reason: 'READY_TASKS_AVAILABLE', taskIds: ready.slice(0, maxParallelism) };
  return { status: 'wait', reason: 'MISSION_DEPENDENCIES_NOT_READY' };
}

/**
 * Pure, fail-closed supervisor decision over already-persisted Mission facts.
 * It never claims tasks, calls models, consumes permits, or dispatches work.
 * The caller must persist the decision/intent and re-check the live fence before
 * performing any continuation side effect.
 */
export function decideMissionContinuation({
  mission,
  taskStates,
  checkpoint,
  authorization,
  approvalPermit = null,
  runFence,
  runnerSettlement,
  budget,
  now = Date.now()
} = {}) {
  if (!isRecord(mission) || typeof mission.projectId !== 'string' || !mission.projectId.trim() ||
      typeof mission.missionId !== 'string' || !mission.missionId.trim() ||
      !isRecord(mission.compiledPlan) || typeof mission.planDigest !== 'string' ||
      !DIGEST.test(mission.planDigest) ||
      mission.compiledPlan.planDigest !== mission.planDigest ||
      !verifyCompiledMissionPlan(mission.compiledPlan, {
        projectId: mission.projectId, missionId: mission.missionId
      }) || !isRecord(taskStates) || !Number.isFinite(now)) {
    fail('MISSION_SUPERVISOR_INPUT_INVALID');
  }

  const identity = {
    projectId: mission.projectId,
    missionId: mission.missionId,
    planDigest: mission.planDigest
  };
  const decision = (status, reason, extra = {}) => ({
    schema: 'nyaninja/mission-supervisor-decision/v1',
    ...identity,
    status,
    reason,
    ...extra
  });

  let readiness;
  try { readiness = deriveTaskReadiness(mission.compiledPlan, taskStates); }
  catch { return decision('blocked', 'MISSION_TASK_STATE_UNTRUSTED'); }

  if (['cancelled', 'failed', 'erased'].includes(mission.state)) {
    return decision('stop', 'MISSION_TERMINAL', { missionState: mission.state });
  }
  if (mission.state === 'completed') {
    return readiness.every(item => item.status === 'verified')
      ? decision('complete', 'MISSION_TERMINAL_VERIFIED', { readiness })
      : decision('blocked', 'MISSION_TERMINAL_PROJECTION_MISMATCH', { readiness });
  }
  if (!['planned', 'executing', 'verifying', 'waiting_for_approval'].includes(mission.state)) {
    return decision('blocked', 'MISSION_STATE_NOT_CONTINUABLE', { missionState: mission.state ?? null });
  }
  if (mission.state === 'waiting_for_approval') {
    const approval = mission.pendingApproval;
    const action = approvalPermit?.action;
    let actionDigestMatches = false;
    try {
      actionDigestMatches = isRecord(action) && DIGEST.test(approvalPermit?.actionDigest ?? '') &&
        sha256(canonicalJson(action)) === approvalPermit.actionDigest;
    } catch {}
    const exactPermit = isRecord(approvalPermit) &&
      approvalPermit.status === 'pending' &&
      approvalPermit.projectId === mission.projectId &&
      approvalPermit.missionId === mission.missionId &&
      approvalPermit.ownerId === mission.projectId &&
      approvalPermit.permitId === approval?.permitId &&
      approvalPermit.actionDigest === approval?.actionDigest &&
      actionDigestMatches &&
      approvalPermit.expiresAt === approval?.expiresAt &&
      action.projectId === mission.projectId &&
      action.missionId === mission.missionId &&
      action.planDigest === mission.planDigest &&
      action.taskId === approval?.taskId &&
      approval?.planDigest === mission.planDigest;
    if (exactPermit) {
      const expiry = typeof approvalPermit.expiresAt === 'string' ? Date.parse(approvalPermit.expiresAt) : NaN;
      if (!Number.isFinite(expiry) || expiry <= now) return decision('blocked', 'MISSION_APPROVAL_PERMIT_EXPIRED_OR_INVALID', { taskId: approval.taskId ?? null });
    }
    return exactPermit
      ? decision('wait', 'OWNER_APPROVAL_REQUIRED', { taskId: approval.taskId ?? null, permitId: approval.permitId })
      : decision('blocked', 'MISSION_APPROVAL_STATE_UNTRUSTED');
  }

  // A verified Mission is complete even if its optional continuation budget has expired.
  if (readiness.every(item => item.status === 'verified')) {
    return decision('complete', 'ALL_MISSION_TASKS_VERIFIED', { readiness });
  }

  if (!validateAuthorization(authorization, { missionId: mission.missionId, planDigest: mission.planDigest, now })) {
    return decision('wait', 'AUTONOMOUS_CONTINUATION_NOT_AUTHORIZED_OR_BUDGET_EXHAUSTED');
  }
  if (!validateCheckpoint(checkpoint, { ...identity, taskStates, runFence })) {
    return decision('blocked', 'MISSION_CONTINUATION_CHECKPOINT_UNTRUSTED');
  }
  const continuableFence = isRecord(runFence) && (
    runFence.status === 'completed' || (runFence.status === 'unknown' && runFence.interrupted === true)
  );
  if (!continuableFence || runFence.missionId !== mission.missionId ||
      typeof runFence.runId !== 'string' || !runFence.runId.trim() ||
      typeof runFence.attemptId !== 'string' || !runFence.attemptId.trim() ||
      !Number.isSafeInteger(runFence.generation) || runFence.generation < 1) {
    return decision('blocked', 'MISSION_CONTINUATION_RUN_FENCE_UNAVAILABLE');
  }
  if (!isRecord(runnerSettlement) || !['reconciled', 'none'].includes(runnerSettlement.status) ||
      runnerSettlement.projectId !== mission.projectId ||
      runnerSettlement.missionId !== mission.missionId ||
      runnerSettlement.planDigest !== mission.planDigest ||
      runnerSettlement.runId !== runFence.runId ||
      runnerSettlement.attemptId !== runFence.attemptId ||
      runnerSettlement.generation !== runFence.generation ||
      (runnerSettlement.status === 'reconciled' && !DIGEST.test(runnerSettlement.receiptDigest ?? '')) ||
      (runnerSettlement.status === 'none' && runnerSettlement.receiptDigest != null)) {
    return decision('wait', 'RUNNER_SETTLEMENT_NOT_RECONCILED');
  }
  if (!isRecord(budget) ||
      !Number.isSafeInteger(budget.remainingRunMs) || budget.remainingRunMs < 0 ||
      !Number.isSafeInteger(budget.remainingToolCalls) || budget.remainingToolCalls < 0 ||
      !Number.isSafeInteger(budget.remainingModelCostMicroUsd) || budget.remainingModelCostMicroUsd < 0 ||
      typeof budget.requiresPaidModel !== 'boolean') {
    return decision('blocked', 'MISSION_CONTINUATION_BUDGET_UNAVAILABLE');
  }
  if (budget.remainingRunMs > authorization.maxRunMs ||
      budget.remainingToolCalls > authorization.maxToolCalls ||
      budget.remainingModelCostMicroUsd > authorization.maxModelCostMicroUsd) {
    return decision('blocked', 'MISSION_CONTINUATION_BUDGET_EXCEEDS_AUTHORIZATION');
  }
  if (budget.remainingRunMs === 0 || budget.remainingToolCalls === 0 ||
      (budget.remainingModelCostMicroUsd === 0 && budget.requiresPaidModel === true)) {
    return decision('stop', 'MISSION_CONTINUATION_BUDGET_EXHAUSTED', {
      remainingRunMs: budget.remainingRunMs,
      remainingToolCalls: budget.remainingToolCalls,
      remainingModelCostMicroUsd: budget.remainingModelCostMicroUsd
    });
  }

  const { status, reason, ...frontier } = assessMissionFrontier(readiness, mission.compiledPlan.maxParallelism);
  if (status === 'continue') return decision(status, reason, {
    ...frontier,
    generationToSupersede: runFence.generation,
    authorizationWakeupsRemaining: authorization.maxWakeups - authorization.usedWakeups,
    budget: {
      remainingRunMs: budget.remainingRunMs,
      remainingToolCalls: budget.remainingToolCalls,
      remainingModelCostMicroUsd: budget.remainingModelCostMicroUsd
    }
  });
  return decision(status, reason, {
    ...frontier,
    ...(status === 'verify' || reason === 'MISSION_DEPENDENCIES_NOT_READY' ? { readiness } : {})
  });
}

/**
 * Continuation only needs the mission's authoritative last sequence. A bounded
 * newest-event page is enough to confirm that cursor; history longer than the
 * page must not block a healthy long mission.
 */
export function continuationCheckpointSequence({ lastSeq = null, events = [] } = {}) {
  const newest = Array.isArray(events)
    ? events.reduce((max, event) => Number.isSafeInteger(event?.seq) && event.seq > max ? event.seq : max, 0)
    : 0;
  if (Number.isSafeInteger(lastSeq) && lastSeq >= 1) {
    if (newest > 0 && newest !== lastSeq) return null;
    return lastSeq;
  }
  if (!Array.isArray(events) || events.length === 0 || events.length >= 500 || newest < 1) return null;
  return newest;
}

/**
 * Compact, non-authorizing view of the committed execution DAG for the next
 * Operator turn. It contains no result payloads, tool arguments or raw notes.
 */
export function buildMissionContinuationFocus({ mission, taskStates } = {}) {
  if (!isRecord(mission) || !isRecord(taskStates) ||
      mission.compiledPlan?.planDigest !== mission.planDigest ||
      !verifyCompiledMissionPlan(mission.compiledPlan, {
        projectId: mission.projectId, missionId: mission.missionId
      })) fail('MISSION_CONTINUATION_FOCUS_INVALID');
  const plan = mission.compiledPlan;
  const readiness = deriveTaskReadiness(plan, taskStates);
  const byId = new Map(plan.tasks.map(task => [task.id, task]));
  const frontier = ['planned', 'executing', 'verifying'].includes(mission.state)
    ? assessMissionFrontier(readiness, plan.maxParallelism)
    : { status: 'wait', reason: 'MISSION_STATE_NOT_CONTINUABLE' };
  const next = frontier.status === 'continue' ? frontier.taskIds.map(id => byId.get(id)) : [];
  const counts = {};
  for (const row of readiness) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return {
    schema: 'nyaninja/mission-continuation-focus/v1',
    planDigest: plan.planDigest,
    taskStatesDigest: sha256(canonicalJson(taskStates)),
    reality: { missionState: mission.state ?? null, frontier, counts, totalTasks: plan.tasks.length, observationRequired: true },
    nextReadyTasks: next.map(task => {
      return {
        taskId: task.id, goal: task.goal.slice(0, 1000), goalTruncated: task.goal.length > 1000,
        dependsOn: task.dependsOn, capability: task.capability,
        risk: task.risk, requiresApproval: task.requiresApproval === true,
        requirementIds: task.requirementIds ?? []
      };
    }),
    verifiedTaskIds: readiness.filter(row => row.status === 'verified').map(row => row.taskId),
    needsVerificationTaskIds: readiness.filter(row => row.status === 'needs_verification').map(row => row.taskId),
    remaining: readiness.filter(row => row.status !== 'verified').map(row => ({ taskId: row.taskId, status: row.status, reason: row.reason }))
  };
}

export function createMissionContinuationCheckpoint({
  projectId, missionId, planDigest, runId, attemptId, generation, sequence, taskStates
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim() ||
      typeof missionId !== 'string' || !missionId.trim() ||
      !DIGEST.test(planDigest ?? '') ||
      typeof runId !== 'string' || !runId.trim() ||
      typeof attemptId !== 'string' || !attemptId.trim() ||
      !Number.isSafeInteger(generation) || generation < 1 ||
      !Number.isSafeInteger(sequence) || sequence < 1 || !isRecord(taskStates)) {
    fail('MISSION_CONTINUATION_CHECKPOINT_INPUT_INVALID');
  }
  const body = {
    schema: 'nyaninja/mission-continuation-checkpoint/v1',
    projectId, missionId, planDigest, runId, attemptId, generation, sequence,
    integrity: 'digest_checked',
    taskStatesDigest: sha256(canonicalJson(taskStates))
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}
