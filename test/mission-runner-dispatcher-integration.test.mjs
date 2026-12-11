import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const capabilityProfiles = [{
  id: 'repository.inspect', version: '1',
  permissions: ['repository.read'], maxRisk: 'external'
}];
const runnerBindings = [{
  capabilityId: 'repository.inspect', capabilityVersion: '1',
  id: 'mission-runner-bridge', version: '1',
  permissions: ['repository.read'], maxRisk: 'read', requireApproval: false
}];
const makePlan = (risk = 'read', permissions = ['repository.read']) => compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1',
    missionId: 'runner-mission-1',
    projectId: 'runner-project-1',
    maxParallelism: 1,
    tasks: [{
      id: 'inspect-repository',
      goal: 'Inspect the pinned repository snapshot',
      capability: { id: 'repository.inspect', version: '1' },
      risk, permissions, dependsOn: [],
      context: { instructions: 'Inspect only; do not modify files.' },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles
});
const allow = async () => ({ allowed: true, approved: true });
const verify = async ({ resultDigest }) => ({
  status: 'passed', resultDigest,
  verifier: 'independent-test-verifier',
  evaluatorDigest: 'e'.repeat(64)
});

test('runtime routes an exact operator-bound Mission capability to Runner and retains the claim as deferred', async () => {
  const calls = [];
  const runnerExecutor = async input => {
    calls.push(input);
    return { deferred: true, runnerJobId: 'a'.repeat(32), leaseMs: 60_000 };
  };
  const runtime = createNyaNinjaRuntime({
    runId: 'mission-runner-dispatch-test',
    missionTaskStore: createMemoryMissionTaskStore(),
    authorizeMissionTask: allow,
    verifyMissionTask: verify,
    missionRunnerExecutor: runnerExecutor,
    missionRunnerBindings: runnerBindings
  });
  const events = [];
  const result = await runtime.runMissionTaskGraph({
    compiledPlan: makePlan(),
    onEvent: event => events.push(event)
  });

  assert.equal(result.status, 'in_progress');
  assert.equal(result.taskStates['inspect-repository'].status, 'running');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].task.id, 'inspect-repository');
  assert.equal(calls[0].runnerBinding.id, 'mission-runner-bridge');
  assert.equal(calls[0].recoveryEnvelope.executionBinding.kind, 'runner-bridge');
  assert.equal(calls[0].recoveryEnvelope.executionBinding.id, 'mission-runner-bridge');
  assert.equal(calls[0].recoveryEnvelope.executionBinding.version, '1');
  assert.equal(calls[0].idempotencyKey, calls[0].recoveryEnvelope.idempotencyKey);
  const deferredEvent = events.find(event => event.type === 'mission.task_deferred');
  assert.ok(deferredEvent);
  assert.equal(deferredEvent.runnerJobId, 'a'.repeat(32));
  assert.equal(typeof deferredEvent.claimId, 'string');
  const deferredReceipt = runtime.journal.entries.find(entry => entry.name === 'mission.task_deferred');
  assert.ok(deferredReceipt);
  assert.equal(deferredReceipt.input.runnerJobId, 'a'.repeat(32));
  assert.equal(deferredReceipt.input.claimId, deferredEvent.claimId);
  assert.equal(deferredReceipt.output.runnerJobId, 'a'.repeat(32));
  assert.equal(await runtime.journal.verify(), true);
});

test('Runner binding rejects risk and permission escalation before invoking the executor', async () => {
  let invoked = false;
  const runtime = createNyaNinjaRuntime({
    runId: 'mission-runner-policy-test',
    missionTaskStore: createMemoryMissionTaskStore(),
    authorizeMissionTask: allow,
    verifyMissionTask: verify,
    missionRunnerExecutor: async () => { invoked = true; return { deferred: true, runnerJobId: 'b'.repeat(32) }; },
    missionRunnerBindings: runnerBindings
  });
  const result = await runtime.runMissionTaskGraph({
    compiledPlan: makePlan('external', ['repository.read'])
  });
  assert.equal(invoked, false);
  assert.notEqual(result.status, 'completed');
  assert.equal(result.taskStates['inspect-repository']?.status, 'blocked');
});
