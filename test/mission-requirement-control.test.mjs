import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { readMissionRequirementControl, evaluateMissionExecutionGate } from '../src/core/mission-requirement-control.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const intent = 'Build a web app with a searchable project list.';
const contractBody = {
  schema: 'nyaninja/requirement-contract/v1',
  intent,
  objectives: [{
    id: 'search-projects',
    sourceText: 'searchable project list',
    outcome: 'Search filters the project list',
    importance: 0.9
  }],
  sourceDigest: sha(intent)
};
const contract = {
  ...contractBody,
  digest: sha(JSON.stringify(contractBody))
};
const profiles = [{
  id: 'builder', version: '1', permissions: ['project.read'], maxRisk: 'read'
}];
const compiledPlan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1',
    projectId: 'project-1', missionId: 'mission-1', maxParallelism: 1,
    tasks: [{
      id: 'inspect-search',
      goal: 'Inspect the searchable project list',
      requirementIds: ['search-projects'],
      capability: { id: 'builder', version: '1' },
      risk: 'read', permissions: ['project.read'],
      dependsOn: [], context: {}, resultSchema: 'object'
    }]
  },
  capabilityProfiles: profiles
});

function coordinator({ missionState = 'planned', requirementContract = contract,
  plan = compiledPlan, taskStates = {}, events = [] } = {}) {
  const mission = {
    projectId: 'project-1', missionId: 'mission-1', state: missionState,
    requirementContract, compiledPlan: plan, planDigest: plan?.planDigest
  };
  return {
    async getMission() { return structuredClone(mission); },
    async getMissionTaskStates() { return structuredClone(taskStates); },
    async listMissionEvents() { return structuredClone(events); },
    async listJournalEntries() { return []; }
  };
}

test('reports missing requirement registration before planning', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ requirementContract: null }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.status, 'not_registered');
  assert.equal(result.recommendation, 'register_requirements');
});

test('directs a registered requirement contract toward a mapped committed plan', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ plan: null }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.status, 'plan_missing');
  assert.equal(result.recommendation, 'commit_requirement_mapped_plan');
  assert.equal(result.requirements[0].status, 'not_planned');
});

test('uses durable requirement and task state to select the next execution action', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ missionState: 'planned' }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.status, 'evaluated');
  assert.equal(result.journalIntegrity, 'not_started');
  assert.equal(result.summary.remaining, 1);
  assert.equal(result.requirements[0].status, 'planned');
  assert.equal(result.recommendation, 'execute_committed_mission');
  assert.deepEqual(result.nextTaskIds, ['inspect-search']);
  assert.deepEqual(result.readiness, [{ taskId: 'inspect-search', status: 'ready', reason: null }]);
});

test('preserves the approval pause even before inspecting or dispatching tasks', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({
      missionState: 'waiting_for_approval',
      requirementContract: null
    }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.status, 'waiting_for_approval');
  assert.equal(result.recommendation, 'await_owner_approval');
  assert.equal(result.reason, 'OWNER_APPROVAL_REQUIRED');
});

test('waits for owner input instead of trying to dispatch a waiting Mission', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ missionState: 'waiting_for_input' }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.recommendation, 'await_owner_input');
  assert.equal(result.reason, 'OWNER_INPUT_REQUIRED');
});

test('does not expose dispatchable tasks while a Mission is paused', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ missionState: 'paused' }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.recommendation, 'reconcile_mission_before_execution');
  assert.deepEqual(result.nextTaskIds, []);
});

test('prioritizes paused Mission reconciliation over task-level blocker hints', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({
      missionState: 'paused',
      taskStates: { 'inspect-search': { status: 'blocked', reason: 'OWNER_PAUSED' } }
    }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.recommendation, 'reconcile_mission_before_execution');
  assert.equal(result.reason, 'MISSION_REQUIRES_RECONCILIATION');
  assert.deepEqual(result.nextTaskIds, []);
});

test('routes an interrupted verification transition to reconciliation, not task replay', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ missionState: 'verifying' }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.recommendation, 'reconcile_mission_before_execution');
  assert.equal(result.reason, 'MISSION_REQUIRES_RECONCILIATION');
});

test('does not re-dispatch a task that is already running', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({
      taskStates: { 'inspect-search': { status: 'running' } }
    }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.readiness[0].status, 'running');
  assert.deepEqual(result.nextTaskIds, []);
});

