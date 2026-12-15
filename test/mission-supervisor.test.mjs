import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { decideMissionContinuation } from '../src/core/mission-supervisor.mjs';

const profiles = [{ id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }];
const task = (id, extra = {}) => ({
  id, goal: 'Complete ' + id, capability: { id: 'research', version: '1.0.0' },
  risk: 'read', permissions: ['web.read'], dependsOn: [], context: { scope: 'bounded' },
  resultSchema: 'nyaninja/specialist-result/v1', ...extra
});
function fixture() {
  const missionId = 'mission-supervisor-test', projectId = 'project-supervisor-test';
  const compiledPlan = compileMissionPlan({ plan: {
    schema: 'nyaninja/mission-plan/v1', missionId, projectId, maxParallelism: 2,
    tasks: [task('inspect'), task('summarize', { dependsOn: ['inspect'] })]
  }, capabilityProfiles: profiles });
  const mission = { missionId, projectId, state: 'executing', planDigest: compiledPlan.planDigest, compiledPlan, pendingApproval: null };
  const lease = { status: 'running', missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 4, leaseExpiresAt: new Date(200_000).toISOString() };
  const expectedFence = { missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 4 };
  return { mission, lease, expectedFence, now: 100_000 };
}

test('dispatches only ready tasks under the exact live generation fence', () => {
  const f = fixture(), result = decideMissionContinuation({ ...f, taskStates: {}, remainingBudgetMs: 30_000 });
  assert.equal(result.action, 'continue');
  assert.deepEqual(result.taskIds, ['inspect']);
  assert.deepEqual(result.fence, f.expectedFence);
  assert.equal(result.planDigest, f.mission.planDigest);
});
test('waits for active workers and never duplicates their tasks', () => {
  const f = fixture(), result = decideMissionContinuation({ ...f, taskStates: { inspect: { status: 'running' } }, remainingBudgetMs: 30_000 });
  assert.equal(result.action, 'wait');
  assert.deepEqual(result.taskIds, ['inspect']);
});
test('verifies completed tasks before releasing dependent work', () => {
  const f = fixture(), result = decideMissionContinuation({ ...f, taskStates: { inspect: { status: 'completed', verification: { status: 'not_run' } } }, remainingBudgetMs: 30_000 });
  assert.equal(result.action, 'verify');
  assert.deepEqual(result.taskIds, ['inspect']);
});
test('never replays ambiguous outcomes', () => {
  const f = fixture(), result = decideMissionContinuation({ ...f, taskStates: { inspect: { status: 'unknown' } }, remainingBudgetMs: 30_000 });
  assert.equal(result.reason, 'AMBIGUOUS_TASK_OUTCOME_NEVER_REPLAY');
});
test('requests a reviewed replan for definitive failures and downstream blocks', () => {
  const f = fixture(), result = decideMissionContinuation({ ...f, taskStates: { inspect: { status: 'failed' } }, remainingBudgetMs: 30_000 });
  assert.equal(result.action, 'replan');
  assert.deepEqual(result.taskIds, ['inspect', 'summarize']);
});
test('waits for owner approval or input', () => {
  const f = fixture();
  assert.equal(decideMissionContinuation({ ...f, mission: { ...f.mission, state: 'waiting_for_approval', pendingApproval: { permitId: 'p' } }, taskStates: {}, remainingBudgetMs: 30_000 }).reason, 'OWNER_APPROVAL_REQUIRED');
  assert.equal(decideMissionContinuation({ ...f, mission: { ...f.mission, state: 'waiting_for_input' }, taskStates: {}, remainingBudgetMs: 30_000 }).reason, 'OWNER_INPUT_REQUIRED');
});
test('rejects stale generations and expired leases', () => {
  const f = fixture();
  assert.equal(decideMissionContinuation({ ...f, expectedFence: { ...f.expectedFence, generation: 3 }, taskStates: {}, remainingBudgetMs: 30_000 }).reason, 'MISSION_RUN_GENERATION_MISMATCH');
  assert.equal(decideMissionContinuation({ ...f, lease: { ...f.lease, leaseExpiresAt: new Date(f.now).toISOString() }, taskStates: {}, remainingBudgetMs: 30_000 }).reason, 'MISSION_RUN_LEASE_NOT_LIVE');
});
test('stops terminal missions and exhausted budgets', () => {
  const f = fixture();
  assert.equal(decideMissionContinuation({ ...f, mission: { ...f.mission, state: 'completed' }, taskStates: {}, remainingBudgetMs: 30_000 }).reason, 'MISSION_TERMINAL');
  assert.equal(decideMissionContinuation({ ...f, taskStates: {}, remainingBudgetMs: 0 }).reason, 'MISSION_BUDGET_EXHAUSTED');
  assert.equal(decideMissionContinuation({ ...f, taskStates: {}, remainingBudgetMs: 30_000, continuationCount: 2, maxContinuations: 2 }).reason, 'MISSION_CONTINUATION_LIMIT_REACHED');
});
test('requests Mission finalization only after all tasks are independently verified', () => {
  const f = fixture(), result = decideMissionContinuation({
    ...f, taskStates: {
      inspect: { status: 'completed', verification: { status: 'passed' } },
      summarize: { status: 'completed', verification: { status: 'passed' } }
    }, remainingBudgetMs: 30_000
  });
  assert.equal(result.action, 'verify');
  assert.equal(result.scope, 'mission');
});
test('rejects a tampered plan and malformed task projections', () => {
  const f = fixture(), tampered = structuredClone(f.mission);
  tampered.compiledPlan.tasks[0].goal = 'mutated';
  assert.equal(decideMissionContinuation({ ...f, mission: tampered, taskStates: {}, remainingBudgetMs: 30_000 }).reason, 'MISSION_PROJECTION_OR_PLAN_INVALID');
  assert.equal(decideMissionContinuation({ ...f, taskStates: { rogue: { status: 'pending' } }, remainingBudgetMs: 30_000 }).reason, 'MISSION_TASK_STATE_INVALID');
});

