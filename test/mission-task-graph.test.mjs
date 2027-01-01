import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan, deriveTaskReadiness, selectReadyTasks } from '../src/core/mission-task-graph.mjs';

const profiles = [
  { id: 'research', version: '1.0.0', permissions: ['web.read'], maxRisk: 'read' },
  { id: 'code', version: '1.0.0', permissions: ['workspace.write', 'tests.run'], maxRisk: 'write' },
  { id: 'publisher', version: '1.0.0', permissions: ['deploy'], maxRisk: 'external' }
];
const task = (id, extra = {}) => ({
  id, goal: 'Complete ' + id, capability: { id: 'research', version: '1.0.0' },
  risk: 'read', permissions: ['web.read'], dependsOn: [], context: { scope: 'bounded' },
  resultSchema: 'nyaninja/specialist-result/v1', ...extra
});
const plan = (tasks, extra = {}) => ({
  schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
  maxParallelism: 3, tasks, ...extra
});
const compile = value => compileMissionPlan({ plan: value, capabilityProfiles: profiles });

test('compiles a stable DAG and hashes its normalized meaning', () => {
  const a = compile(plan([task('writer', { dependsOn: ['researcher'] }), task('researcher')]));
  const b = compile(plan([task('researcher'), task('writer', { dependsOn: ['researcher'] })]));
  assert.deepEqual(a.topologicalOrder, ['researcher', 'writer']);
  assert.equal(a.planDigest, b.planDigest);
});

test('rejects duplicate, unknown and cyclic dependencies', () => {
  assert.throws(() => compile(plan([task('same'), task('same')])), /MISSION_TASK_DUPLICATE/);
  assert.throws(() => compile(plan([task('one', { dependsOn: ['missing'] })])), /MISSION_TASK_DEPENDENCY_UNKNOWN/);
  assert.throws(() => compile(plan([task('one', { dependsOn: ['two'] }), task('two', { dependsOn: ['one'] })])), /MISSION_TASK_GRAPH_CYCLE/);
});

test('input bindings may read only direct dependencies and cannot target overlapping argument paths', () => {
  const valid = task('consume', { dependsOn: ['inspect'], context: {
    toolArguments: { payload: { source: 'placeholder' } },
    inputBindings: [{ fromTaskId: 'inspect', fromPath: '/summary', toPath: '/payload/source' }]
  } });
  assert.doesNotThrow(() => compile(plan([task('inspect'), valid])));
  assert.throws(() => compile(plan([task('inspect'), task('other'), {
    ...valid, context: { ...valid.context, inputBindings: [{ fromTaskId: 'other', fromPath: '/summary', toPath: '/payload/source' }] }
  }])), /MISSION_TASK_INPUT_BINDING_INVALID/);
  assert.throws(() => compile(plan([task('inspect'), {
    ...valid, context: { ...valid.context, inputBindings: [
      { fromTaskId: 'inspect', fromPath: '/summary', toPath: '/payload' },
      { fromTaskId: 'inspect', fromPath: '/summary', toPath: '/payload/source' }
    ] }
  }])), /MISSION_TASK_INPUT_BINDING_TARGET_OVERLAP/);
  assert.throws(() => compile(plan([task('inspect'), {
    ...valid, context: { ...valid.context, inputBindings: [{ fromTaskId: 'inspect', fromPath: '/__proto__/x', toPath: '/payload/source' }] }
  }])), /MISSION_TASK_INPUT_POINTER_INVALID/);
});

test('rejects unregistered capability versions and permission escalation', () => {
  assert.throws(() => compile(plan([task('one', { capability: { id: 'research', version: '9.0.0' } })])), /MISSION_CAPABILITY_VERSION_NOT_REGISTERED/);
  assert.throws(() => compile(plan([task('one', { permissions: ['workspace.write'] })])), /MISSION_TASK_PERMISSION_ESCALATION/);
});

test('risk ceiling comes from the registered profile, not the model plan', () => {
  assert.throws(() => compile(plan([task('one', { risk: 'external' })])), /MISSION_TASK_RISK_EXCEEDS_PROFILE/);
});

test('external actions always require approval even when the profile allows them', () => {
  const compiled = compile(plan([task('publish', {
    capability: { id: 'publisher', version: '1.0.0' }, risk: 'external', permissions: ['deploy']
  })]));
  assert.equal(compiled.tasks[0].requiresApproval, true);
});