test('exposes only dependency-ready tasks and keeps downstream work waiting', async () => {
  const dependentPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      projectId: 'project-1', missionId: 'mission-1', maxParallelism: 2,
      tasks: [
        {
          id: 'inspect-search', goal: 'Inspect the search implementation',
          requirementIds: ['search-projects'],
          capability: { id: 'builder', version: '1' }, risk: 'read',
          permissions: ['project.read'], dependsOn: [], context: {}, resultSchema: 'object'
        },
        {
          id: 'verify-search', goal: 'Verify the search implementation',
          requirementIds: ['search-projects'],
          capability: { id: 'builder', version: '1' }, risk: 'read',
          permissions: ['project.read'], dependsOn: ['inspect-search'], context: {}, resultSchema: 'object'
        }
      ]
    },
    capabilityProfiles: profiles
  });
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ plan: dependentPlan }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.deepEqual(result.nextTaskIds, ['inspect-search']);
  assert.deepEqual(result.readiness.map(item => item.status), ['ready', 'waiting']);
});

test('fails closed when the Mission event history is truncated', async () => {
  const events = Array.from({ length: 500 }, (_, index) => ({
    type: 'mission.agent_run_started', payload: { runId: 'run-' + index }
  }));
  await assert.rejects(() => readMissionRequirementControl({
    coordinator: coordinator({ events }),
    projectId: 'project-1', missionId: 'mission-1'
  }), /MISSION_REQUIREMENT_CONTROL_EVENT_HISTORY_INCOMPLETE/);
});

test('does not tell the Operator to rerun a terminal Mission when only proof is missing', async () => {
  const result = await readMissionRequirementControl({
    coordinator: coordinator({
      missionState: 'completed',
      taskStates: {
        'inspect-search': {
          status: 'completed',
          result: { artifactDigest: sha('artifact') },
          resultDigest: sha('result'),
          verification: { status: 'passed', evaluatorDigest: sha('evaluator') }
        }
      },
      events: [{ type: 'mission.agent_run_started', payload: { runId: 'run-1' } }]
    }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.requirements[0].status, 'partial');
  assert.equal(result.recommendation, 'inspect_requirement_proof_gap');
  assert.equal(result.reason, 'MISSION_TERMINAL_WITH_UNVERIFIED_REQUIREMENTS');
});


test('execution gate allows only evaluated committed work or durable approval recovery', () => {
  assert.deepEqual(evaluateMissionExecutionGate({
    status: 'evaluated', recommendation: 'execute_committed_mission'
  }), { allowed: true, approvalRecovery: false, reason: null });
  assert.deepEqual(evaluateMissionExecutionGate({
    status: 'waiting_for_approval', recommendation: 'await_owner_approval'
  }), { allowed: true, approvalRecovery: true, reason: 'OWNER_APPROVAL_REQUIRED' });
});

test('execution gate fails closed for unregistered, missing-plan, blocked, reconciliation and completed work', () => {
  for (const control of [
    { status: 'not_registered', recommendation: 'register_requirements', reason: 'OWNER_REQUIREMENT_CONTRACT_NOT_REGISTERED' },
    { status: 'plan_missing', recommendation: 'commit_requirement_mapped_plan', reason: 'MISSION_PLAN_NOT_COMMITTED' },
    { status: 'evaluated', recommendation: 'inspect_blocked_tasks', reason: 'MISSION_TASK_BLOCKED' },
    { status: 'evaluated', recommendation: 'reconcile_mission_before_execution', reason: 'MISSION_REQUIRES_RECONCILIATION' },
    { status: 'evaluated', recommendation: 'no_requirement_work_remaining', reason: 'ALL_REQUIREMENTS_VERIFIED' },
    null
  ]) {
    assert.equal(evaluateMissionExecutionGate(control).allowed, false);
  }
  assert.equal(evaluateMissionExecutionGate({
    status: 'evaluated', recommendation: 'no_requirement_work_remaining', reason: 'ALL_REQUIREMENTS_VERIFIED'
  }).reason, 'ALL_REQUIREMENTS_VERIFIED');
});


test('Mission requirement status carries the authoritative game design into continuation', async () => {
  const gameDesign = {
    genre: 'precision movement platformer',
    genreEvidence: 'platformer',
    certainty: 'explicit',
    coreLoop: 'Chain wall-jumps between moving towers.',
    coreLoopEvidence: 'wall-jumps between moving towers',
    visualDirection: 'Hand-painted stone towers at dusk.',
    constraints: ['No casino imagery'],
    forbiddenPatterns: ['Slot symbols and payout overlays'],
    readiness: 'ready',
    blockingQuestion: null
  };
  const gameContract = { ...contract, schema: 'nyaninja/game-requirement-contract/v1', gameDesign };
  const result = await readMissionRequirementControl({
    coordinator: coordinator({ requirementContract: gameContract, plan: null }),
    projectId: 'project-1', missionId: 'mission-1'
  });
  assert.equal(result.status, 'plan_missing');
  assert.equal(result.gameDesign.genre, 'precision movement platformer');
  assert.deepEqual(result.gameDesign.forbiddenPatterns, ['Slot symbols and payout overlays']);
});