test('does not replan a dependent task while its predecessor awaits verification', () => {
  const f = fixture(), result = decideMissionContinuation({
    ...f, taskStates: {
      inspect: { status: 'completed', verification: { status: 'not_run' } },
      summarize: { status: 'blocked', reason: 'DEPENDENCY_NOT_VERIFIED:inspect' }
    }, remainingBudgetMs: 30_000
  });
  assert.equal(result.action, 'verify');
  assert.deepEqual(result.taskIds, ['inspect']);
});
test('requests a reviewed replan for a definitive dependency failure', () => {
  const f = fixture(), result = decideMissionContinuation({
    ...f, taskStates: {
      inspect: { status: 'failed', reason: 'EXECUTOR_FAILED' },
      summarize: { status: 'blocked', reason: 'DEPENDENCY_FAILED:inspect' }
    }, remainingBudgetMs: 30_000
  });
  assert.equal(result.action, 'replan');
  assert.deepEqual(result.taskIds, ['inspect', 'summarize']);
});

test('supervisor fills free parallel slots before waiting for active workers', () => {
  const f = fixture();
  const compiledPlan = compileMissionPlan({ plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: f.mission.missionId,
    projectId: f.mission.projectId, maxParallelism: 2,
    tasks: [task('inspect'), task('summarize', { dependsOn: ['inspect'] }), task('independent')]
  }, capabilityProfiles: profiles });
  const mission = { ...f.mission, compiledPlan, planDigest: compiledPlan.planDigest };
  const result = decideMissionContinuation({
    ...f, mission, taskStates: { inspect: { status: 'running' } },
    remainingBudgetMs: 30_000, activeTaskCount: 1, availableParallelism: 2
  });
  assert.equal(result.action, 'continue');
  assert.deepEqual(result.taskIds, ['independent']);
});
test('supervisor waits only when all available parallel slots are occupied', () => {
  const f = fixture();
  const compiledPlan = compileMissionPlan({ plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: f.mission.missionId,
    projectId: f.mission.projectId, maxParallelism: 2,
    tasks: [task('inspect'), task('independent')]
  }, capabilityProfiles: profiles });
  const mission = { ...f.mission, compiledPlan, planDigest: compiledPlan.planDigest };
  const result = decideMissionContinuation({
    ...f, mission,
    taskStates: { inspect: { status: 'running' }, independent: { status: 'pending' } },
    remainingBudgetMs: 30_000, activeTaskCount: 2, availableParallelism: 2
  });
  assert.equal(result.action, 'wait');
  assert.deepEqual(result.taskIds, ['inspect']);
});
