import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistryMissionVerifier } from '../src/core/mission-commander-bridge.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

test('Mission verifier idempotency is scoped to the exact task and stable on retry', async () => {
  const registry = new ToolRegistry();
  const contexts = [];
  registry.register({
    name: 'verify_probe',
    version: '2.0.0',
    description: 'Independent read-only verifier',
    risk: 'read',
    capabilities: ['mission.verify'],
    effects: ['verification.read'],
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'object' },
        result: { type: 'object' },
        resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        missionId: { type: 'string' },
        projectId: { type: 'string' },
        planDigest: { type: 'string' }
      },
      required: ['task', 'result', 'resultDigest', 'missionId', 'projectId', 'planDigest'],
      additionalProperties: false
    },
    execute: async (input, context) => {
      contexts.push(context);
      return { status: 'passed', resultDigest: input.resultDigest };
    }
  });

  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: [{
      capabilityId: 'research', capabilityVersion: '1', toolName: 'execute_probe'
    }],
    verifierBindings: [{
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'verify_probe', toolVersion: '2.0.0',
      toolCapabilities: ['mission.verify']
    }]
  });
  const common = {
    result: { answer: 'same output' },
    resultDigest: 'c'.repeat(64),
    missionId: 'mission-1',
    projectId: 'project-1',
    planDigest: 'd'.repeat(64)
  };
  const taskA = { id: 'inspect-a', capability: { id: 'research', version: '1' } };
  const taskB = { id: 'inspect-b', capability: { id: 'research', version: '1' } };

  await verify({ ...common, task: taskA });
  await verify({ ...common, task: taskB });
  await verify({ ...common, task: taskA });

  assert.equal(contexts.length, 3);
  assert.notEqual(contexts[0].idempotencyKey, contexts[1].idempotencyKey);
  assert.equal(contexts[0].idempotencyKey, contexts[2].idempotencyKey);
  assert.match(contexts[0].idempotencyKey, /^verify_[a-f0-9]{40}$/);
});