test('independent tasks can be selected in parallel within the configured cap', () => {
  const compiled = compile(plan([task('a'), task('b'), task('c'), task('d')]));
  assert.deepEqual(selectReadyTasks(compiled), ['a', 'b', 'c']);
  assert.deepEqual(selectReadyTasks(compiled, {}, 2), ['a']);
});

test('dependent work unlocks only after dependency completion and independent verification', () => {
  const compiled = compile(plan([task('build', { dependsOn: ['research'] }), task('research')]));
  assert.deepEqual(selectReadyTasks(compiled), ['research']);
  assert.deepEqual(deriveTaskReadiness(compiled, { research: { status: 'completed' } }).find(item => item.taskId === 'build'),
    { taskId: 'build', status: 'blocked', reason: 'DEPENDENCY_NOT_VERIFIED:research' });
  const result = { finding: 'observed' };
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  assert.deepEqual(selectReadyTasks(compiled, {
    research: { status: 'completed', result, resultDigest, verification: { status: 'passed', resultDigest } }
  }), ['build']);
});

test('failed dependency blocks downstream work without disguising it as complete', () => {
  const compiled = compile(plan([task('deploy', { dependsOn: ['build'] }), task('build')]));
  const readiness = deriveTaskReadiness(compiled, { build: { status: 'failed', reason: 'BUILD_FAILED' } });
  assert.deepEqual(readiness.find(item => item.taskId === 'deploy'),
    { taskId: 'deploy', status: 'blocked', reason: 'DEPENDENCY_FAILED:build' });
});

test('completed but unverified tasks remain explicitly incomplete', () => {
  const compiled = compile(plan([task('a')]));
  assert.equal(deriveTaskReadiness(compiled, { a: { status: 'completed' } })[0].status, 'needs_verification');
});

test('rejects unknown task state keys and excessive plan bounds', () => {
  const compiled = compile(plan([task('a')]));
  assert.throws(() => deriveTaskReadiness(compiled, { rogue: { status: 'completed' } }), /MISSION_TASK_STATE_UNKNOWN/);
  assert.throws(() => compile(plan([task('a')], { maxParallelism: 5 })), /MISSION_PLAN_PARALLELISM_INVALID/);
  assert.throws(() => compile(plan(Array.from({ length: 25 }, (_, i) => task('task-' + i)))), /MISSION_PLAN_TASK_COUNT_INVALID/);
});

test('approval is inherited from the capability profile', () => {
  const strictProfiles = [...profiles, { id: 'guarded', version: '2', permissions: ['account.write'], maxRisk: 'write', approvalRequired: true }];
  const compiled = compileMissionPlan({ plan: plan([task('guarded', {
    capability: { id: 'guarded', version: '2' }, risk: 'write', permissions: ['account.write']
  })]), capabilityProfiles: strictProfiles });
  assert.equal(compiled.tasks[0].requiresApproval, true);
});

test('rejects malformed observed states instead of treating them as pending', () => {
  const compiled = compile(plan([task('a')]));
  assert.throws(() => deriveTaskReadiness(compiled, { a: { status: 'green-ish' } }), /MISSION_TASK_STATE_INVALID/);
  assert.throws(() => deriveTaskReadiness(compiled, { a: { status: 'completed', verification: { status: 'maybe' } } }), /MISSION_TASK_VERIFICATION_STATE_INVALID/);
});

test('failed independent verification blocks dependent tasks', () => {
  const compiled = compile(plan([task('next', { dependsOn: ['first'] }), task('first')]));
  const readiness = deriveTaskReadiness(compiled, {
    first: { status: 'completed', verification: { status: 'failed' } }
  });
  assert.equal(readiness.find(item => item.taskId === 'first').status, 'verification_failed');
  assert.equal(readiness.find(item => item.taskId === 'next').status, 'blocked');
});

test('compiled task context is deeply immutable', () => {
  const compiled = compile(plan([task('a', { context: { nested: { value: 1 } } })]));
  assert.equal(Object.isFrozen(compiled.tasks[0].context.nested), true);
});

test('rejects non-plain task context values', () => {
  const compiledInput = plan([task('a', { context: new Date('2026-01-01T00:00:00.000Z') })]);
  assert.throws(() => compile(compiledInput), /MISSION_TASK_CONTEXT_INVALID/);
});


