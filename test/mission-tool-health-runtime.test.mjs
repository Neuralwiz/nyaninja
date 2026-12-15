import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const capabilityProfiles = [{ id: 'research', version: '1', permissions: ['web.read'], maxRisk: 'read' }];
const bindings = [{
  capabilityId: 'research', capabilityVersion: '1',
  toolName: 'primary_read', toolVersion: '1.0.0',
  fallbacks: [{ toolName: 'backup_read', toolVersion: '1.0.0' }],
  permissions: ['web.read'], toolCapabilities: ['web.read']
}];
const plan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-health', projectId: 'project-health',
    maxParallelism: 1,
    tasks: [{
      id: 'inspect', goal: 'Read the requested status',
      capability: { id: 'research', version: '1' }, risk: 'read',
      permissions: ['web.read'], dependsOn: [],
      context: { toolArguments: { query: 'status' } },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles
});
const allow = async () => ({ allowed: true, approved: true });
const verify = async ({ resultDigest }) => ({ status: 'passed', resultDigest, verifier: 'health-runtime-test' });

function createRegistry(calls) {
  const registry = new ToolRegistry();
  for (const name of ['primary_read', 'backup_read']) registry.register({
    name, version: '1.0.0', description: 'Read-only provider',
    risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
    approvalPolicy: 'never', idempotency: 'required', concurrency: 'serial',
    inputSchema: {
      type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 40 } },
      required: ['query'], additionalProperties: false
    },
    execute: async ({ query }) => {
      calls.push(name);
      return { answer: name + ':' + query };
    }
  });
  return registry;
}

test('Mission live health snapshot selects a healthy pinned fallback and journals the decision before execution', async () => {
  const calls = [];
  const registry = createRegistry(calls);
  const app = createNyaNinjaRuntime({
    runId: 'mission-health-runtime-test',
    missionTaskStore: createMemoryMissionTaskStore(),
    authorizeMissionTask: allow,
    verifyMissionTask: verify,
    missionToolHealthProbes: {
      primary_read: {
        version: '1.0.0', sideEffectFree: true,
        probe: async () => ({ status: 'unavailable' })
      },
      backup_read: {
        version: '1.0.0', sideEffectFree: true,
        probe: async () => ({ status: 'available' })
      }
    }
  });

  const result = await app.runMissionTaskGraph({
    compiledPlan: plan, toolRegistry: registry, missionToolBindings: bindings,
    probeToolHealth: true
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(calls, ['backup_read']);
  assert.equal(registry.get('primary_read').availability, true, 'health must not mutate shared registry');
  const snapshot = app.journal.entries.find(entry => entry.name === 'mission.tool_health_snapshot');
  const selected = app.journal.entries.find(entry => entry.name === 'mission.tool_provider_selected');
  assert.ok(snapshot);
  assert.ok(selected);
  assert.equal(snapshot.output.availableCount, 1);
  assert.equal(snapshot.output.unavailableCount, 1);
  assert.equal(selected.output.toolName, 'backup_read');
  assert.match(snapshot.output.digest, /^[a-f0-9]{64}$/);
  assert.ok(snapshot.seq < selected.seq, 'health evidence must precede provider selection');
});

test('Mission health mode fails closed when any configured provider has no trusted probe', async () => {
  const calls = [];
  const registry = createRegistry(calls);
  const app = createNyaNinjaRuntime({
    runId: 'mission-health-unknown-test',
    missionTaskStore: createMemoryMissionTaskStore(),
    authorizeMissionTask: allow,
    verifyMissionTask: verify,
    missionToolHealthProbes: {}
  });
  const result = await app.runMissionTaskGraph({
    compiledPlan: plan, toolRegistry: registry, missionToolBindings: bindings,
    probeToolHealth: true
  });
  assert.equal(result.status, 'blocked');
  assert.equal(calls.length, 0);
  const snapshot = app.journal.entries.find(entry => entry.name === 'mission.tool_health_snapshot');
  assert.equal(snapshot.output.unknownCount, 2);
});
