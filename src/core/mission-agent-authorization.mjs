const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const AGENT_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;

/**
 * Authorize agent collaboration against the committed Mission plan, active task
 * claim, current bot-profile digest and current run-generation lease.
 *
 * Caller identity is never inferred from message content alone: the task's
 * immutable worker assignment must match the requested agent ID.
 */
export function createMissionAgentAuthorization({
  projectId, missionStore, taskStore, runLeaseStore, now = () => Date.now()
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim() ||
      typeof missionStore?.getMission !== 'function' ||
      typeof missionStore?.getCurrentProfileDigests !== 'function' ||\n      typeof missionStore?.getBotProfile !== 'function' ||
      typeof taskStore?.getTaskStates !== 'function' ||
      typeof runLeaseStore?.assertFence !== 'function' ||
      typeof now !== 'function') fail('MISSION_AGENT_AUTHORIZATION_ADAPTERS_REQUIRED');

  async function resolveActiveTask(input, agentId) {
    if (!isRecord(input) || input.projectId !== projectId ||
        typeof input.missionId !== 'string' ||
        typeof input.planDigest !== 'string' || !HASH.test(input.planDigest) ||
        typeof input.taskId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(input.taskId) ||
        typeof input.claimId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(input.claimId) ||
        !AGENT_ID.test(agentId || '') || !isRecord(input.missionFence)) {
      return { allowed: false, reason: 'MISSION_AGENT_IDENTITY_INVALID' };
    }
    const mission = await missionStore.getMission({ projectId, missionId: input.missionId });
    if (!mission || mission.missionId !== input.missionId ||
        !['executing', 'verifying'].includes(mission.state) ||
        mission.planDigest !== input.planDigest ||
        mission.compiledPlan?.planDigest !== input.planDigest) {
      return { allowed: false, reason: 'MISSION_AGENT_PLAN_NOT_ACTIVE' };
    }
    const task = mission.compiledPlan.tasks.find(item => item.id === input.taskId);
    if (!task?.worker || task.worker.id !== agentId) {
      return { allowed: false, reason: 'MISSION_AGENT_TASK_ASSIGNMENT_MISMATCH' };
    }
    const activeProfile = await missionStore.getBotProfile({ id: agentId });\n    if (!activeProfile || activeProfile.status !== 'active' || activeProfile.version !== task.worker.version) {\n      return { allowed: false, reason: 'MISSION_AGENT_PROFILE_INACTIVE' };\n    }\n    if (mission.botProfileDigest) {
      const workerAssignments = mission.compiledPlan.tasks.filter(item => item.worker).map(item => item.worker);
      const current = missionStore.getCurrentProfileDigests({ compiledPlan: mission.compiledPlan, workerAssignments });
      if (current?.botProfileDigest !== mission.botProfileDigest) {
        return { allowed: false, reason: 'MISSION_AGENT_PROFILE_DIGEST_STALE' };
      }
    }
    const states = await taskStore.getTaskStates({
      projectId, missionId: input.missionId, planDigest: input.planDigest
    });
    const claim = states?.[input.taskId];
    if (!claim || claim.status !== 'running' || claim.claimId !== input.claimId ||
        !Number.isFinite(Date.parse(claim.leaseExpiresAt)) || Date.parse(claim.leaseExpiresAt) <= now()) {
      return { allowed: false, reason: 'MISSION_AGENT_TASK_CLAIM_INACTIVE' };
    }
    const fence = input.missionFence;
    if (fence.missionId !== input.missionId ||
        typeof fence.runId !== 'string' || typeof fence.attemptId !== 'string' ||
        !Number.isSafeInteger(fence.generation) || fence.generation < 1) {
      return { allowed: false, reason: 'MISSION_AGENT_RUN_FENCE_INVALID' };
    }
    try {
      await runLeaseStore.assertFence({ ...fence, now: now() });
    } catch {
      return { allowed: false, reason: 'MISSION_AGENT_RUN_FENCE_REJECTED' };
    }
    return { allowed: true, mission, task };
  }

  async function authorizeSend(input) {
    const sender = await resolveActiveTask(input, input.fromAgentId);
    if (!sender.allowed) return sender;
    if (input.toAgentId !== '*') {
      const recipientAssigned = sender.mission.compiledPlan.tasks.some(task => task.worker?.id === input.toAgentId);
      if (!recipientAssigned) return { allowed: false, reason: 'MISSION_AGENT_RECIPIENT_NOT_ASSIGNED' };
    }
    return { allowed: true };
  }

  async function authorizeRead(input) {
    const reader = await resolveActiveTask(input, input.agentId);
    return reader.allowed ? { allowed: true } : reader;
  }

  return Object.freeze({ authorizeSend, authorizeRead });
}