test('mission plans bind worker assignments to trusted bot profile versions and bounded capabilities', () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1.0.0' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const assigned = task('research', { worker: { id: 'researcher', version: '1.0.0' } });
  const compiled = compileMissionPlan({ plan: plan([assigned]), capabilityProfiles: profiles, botProfiles });
  assert.deepEqual(compiled.tasks[0].worker, { id: 'researcher', version: '1.0.0' });
  assert.equal(Object.isFrozen(compiled.tasks[0].worker), true);
  assert.match(compiled.planDigest, /^[a-f0-9]{64}$/);
  assert.throws(() => compileMissionPlan({ plan: plan([assigned]), capabilityProfiles: profiles }), /MISSION_BOT_PROFILE_NOT_REGISTERED/);
  assert.throws(() => compileMissionPlan({
    plan: plan([task('research', { worker: { id: 'researcher', version: '9.0.0' } })]),
    capabilityProfiles: profiles, botProfiles
  }), /MISSION_BOT_PROFILE_NOT_REGISTERED/);
  assert.throws(() => compileMissionPlan({
    plan: plan([task('research', { worker: { id: 'researcher', version: '1.0.0' }, risk: 'write' })]),
    capabilityProfiles: profiles, botProfiles
  }), /MISSION_TASK_RISK_EXCEEDS_PROFILE/);
  const writeCapability = { id: 'builder-cap', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write' };
  const readOnlyBot = {
    ...botProfiles[0], id: 'read-only-builder',
    capabilities: [{ id: 'builder-cap', version: '1.0.0' }],
    permissions: ['workspace.write'], maxRisk: 'read'
  };
  assert.throws(() => compileMissionPlan({
    plan: plan([task('write', {
      capability: { id: 'builder-cap', version: '1.0.0' },
      risk: 'write', permissions: ['workspace.write'],
      worker: { id: 'read-only-builder', version: '1.0.0' }
    })]),
    capabilityProfiles: [...profiles, writeCapability], botProfiles: [readOnlyBot]
  }), /MISSION_BOT_RISK_EXCEEDS_PROFILE/);
});

test('an unbound or corrupted verified result cannot unlock even a dependency without input bindings', () => {
  const compiled = compile(plan([task('build', { dependsOn: ['research'] }), task('research')]));
  const result = { finding: 'observed' };
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  const valid = { status: 'completed', result, resultDigest, verification: { status: 'passed', resultDigest } };
  for (const state of [
    { status: 'completed', verification: { status: 'passed' } },
    { ...valid, result: { finding: 'changed' } },
    { ...valid, verification: { status: 'passed', resultDigest: 'f'.repeat(64) } }
  ]) {
    const readiness = deriveTaskReadiness(compiled, { research: state });
    assert.equal(readiness.find(row => row.taskId === 'research').status, 'needs_verification');
    assert.equal(readiness.find(row => row.taskId === 'build').status, 'blocked');
    assert.deepEqual(selectReadyTasks(compiled, { research: state }), []);
  }
});


test('stale ancestor evidence blocks downstream dispatch without reopening settled tasks', () => {
  const compiled = compile(plan([task('a'), task('b', { dependsOn: ['a'] }), task('c', { dependsOn: ['b'] }), task('d', { dependsOn: ['c'] }), task('independent')]));
  const result = { summary: 'verified' };
  const resultDigest = createHash('sha256').update(canonicalJson(result)).digest('hex');
  const settled = { status: 'completed', result, resultDigest, verification: { status: 'passed', resultDigest } };
  const states = { a: { ...settled, verification: { status: 'not_run' } }, b: settled, c: settled };
  const readiness = Object.fromEntries(deriveTaskReadiness(compiled, states).map(row => [row.taskId, row]));
  assert.equal(readiness.b.status, 'needs_verification');
  assert.equal(readiness.c.status, 'needs_verification');
  assert.equal(readiness.d.status, 'blocked');
  assert.deepEqual(selectReadyTasks(compiled, states), ['independent']);
  assert.equal(states.b.status, 'completed');
  assert.equal(states.c.status, 'completed');
  assert.equal(deriveTaskReadiness(compiled, { ...states, a: settled }).find(row => row.taskId === 'd').status, 'ready');
});
