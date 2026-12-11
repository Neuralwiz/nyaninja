import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  resolveBotProfile, bindBotMissionTask, createBotMissionDispatcher
} from '../src/core/bot-profile-runtime.mjs';

function fixture() {
  const registry = new ToolRegistry();
  registry.register({
    name: 'research_pages', version: '2.1.0', description: 'Read public research pages',
    risk: 'read', capabilities: ['web.read'], effects: [], approvalPolicy: 'never',
    inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } }, additionalProperties: false },
    execute: async () => ({ summary: 'research result' })
  });
  registry.register({
    name: 'verify_research', version: '1.4.0', description: 'Independently verify research output',
    risk: 'read', capabilities: ['evidence.verify'], effects: [], approvalPolicy: 'never',
    inputSchema: { type: 'object' }, execute: async () => ({ status: 'passed' })
  });
  const capabilityProfiles = [{
    id: 'research', version: '1.2.0', permissions: ['web.read', 'web.search'],
    maxRisk: 'read', approvalRequired: false
  }];
  const toolBindings = [{
    capabilityId: 'research', capabilityVersion: '1.2.0',
    toolName: 'research_pages', toolVersion: '2.1.0',
    permissions: ['web.read'], toolCapabilities: ['web.read']
  }];
  // Tool capabilities are an exact registry contract; use a distinct matching
  // registry capability in the test fixture.
  registry = new ToolRegistry();
  registry.register({
    name: 'research_pages', version: '2.1.0', description: 'Read public research pages',
    risk: 'read', capabilities: ['web.read'], effects: [], approvalPolicy: 'never',
    inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } }, additionalProperties: false },
    execute: async () => ({ summary: 'research result' })
  });
  registry.register({
    name: 'verify_research', version: '1.4.0', description: 'Independently verify research output',
    risk: 'read', capabilities: ['evidence.verify'], effects: [], approvalPolicy: 'never',
    inputSchema: { type: 'object' }, execute: async () => ({ status: 'passed' })
  });
  const verifierBindings = [{
    capabilityId: 'research', capabilityVersion: '1.2.0',
    toolName: 'verify_research', toolVersion: '1.4.0',
    toolCapabilities: ['evidence.verify']
  }];
  const profile = {
    schema: 'nyaninja/bot-profile/v1', id: 'researcher', version: '1.0.0',
    taskTypes: ['research', 'summarize'],
    limits: { maxRunMs: 120000, maxTaskTimeoutMs: 30000, maxParallelism: 2 },
    capabilities: [{
      id: 'research', version: '1.2.0', permissions: ['web.read'], maxRisk: 'read',
      tool: { name: 'research_pages', version: '2.1.0' },
      verifier: { name: 'verify_research', version: '1.4.0' }
    }]
  };
  return { registry, capabilityProfiles, toolBindings, verifierBindings, profile };
}

test('resolves a Bot Profile only against exact trusted capability, tool and verifier versions', () => {
  const input = fixture();
  const bot = resolveBotProfile(input);
  assert.equal(bot.id, 'researcher');
  assert.match(bot.profileDigest, /^[a-f0-9]{64}$/);
  assert.equal(bot.toolBindings[0].toolVersion, '2.1.0');
  assert.equal(bot.verifierBindings[0].toolVersion, '1.4.0');
});

test('rejects stale tools, untrusted capability versions and a non-independent verifier', () => {
  const input = fixture();
  assert.throws(() => resolveBotProfile({
    ...input, toolBindings: input.toolBindings.map(binding => ({ ...binding, toolVersion: '9.9.9' }))
  }), /BOT_PROFILE_TOOL_BINDING_MISMATCH/);
  assert.throws(() => resolveBotProfile({
    ...input, capabilityProfiles: []
  }), /BOT_CAPABILITY_VERSION_NOT_TRUSTED/);
  assert.throws(() => resolveBotProfile({
    ...input, profile: {
      ...input.profile,
      capabilities: input.profile.capabilities.map(capability => ({
        ...capability, verifier: { name: 'research_pages', version: '2.1.0' }
      }))
    },
    verifierBindings: input.verifierBindings.map(binding => ({
      ...binding, toolName: 'research_pages', toolVersion: '2.1.0', toolCapabilities: ['web.read']
    }))
  }), /BOT_PROFILE_VERIFIER_NOT_INDEPENDENT/);
});

test('binds a Mission task to one bot profile and refuses privilege escalation', () => {
  const input = fixture();
  const bot = resolveBotProfile(input);
  const task = bindBotMissionTask({
    bot, taskType: 'research',
    task: {
      id: 'research-task', goal: 'Read and summarize sources',
      capability: { id: 'research', version: '1.2.0' },
      risk: 'read', permissions: ['web.read'], dependsOn: [],
      context: { toolArguments: { query: 'mission architecture' } },
      resultSchema: 'research-summary/v1'
    }
  });
  assert.equal(task.context.botBinding.botId, 'researcher');
  assert.equal(task.context.botBinding.profileDigest, bot.profileDigest);
  assert.throws(() => bindBotMissionTask({
    bot, taskType: 'research',
    task: { ...task, risk: 'write', permissions: ['web.read', 'repo.write'] }
  }), /BOT_TASK_RISK_EXCEEDS_PROFILE|BOT_TASK_PERMISSION_EXCEEDS_PROFILE/);
});

test('Bot Mission dispatcher rejects a task without a valid immutable profile binding', () => {
  const input = fixture();
  const bot = resolveBotProfile(input);
  const dispatcher = createBotMissionDispatcher({
    bots: [bot], registry: input.registry,
    authorizeTask: async () => ({ allowed: true }),
    verifyTask: async () => ({ status: 'passed' })
  });
  assert.throws(() => dispatcher.run({
    compiledPlan: { projectId: 'project', missionId: 'mission', maxParallelism: 1, tasks: [{
      id: 'unbound', capability: { id: 'research', version: '1.2.0' },
      risk: 'read', permissions: [], context: {}
    }] }
  }), /BOT_MISSION_CONTAINS_UNBOUND_TASK/);
});
