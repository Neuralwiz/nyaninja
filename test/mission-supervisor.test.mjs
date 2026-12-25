import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import {
  continuationCheckpointSequence,
  buildMissionContinuationFocus,
  createMissionContinuationCheckpoint,
  decideMissionContinuation
} from '../src/core/mission-supervisor.mjs';

const capabilityProfiles = [
  { id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }
];
const compiledPlan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1',
    projectId: 'project-1',
    missionId: 'mission-1',
    maxParallelism: 2,
    tasks: [
      { id: 'inspect', goal: 'Inspect the project', capability: { id: 'research', version: '1.0.0' },
        risk: 'read', permissions: ['web.read'], dependsOn: [], context: { scope: 'bounded' },
        resultSchema: 'nyaninja/specialist-result/v1' },
      { id: 'summarize', goal: 'Summarize the findings', capability: { id: 'research', version: '1.0.0' },
        risk: 'read', permissions: ['web.read'], dependsOn: ['inspect'], context: { scope: 'bounded' },
        resultSchema: 'nyaninja/specialist-result/v1' }
    ]
  },
  capabilityProfiles
});
const mission = (extra = {}) => ({
  projectId: 'project-1', missionId: 'mission-1',
  state: 'executing', planDigest: compiledPlan.planDigest, compiledPlan, ...extra
});
const authorization = (extra = {}) => ({
  schema: 'nyaninja/mission-autonomous-continuation-authorization/v1',
  enabled: true, missionId: 'mission-1', planDigest: compiledPlan.planDigest,
  expiresAt: 2_000_000_000_000, maxWakeups: 8, usedWakeups: 1,
  maxRunMs: 120_000, maxToolCalls: 30, maxModelCostMicroUsd: 2_000_000,
  ...extra
});
const verified = (result = { ok: true }) => {
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  return { status: 'completed', result, resultDigest, verification: { status: 'passed', resultDigest } };
};
const taskStates = (extra = {}) => ({ ...extra });
const checkpoint = states => createMissionContinuationCheckpoint({
  projectId: 'project-1', missionId: 'mission-1',
  planDigest: compiledPlan.planDigest,
  runId: 'run-1', attemptId: 'attempt-1', generation: 3,
  sequence: 1, taskStates: states
});
const runFence = (extra = {}) => ({
  missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1',
  generation: 3, status: 'completed', ...extra
});
const budget = (extra = {}) => ({
  remainingRunMs: 90_000, remainingToolCalls: 20,
  remainingModelCostMicroUsd: 1_000_000, requiresPaidModel: false, ...extra
});
const decide = (options = {}) => {
  const states = options.taskStates ?? taskStates();
  return decideMissionContinuation({
    mission: options.mission ?? mission(),
    taskStates: states,
    checkpoint: options.checkpoint ?? checkpoint(states),
    authorization: Object.hasOwn(options, 'authorization') ? options.authorization : authorization(),
    approvalPermit: options.approvalPermit ?? null,
    runFence: options.runFence ?? runFence(),
    runnerSettlement: options.runnerSettlement ?? {
      status: 'reconciled', projectId: 'project-1', missionId: 'mission-1',
      planDigest: compiledPlan.planDigest, runId: 'run-1',
      attemptId: 'attempt-1', generation: 3, receiptDigest: 'b'.repeat(64)
    },
    budget: options.budget ?? budget(),
    now: options.now ?? 1_900_000_000_000
  });
};

test('continues only when a verified checkpoint, explicit opt-in, reconciled Runner and live completed fence agree', () => {
  const result = decide();
  assert.equal(result.status, 'continue');
  assert.equal(result.reason, 'READY_TASKS_AVAILABLE');
  assert.deepEqual(result.taskIds, ['inspect']);
  assert.equal(result.generationToSupersede, 3);
});

test('does not continue when autonomous continuation has not been explicitly authorized', () => {
  const result = decide({ authorization: null });
  assert.equal(result.status, 'wait');
  assert.equal(result.reason, 'AUTONOMOUS_CONTINUATION_NOT_AUTHORIZED_OR_BUDGET_EXHAUSTED');
});

test('expired or exhausted continuation authorization fails closed', () => {
  assert.equal(decide({ authorization: authorization({ expiresAt: 1 }) }).status, 'wait');
  assert.equal(decide({ authorization: authorization({ usedWakeups: 8 }) }).status, 'wait');
});

