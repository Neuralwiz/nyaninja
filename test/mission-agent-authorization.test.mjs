import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionAgentAuthorization } from '../src/core/mission-agent-authorization.mjs';

const projectId = 'b'.repeat(32);
const missionId = 'mission-123';
const planDigest = 'a'.repeat(64);
const fence = { missionId, runId: 'run-123', attemptId: 'attempt-123', generation: 7 };
const compiledPlan = {
  missionId, projectId, planDigest,
  tasks: [
    { id: 'architect_task', worker: { id: 'architect', version: '1' } },
    { id: 'developer_task', worker: { id: 'developer', version: '1' } }
  ]
};

function setup(overrides = {}) {
  let currentBotProfileDigest = 'c'.repeat(64);
  const mission = {
    projectId, missionId, state: 'executing', planDigest, compiledPlan,
    botProfileDigest: 'c'.repeat(64)
  };
  const taskStates = {
    architect_task: { status: 'running', claimId: 'claim-architect', leaseExpiresAt: '2026-12-15T13:30:00.000Z' },
    developer_task: { status: 'running', claimId: 'claim-developer', leaseExpiresAt: '2026-12-15T13:30:00.000Z' }
  };
  const adapters = {
    missionStore: {
      async getMission() { return mission; },
      async getBotProfile({ id }) { return { id, version: '1', status: 'active' }; },
      getCurrentProfileDigests() { return { botProfileDigest: currentBotProfileDigest }; }
    },
    taskStore: { async getTaskStates() { return taskStates; } },
    runLeaseStore: { async assertFence(input) {
      if (input.generation !== fence.generation || input.runId !== fence.runId ||
          input.attemptId !== fence.attemptId) throw new Error('MISSION_RUN_FENCE_REJECTED');
      return { valid: true };
    } },
    now: () => Date.parse('2026-12-15T13:00:00.000Z'),
    ...overrides
  };
  return {
    mission, taskStates,
    setCurrentBotProfileDigest(value) { currentBotProfileDigest = value; },
    auth: createMissionAgentAuthorization({ projectId, ...adapters })
  };
}

const base = overrides => ({
  projectId, missionId, planDigest, taskId: 'architect_task',
  claimId: 'claim-architect', missionFence: fence,
  fromAgentId: 'architect', toAgentId: 'developer', type: 'agent.finding',
  ...overrides
});

test('authorization requires a plan-assigned worker with the current live task claim and run generation', async () => {
  const { auth } = setup();
  assert.deepEqual(await auth.authorizeSend(base({})), { allowed: true });
  assert.equal((await auth.authorizeSend(base({ fromAgentId: 'intruder' }))).reason,
    'MISSION_AGENT_TASK_ASSIGNMENT_MISMATCH');
  assert.equal((await auth.authorizeSend(base({ claimId: 'stale-claim' }))).reason,
    'MISSION_AGENT_TASK_CLAIM_INACTIVE');
  assert.equal((await auth.authorizeSend(base({ missionFence: { ...fence, generation: 6 } }))).reason,
    'MISSION_AGENT_RUN_FENCE_REJECTED');
});

test('authorization rejects stale plans, retired profile bindings and unassigned recipients', async () => {
  const { auth, mission, setCurrentBotProfileDigest } = setup();
  assert.equal((await auth.authorizeSend(base({ toAgentId: 'outsider' }))).reason,
    'MISSION_AGENT_RECIPIENT_NOT_ASSIGNED');
  mission.planDigest = 'd'.repeat(64);
  assert.equal((await auth.authorizeSend(base({}))).reason, 'MISSION_AGENT_PLAN_NOT_ACTIVE');
  mission.planDigest = planDigest;
  setCurrentBotProfileDigest('e'.repeat(64));
  assert.equal((await auth.authorizeSend(base({}))).reason, 'MISSION_AGENT_PROFILE_DIGEST_STALE');
});

test('read authorization is tied to the reader assigned task and active claim', async () => {
  const { auth } = setup();
  assert.deepEqual(await auth.authorizeRead({
    projectId, missionId, planDigest, taskId: 'developer_task',
    claimId: 'claim-developer', missionFence: fence, agentId: 'developer'
  }), { allowed: true });
  assert.equal((await auth.authorizeRead({
    projectId, missionId, planDigest, taskId: 'developer_task',
    claimId: 'claim-developer', missionFence: fence, agentId: 'architect'
  })).reason, 'MISSION_AGENT_TASK_ASSIGNMENT_MISMATCH');
});
