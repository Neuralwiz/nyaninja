import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommanderMissionBridge, commitCommanderMissionPlan } from '../src/core/mission-commander-bridge.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const profiles = [{ id: 'research', version: '1', permissions: ['web.read'], maxRisk: 'read' }];
const compiledPlan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1',
    projectId: 'project-1', missionId: 'mission-1', maxParallelism: 1,
    tasks: [{
      id: 'inspect', goal: 'Inspect the current state',
      capability: { id: 'research', version: '1' }, risk: 'read',
      permissions: ['web.read'], dependsOn: [], context: { toolArguments: { query: 'status' } },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles: profiles
});
const registry = new ToolRegistry();
registry.register({
  name: 'read_probe', version: '1.0.0', description: 'Read probe',
  risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
  execute: async ({ query }) => ({ answer: query })
});
const bindings = [{
  capabilityId: 'research', capabilityVersion: '1', toolName: 'read_probe',
  toolVersion: '1.0.0', permissions: ['web.read'], toolCapabilities: ['web.read']
}];
function fixture({ state = 'planned', plan = compiledPlan, result = { status: 'completed' } } = {}) {
  const events = [];
  let mission = {
    projectId: 'project-1', missionId: 'mission-1', state,
    compiledPlan: plan, planDigest: plan?.planDigest
  };
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      events.push(structuredClone(event));
      if (event.type === 'mission.execution_started') mission.state = 'executing';
      if (event.type === 'mission.verification_started') mission.state = 'verifying';
      if (event.type === 'mission.completed') mission.state = 'completed';
      return { created: true };
    }
  };
  const calls = [];
  const runtime = {
    async runMissionTaskGraph(input) {
      calls.push(input);
      return result;
    }
  };
  return { coordinator, runtime, events, calls };
}
const adapters = {
  authorizeTask: async () => ({ allowed: true, approved: true }),
  verifyTask: async () => ({ status: 'passed' })
};

test('Commander executes only the committed Durable Object plan and advances mission lifecycle on verified completion', async () => {
  const f = fixture();
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'completed');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].compiledPlan.planDigest, compiledPlan.planDigest);
  assert.deepEqual(f.events.map(event => event.type), [
    'mission.execution_started', 'mission.verification_started', 'mission.completed'
  ]);
  assert.equal(f.events.at(-1).payload.planDigest, compiledPlan.planDigest);
});

test('Commander never marks a mission complete when task verification is pending', async () => {
  const f = fixture({ result: { status: 'needs_verification', reason: 'VERIFIER_NOT_RUN' } });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'needs_verification');
  assert.deepEqual(f.events.map(event => event.type), ['mission.execution_started']);
});

test('Commander rejects invalid committed plans before invoking the runtime', async () => {
  const f = fixture({ plan: { ...compiledPlan, planDigest: '0'.repeat(64) } });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  await assert.rejects(
    bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' }),
    /COMMANDER_COMMITTED_PLAN_INVALID/
  );
  assert.equal(f.calls.length, 0);
  assert.equal(f.events.length, 0);
});

test('Commander refuses terminal or unplanned mission states without dispatching', async () => {
  const f = fixture({ state: 'waiting_for_approval' });
  const bridge = createCommanderMissionBridge({ ...f, registry, bindings, ...adapters });
  const result = await bridge.executeCommitted({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'COMMANDER_MISSION_STATE_NOT_EXECUTABLE');
  assert.equal(f.calls.length, 0);
});


test('Commander commits the model plan through the authoritative Durable Object compiler', async () => {
  let appended;
  const coordinator = {
    async appendMissionEvent(event) {
      appended = event;
      return {
        created: true,
        mission: {
          state: 'planned',
          planDigest: compiledPlan.planDigest,
          compiledPlan
        }
      };
    }
  };
  const result = await commitCommanderMissionPlan({
    coordinator, projectId: 'project-1', missionId: 'mission-1',
    runId: 'run-1',
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      projectId: 'project-1', missionId: 'mission-1',
      maxParallelism: 1, tasks: [{ id: 'inspect' }]
    }
  });
  assert.equal(appended.type, 'mission.plan_committed');
  assert.equal(appended.actor.kind, 'operator');
  assert.equal(appended.idempotencyKey, 'chat-plan:run-1');
  assert.equal(result.planDigest, compiledPlan.planDigest);
  assert.equal(result.taskCount, 1);
  assert.equal(result.state, 'planned');
});

test('Commander plan commit rejects project or mission identity substitution', async () => {
  let calls = 0;
  await assert.rejects(commitCommanderMissionPlan({
    coordinator: { appendMissionEvent: async () => { calls++; } },
    projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
    plan: { projectId: 'other-project', missionId: 'mission-1' }
  }), /COMMANDER_PLAN_IDENTITY_MISMATCH/);
  assert.equal(calls, 0);
});