test('approval-required Mission waits for its exact durable owner permit', () => {
  const action = {
    projectId: 'project-1', missionId: 'mission-1',
    planDigest: compiledPlan.planDigest, taskId: 'inspect'
  };
  const actionDigest = createHash('sha256').update(canonicalJson(action)).digest('hex');
  const expiresAt = '2035-01-01T00:00:00.000Z';
  const result = decide({
    mission: mission({ state: 'waiting_for_approval', pendingApproval: {
      planDigest: compiledPlan.planDigest, actionDigest, expiresAt,
      permitId: 'permit-1', taskId: 'inspect'
    } }),
    approvalPermit: {
      status: 'pending', projectId: 'project-1', missionId: 'mission-1',
      ownerId: 'project-1', actionDigest, permitId: 'permit-1', expiresAt, action
    },
    authorization: null, checkpoint: null
  });
  assert.equal(result.status, 'wait');
  assert.equal(result.reason, 'OWNER_APPROVAL_REQUIRED');
  assert.equal(result.permitId, 'permit-1');
});

test('approval state without exact plan-bound permit is blocked', () => {
  const result = decide({
    mission: mission({ state: 'waiting_for_approval', pendingApproval: {
      status: 'pending', planDigest: 'f'.repeat(64), permitId: 'permit-1'
    } })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_APPROVAL_STATE_UNTRUSTED');
});

test('does not dispatch until Runner settlement has been reconciled', () => {
  const result = decide({ runnerSettlement: { status: 'pending' } });
  assert.equal(result.status, 'wait');
  assert.equal(result.reason, 'RUNNER_SETTLEMENT_NOT_RECONCILED');
});

test('Runner settlement must be bound to the exact Mission plan and generation', () => {
  const result = decide({
    runnerSettlement: {
      status: 'reconciled', projectId: 'project-1', missionId: 'mission-1',
      planDigest: compiledPlan.planDigest, runId: 'run-1',
      attemptId: 'attempt-1', generation: 2, receiptDigest: 'b'.repeat(64)
    }
  });
  assert.equal(result.status, 'wait');
  assert.equal(result.reason, 'RUNNER_SETTLEMENT_NOT_RECONCILED');
});

test('missing Runner settlement evidence never defaults to reconciled', () => {
  const states = taskStates();
  const result = decideMissionContinuation({
    mission: mission(), taskStates: states, checkpoint: checkpoint(states),
    authorization: authorization(), runFence: runFence(), budget: budget(),
    now: 1_900_000_000_000
  });
  assert.equal(result.status, 'wait');
  assert.equal(result.reason, 'RUNNER_SETTLEMENT_NOT_RECONCILED');
});

test('rejects a stale, mismatched or corrupted checkpoint', () => {
  const states = taskStates();
  assert.equal(decide({ checkpoint: checkpoint(taskStates({ inspect: { status: 'unknown' } })) }).reason,
    'MISSION_CONTINUATION_CHECKPOINT_UNTRUSTED');
  assert.equal(decide({ checkpoint: { ...checkpoint(states), planDigest: 'f'.repeat(64) } }).status, 'blocked');
});

test('rejects stale or mismatched run generations', () => {
  assert.equal(decide({ runFence: runFence({ status: 'running' }) }).reason,
    'MISSION_CONTINUATION_RUN_FENCE_UNAVAILABLE');
  assert.equal(decide({ runFence: runFence({ generation: 0 }) }).status, 'blocked');
});

test('an interrupted unknown fence can continue only after verified host termination', () => {
  assert.equal(decide({ runFence: runFence({ status: 'unknown' }) }).reason,
    'MISSION_CONTINUATION_RUN_FENCE_UNAVAILABLE');
  assert.equal(decide({ runFence: runFence({ status: 'unknown', interrupted: true }) }).status, 'continue');
});

test('unknown task outcomes are never retried as ready work', () => {
  const states = taskStates({ inspect: { status: 'unknown', reason: 'TOOL_OUTCOME_UNKNOWN' } });
  const result = decide({ taskStates: states });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_TASK_GRAPH_BLOCKED');
  assert.equal(result.taskStatus, 'unknown');
});

test('failed and unverified tasks are routed to block or verification, never dispatch', () => {
  const failed = taskStates({ inspect: { status: 'failed', reason: 'BUILD_FAILED' } });
  assert.equal(decide({ taskStates: failed }).status, 'blocked');
  const unverified = taskStates({ inspect: { status: 'completed' } });
  const result = decide({ taskStates: unverified });
  assert.equal(result.status, 'verify');
  assert.equal(result.taskId, 'inspect');
});

test('all tasks must be independently verified before Mission can complete', () => {
  const states = taskStates({
    inspect: verified(),
    summarize: verified()
  });
  const result = decide({ taskStates: states });
  assert.equal(result.status, 'complete');
  assert.equal(result.reason, 'ALL_MISSION_TASKS_VERIFIED');
  const alreadyDone = decide({
    taskStates: states, authorization: null, checkpoint: null,
    runFence: null, runnerSettlement: null, budget: null
  });
  assert.equal(alreadyDone.status, 'complete');
});

test('runtime budgets cannot exceed the persisted owner authorization ceilings', () => {
  const result = decide({
    budget: budget({ remainingToolCalls: 31 })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_CONTINUATION_BUDGET_EXCEEDS_AUTHORIZATION');
});

test('budget exhaustion stops continuation, while zero paid-model budget can still allow local work', () => {
  const exhausted = decide({ budget: budget({ remainingRunMs: 0 }) });
  assert.equal(exhausted.status, 'stop');
  assert.equal(exhausted.reason, 'MISSION_CONTINUATION_BUDGET_EXHAUSTED');
  const local = decide({ budget: budget({ remainingModelCostMicroUsd: 0, requiresPaidModel: false }) });
  assert.equal(local.status, 'continue');
  const paid = decide({ budget: budget({ remainingModelCostMicroUsd: 0, requiresPaidModel: true }) });
  assert.equal(paid.status, 'stop');
});

test('completed Missions require every task to be independently verified before terminal acceptance', () => {
  const states = taskStates({
    inspect: verified(),
    summarize: verified()
  });
  assert.equal(decide({ mission: mission({ state: 'completed' }), taskStates: states }).reason, 'MISSION_TERMINAL_VERIFIED');
  assert.equal(decide({ mission: mission({ state: 'completed' }) }).reason, 'MISSION_TERMINAL_PROJECTION_MISMATCH');
  assert.equal(decide({ mission: mission({ state: 'cancelled' }) }).reason, 'MISSION_TERMINAL');
});

test('malformed committed plans and unknown task states fail closed', () => {
  assert.throws(() => decide({ mission: mission({ planDigest: 'f'.repeat(64) }) }),
    /MISSION_SUPERVISOR_INPUT_INVALID/);
  const states = taskStates({ rogue: { status: 'completed' } });
  assert.equal(decide({ taskStates: states }).reason, 'MISSION_TASK_STATE_UNTRUSTED');
});

test('inherited task outcomes cannot unlock dependent work or falsely complete a mission', () => {
  const states = Object.create({ inspect: verified() });
  const result = decide({ taskStates: states });
  assert.equal(result.status, 'continue');
  assert.deepEqual(result.taskIds, ['inspect']);
});

test('non-enumerable task outcomes cannot bypass checkpoint evidence', () => {
  const states = Object.defineProperty({}, 'inspect', {
    value: verified(),
    enumerable: false
  });
  const result = decide({ taskStates: states });
  assert.equal(result.status, 'continue');
  assert.deepEqual(result.taskIds, ['inspect']);
});

test('a long mission can checkpoint from its authoritative last sequence even when the event page is full', () => {
  const events = Array.from({ length: 500 }, (_, index) => ({ seq: index + 12 }));
  assert.equal(continuationCheckpointSequence({ lastSeq: 511, events }), 511);
  assert.equal(continuationCheckpointSequence({ lastSeq: 400, events }), null);
  assert.equal(continuationCheckpointSequence({ events: [{ seq: 3 }, { seq: 4 }] }), 4);
  assert.equal(continuationCheckpointSequence({ events }), null);
});

test('expired or malformed owner approval permits cannot keep a mission waiting indefinitely', () => {
  const action = { projectId: 'project-1', missionId: 'mission-1', planDigest: compiledPlan.planDigest, taskId: 'inspect' };
  const actionDigest = createHash('sha256').update(canonicalJson(action)).digest('hex');
  for (const expiresAt of ['2020-01-01T00:00:00.000Z', 'invalid']) {
    const result = decide({ mission: mission({ state: 'waiting_for_approval', pendingApproval: { planDigest: compiledPlan.planDigest, actionDigest, expiresAt, permitId: 'permit-1', taskId: 'inspect' } }), approvalPermit: { status: 'pending', projectId: 'project-1', missionId: 'mission-1', ownerId: 'project-1', actionDigest, permitId: 'permit-1', expiresAt, action } });
    assert.equal(result.status, 'blocked');
    assert.equal(result.reason, 'MISSION_APPROVAL_PERMIT_EXPIRED_OR_INVALID');
  }
});

test('a verification-only frontier stays continuable so the same Mission can re-verify settled Runner work', () => {
  const resultDigest = createHash('sha256').update(canonicalJson({ runnerJobId: 'a'.repeat(32) })).digest('hex');
  const states = taskStates({
    inspect: {
      status: 'completed',
      result: { runnerJobId: 'a'.repeat(32) },
      resultDigest,
      verification: { status: 'not_run', reason: 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION', resultDigest }
    }
  });
  const result = decide({ taskStates: states, checkpoint: checkpoint(states) });
  assert.equal(result.status, 'verify');
  assert.equal(result.reason, 'MISSION_TASK_REQUIRES_VERIFICATION');
  const focus = buildMissionContinuationFocus({ mission: mission(), taskStates: states });
  assert.deepEqual(focus.nextReadyTasks, []);
  assert.deepEqual(focus.needsVerificationTaskIds, ['inspect']);
});

test('continuation focus identifies the next ready goal, not a raw result or a completed task', () => {
  const states = taskStates({ inspect: verified({ secret: 'private raw result' }) });
  const focus = buildMissionContinuationFocus({ mission: mission(), taskStates: states });
  assert.equal(focus.planDigest, compiledPlan.planDigest);
  assert.deepEqual(focus.verifiedTaskIds, ['inspect']);
  assert.deepEqual(focus.nextReadyTasks.map(task => [task.taskId, task.goal, task.dependsOn]), [['summarize', 'Summarize the findings', ['inspect']]]);
  assert.doesNotMatch(JSON.stringify(focus), /private raw result/);
  const beforeVerification = buildMissionContinuationFocus({ mission: mission(), taskStates: { inspect: { status: 'completed' } } });
  assert.deepEqual(beforeVerification.nextReadyTasks, []);
  assert.deepEqual(beforeVerification.needsVerificationTaskIds, ['inspect']);
  assert.throws(() => buildMissionContinuationFocus({ mission: mission({ planDigest: 'f'.repeat(64) }), taskStates: states }), /MISSION_CONTINUATION_FOCUS_INVALID/);
});

test('unbound or changed results cannot make the supervisor falsely complete a mission', () => {
  for (const inspect of [
    { status: 'completed', verification: { status: 'passed' } },
    { ...verified(), result: { ok: false } },
    { ...verified(), verification: { status: 'passed', resultDigest: 'a'.repeat(64) } }
  ]) {
    const states = taskStates({ inspect, summarize: verified() });
    const result = decide({ taskStates: states });
    assert.equal(result.status, 'verify');
    assert.equal(result.taskId, 'inspect');
    assert.equal(decide({ mission: mission({ state: 'completed' }), taskStates: states }).status, 'blocked');
  }
});

test('fresh Operator focus cannot continue around newly running, uncertain, or unverified work', () => {
  const independentPlan = compileMissionPlan({
    plan: { schema: 'nyaninja/mission-plan/v1', projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 2, tasks: compiledPlan.tasks.map(task => ({ ...task, dependsOn: [] })) },
    capabilityProfiles
  });
  const activeMission = mission({ compiledPlan: independentPlan, planDigest: independentPlan.planDigest });
  for (const [inspect, expected] of [
    [{ status: 'unknown', reason: 'AMBIGUOUS' }, 'blocked'],
    [{ status: 'running' }, 'wait'],
    [{ status: 'completed', verification: { status: 'passed' } }, 'verify']
  ]) {
    const focus = buildMissionContinuationFocus({ mission: activeMission, taskStates: { inspect } });
    assert.equal(focus.reality.frontier.status, expected);
    assert.deepEqual(focus.nextReadyTasks, []);
    assert.equal(focus.reality.counts.ready, 1);
    assert.equal(focus.reality.observationRequired, true);
    assert.match(focus.taskStatesDigest, /^[a-f0-9]{64}$/);
  }
  for (const state of ['waiting_for_approval', 'completed', 'cancelled']) {
    const focus = buildMissionContinuationFocus({ mission: { ...activeMission, state }, taskStates: {} });
    assert.deepEqual(focus.nextReadyTasks, []);
  }
});
