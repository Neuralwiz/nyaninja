import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { compileWorldCohort, verifyWorldCohort } from '../src/core/world-cohort.mjs';

const profiles = [{ id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' }];
const task = id => ({
  id, goal: 'Explore ' + id, capability: { id: 'research', version: '1.0.0' },
  risk: 'read', permissions: ['web.read'], dependsOn: [],
  context: { scope: 'bounded' }, resultSchema: 'nyaninja/world-result/v1'
});
const compile = tasks => compileMissionPlan({
  plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 3, tasks },
  capabilityProfiles: profiles
});
const digest = char => char.repeat(64);
const worlds = [
  { id: 'world_alpha', hypothesis: 'Explore strategy alpha.', strategyDigest: digest('a'), taskIds: ['alpha'] },
  { id: 'world_beta', hypothesis: 'Explore strategy beta.', strategyDigest: digest('b'), taskIds: ['beta'] }
];

test('binds distinct alternative worlds to one existing Mission with isolated task snapshots', () => {
  const plan = compile([task('alpha'), task('beta')]);
  const cohort = compileWorldCohort({ compiledPlan: plan, worlds });
  assert.equal(cohort.missionId, 'mission-1');
  assert.equal(cohort.planDigest, plan.planDigest);
  assert.equal(cohort.workspaceMode, 'read_only_mission_tasks');
  assert.equal(cohort.worlds.length, 2);
  assert.equal(cohort.boundary.executionAuthority, 'none');
  assert.equal(verifyWorldCohort(cohort, { compiledPlan: plan }), true);
});

test('rejects shared task assignment and incomplete world coverage', () => {
  const plan = compile([task('alpha'), task('beta')]);
  assert.throws(() => compileWorldCohort({ compiledPlan: plan, worlds: [
    worlds[0], { ...worlds[1], taskIds: ['alpha', 'beta'] }
  ] }), /WORLD_COHORT_TASK_ASSIGNED_TWICE/);
  assert.throws(() => compileWorldCohort({ compiledPlan: plan, worlds: [
    { ...worlds[0], taskIds: ['alpha'] }, { ...worlds[1], taskIds: ['alpha'] }
  ] }), /WORLD_COHORT_TASK_ASSIGNED_TWICE/);
});

test('rejects cross-world dependencies to preserve independent hypotheses', () => {
  const plan = compile([task('alpha'), { ...task('beta'), dependsOn: ['alpha'] }]);
  assert.throws(() => compileWorldCohort({ compiledPlan: plan, worlds }), /WORLD_COHORT_CROSS_WORLD_DEPENDENCY/);
});

test('rejects duplicate strategies and tampered cohort digests', () => {
  const plan = compile([task('alpha'), task('beta')]);
  assert.throws(() => compileWorldCohort({ compiledPlan: plan, worlds: [
    worlds[0], { ...worlds[1], strategyDigest: digest('a') }
  ] }), /WORLD_COHORT_STRATEGY_NOT_DISTINCT/);
  const cohort = compileWorldCohort({ compiledPlan: plan, worlds });
  assert.equal(verifyWorldCohort({ ...cohort, worlds: [{ ...cohort.worlds[0], hypothesis: 'tampered' }, cohort.worlds[1]] }, { compiledPlan: plan }), false);
  assert.equal(verifyWorldCohort(cohort, { compiledPlan: compile([task('alpha'), task('beta')]) }), true);
});

test('requires complete task coverage and rejects altered safety boundaries', () => {
  const largerPlan = compile([task('alpha'), task('beta'), task('gamma')]);
  assert.throws(() => compileWorldCohort({ compiledPlan: largerPlan, worlds }), /WORLD_COHORT_TASK_COVERAGE_INCOMPLETE/);
  const plan = compile([task('alpha'), task('beta')]);
  const cohort = compileWorldCohort({ compiledPlan: plan, worlds });
  assert.equal(verifyWorldCohort({ ...cohort, boundary: { ...cohort.boundary, independentVerificationRequired: false } }, { compiledPlan: plan }), false);
});

test('refuses writable competing worlds until cohort-level promotion is implemented', () => {
  const writable = { ...task('beta'), capability: { id: 'writer', version: '1.0.0' }, risk: 'write', permissions: ['workspace.write'] };
  const plan = compileMissionPlan({
    plan: { schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 3, tasks: [task('alpha'), writable] },
    capabilityProfiles: [...profiles, { id: 'writer', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write' }]
  });
  assert.throws(() => compileWorldCohort({ compiledPlan: plan, worlds }), /WORLD_COHORT_REQUIRES_READ_ONLY_TASKS/);
});
