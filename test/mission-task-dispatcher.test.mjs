import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const profile = [{ id: 'research', version: '1', permissions: ['web.read'], maxRisk: 'read' }];
const bindings = [{
  capabilityId: 'research', capabilityVersion: '1',
  toolName: 'read_probe', toolVersion: '1.0.0', permissions: ['web.read'], toolCapabilities: ['web.read']
}];
const makePlan = (context = { toolArguments: { query: 'status' } }, extra = {}) => compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
    maxParallelism: 1,
    tasks: [{
      id: 'inspect', goal: 'Inspect the current state',
      capability: { id: 'research', version: '1' }, risk: 'read',
      permissions: ['web.read'], dependsOn: [], context,
      resultSchema: 'nyaninja/task-result/v1', ...extra
    }]
  },
  capabilityProfiles: profile
});
const allow = async () => ({ allowed: true, approved: true });
const verify = async ({ resultDigest }) => ({ status: 'passed', resultDigest, verifier: 'independent-test-verifier' });
function registry({ risk = 'read', approvalPolicy = 'never', capabilities = ['web.read'], outputSchema = null, execute = async ({ query }) => ({ answer: query }) } = {}) {
  const value = new ToolRegistry();
  value.register({
    name: 'read_probe', version: '1.0.0', description: 'Test read capability',
    risk, approvalPolicy, capabilities, effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 2, maxLength: 40 } },
      required: ['query'], additionalProperties: false
    },
    ...(outputSchema ? { outputSchema } : {}),
    execute
  });
  return value;
}
function runtime(overrides = {}) {
  return createNyaNinjaRuntime({
    runId: 'dispatcher-test-run',
    missionTaskStore: createMemoryMissionTaskStore(),
    authorizeMissionTask: allow,
    verifyMissionTask: verify,
    ...overrides
  });
}

test('runtime dispatches compiled mission tasks through an exact trusted ToolRegistry binding', async () => {
  const calls = [];
  const tools = registry({ execute: async (args, context) => {
    calls.push({ args, context });
    return { answer: 'found:' + args.query };
  } });
  const app = runtime();
  const forwarded = [];
  const result = await app.runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: tools, missionToolBindings: bindings,
    onEvent: event => forwarded.push(event.type)
  });
  assert.equal(result.status, 'completed');
  assert.equal(await app.journal.verify(), true);
  const startedReceipt = app.journal.entries.find(entry => entry.name === 'mission.task_started');
  const completedReceipt = app.journal.entries.find(entry => entry.name === 'mission.task_completed');
  assert.ok(startedReceipt);
  assert.ok(completedReceipt);
  assert.match(startedReceipt.input.correlationId, /^task:[a-f0-9]{48}$/);
  assert.equal(completedReceipt.input.correlationId, startedReceipt.input.correlationId);
  assert.equal(completedReceipt.input.parentReceiptHash, startedReceipt.hash);
  const dna = await app.getMissionDnaSnapshot({ missionId: 'mission-1' });
  const graph = await app.getMissionCausalGraph({ missionId: 'mission-1' });
  assert.equal(dna.chainIntegrity, 'verified');
  assert.equal(graph.schema, 'nyaninja/mission-causal-graph/v1');
  assert.ok(graph.edges.some(edge => edge.relation === 'parent_receipt' &&
    edge.from === startedReceipt.runId + ':' + startedReceipt.seq + ':' + startedReceipt.hash &&
    edge.to === completedReceipt.runId + ':' + completedReceipt.seq + ':' + completedReceipt.hash));
  assert.ok(forwarded.includes('mission.task_started'));
  assert.equal(JSON.stringify(app.journal.entries).includes('toolArguments'), false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { query: 'status' });
  assert.equal(calls[0].context.taskId, 'inspect');
  assert.equal(calls[0].context.agentMessaging, undefined);
  assert.match(calls[0].context.idempotencyKey, /^task_[a-f0-9]{40}$/);
  assert.equal(result.taskStates.inspect.verification.status, 'passed');
});

test('dispatcher injects a verified dependency field before validating downstream tool arguments', async () => {
  const calls = [];
  const tools = registry({ approvalPolicy: 'always', execute: async ({ query }) => { calls.push(query); return { answer: query }; } });
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 1,
      tasks: [
        {
          id: 'inspect', goal: 'Inspect the source', capability: { id: 'research', version: '1' },
          risk: 'read', permissions: ['web.read'], dependsOn: [],
          context: { toolArguments: { query: 'first result' } }, resultSchema: 'nyaninja/task-result/v1'
        },
        {
          id: 'followup', goal: 'Use the inspected result', capability: { id: 'research', version: '1' },
          risk: 'read', permissions: ['web.read'], dependsOn: ['inspect'],
          context: {
            toolArguments: { query: 'placeholder' },
            inputBindings: [{ fromTaskId: 'inspect', fromPath: '/answer', toPath: '/query' }]
          },
          resultSchema: 'nyaninja/task-result/v1'
        }
      ]
    },
    capabilityProfiles: profile
  });
  let authorizedArguments = null;
  let consumedArguments = null;
  const result = await runtime({ authorizeMissionTask: async ({ task }) => {
    if (task.id === 'followup') authorizedArguments = task.context.toolArguments;
    return allow();
  } }).runMissionTaskGraph({
    compiledPlan: compiled, toolRegistry: tools, missionToolBindings: bindings,
    consumeApproval: async ({ task, arguments: args }) => {
      if (task.id === 'followup') consumedArguments = { task: task.context.toolArguments, args };
    }
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(authorizedArguments, { query: 'first result' });
  assert.deepEqual(consumedArguments, { task: { query: 'first result' }, args: { query: 'first result' } });
  assert.deepEqual(calls, ['first result', 'first result']);
  assert.equal(result.taskStates.followup.verification.status, 'passed');
});

test('model-authored context cannot select a tool and invalid arguments are blocked before leasing', async () => {
  let calls = 0;
  const tools = registry({ execute: async ({ query }) => { calls++; return { answer: query }; } });
  const result = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan({ toolName: 'dangerous', toolArguments: { query: 'status' } }),
    toolRegistry: tools, missionToolBindings: bindings
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls, 1);
  const invalid = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan({ toolArguments: { query: 'x', extra: true } }),
    toolRegistry: tools, missionToolBindings: bindings
  });
  assert.equal(invalid.status, 'blocked');
  assert.equal(invalid.reason, 'MISSION_TOOL_ARGUMENTS_INVALID');
  assert.equal(calls, 1);
});

test('dispatcher refuses a tool version or risk that differs from trusted capability binding', async () => {
  const tooPowerful = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: registry({ risk: 'write' }), missionToolBindings: bindings
  });
  assert.equal(tooPowerful.status, 'blocked');
  assert.equal(tooPowerful.reason, 'MISSION_BOUND_TOOL_RISK_EXCEEDS_TASK');
  const staleBinding = [{ ...bindings[0], toolVersion: '0.9.0' }];
  const stale = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: registry(), missionToolBindings: staleBinding
  });
  assert.equal(stale.status, 'blocked');
  assert.equal(stale.reason, 'MISSION_BOUND_TOOL_VERSION_MISMATCH');
});

test('dispatcher verifies the registered tool actually exposes the bound capability', async () => {
  const result = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: registry({ capabilities: ['web.fetch'] }),
    missionToolBindings: bindings
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_TOOL_CAPABILITY_BINDING_MISMATCH');
});

test('dispatcher rejects tools whose full capability set exceeds the approved binding', async () => {
  const result = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan(),
    toolRegistry: registry({ capabilities: ['web.read', 'files.write'] }),
    missionToolBindings: bindings
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_TOOL_CAPABILITY_BINDING_MISMATCH');
});

test('dispatcher validates tool output against its registered output schema', async () => {
  const tools = registry({
    outputSchema: {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
      additionalProperties: false
    },
    execute: async () => ({ answer: 'ok', leaked: 'unexpected' })
  });
  const result = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: tools, missionToolBindings: bindings
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.taskStates.inspect.status, 'unknown');
  assert.match(result.taskStates.inspect.reason, /TASK_EXECUTION_OUTCOME_UNKNOWN/);
});

test('always-approval tools cannot run without an explicit approval decision', async () => {
  let calls = 0;
  const tools = registry({ approvalPolicy: 'always', execute: async () => { calls++; return { ok: true }; } });
  const result = await runtime({ authorizeMissionTask: async () => ({ allowed: true, approved: false }) })
    .runMissionTaskGraph({ compiledPlan: makePlan(), toolRegistry: tools, missionToolBindings: bindings });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(result.reason, 'OWNER_APPROVAL_REQUIRED');
  assert.equal(calls, 0);
});

test('dispatcher requires an independent verifier and never promotes unverified output', async () => {
  const tools = registry();
  const result = await runtime({ verifyMissionTask: async ({ resultDigest }) => ({
    status: 'not_run', resultDigest, reason: 'VERIFIER_UNAVAILABLE'
  }) }).runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: tools, missionToolBindings: bindings
  });
  assert.equal(result.status, 'needs_verification');
  assert.equal(result.taskStates.inspect.verification.status, 'not_run');
});

test('owner permit is consumed immediately before an approval-gated tool executes', async () => {
  const order = [];
  const tools = registry({ approvalPolicy: 'always', execute: async () => { order.push('execute'); return { ok: true }; } });
  const app = runtime();
  const result = await app.runMissionTaskGraph({
    compiledPlan: makePlan(undefined, { requiresApproval: true }),
    toolRegistry: tools,
    missionToolBindings: bindings,
    consumeApproval: async input => {
      assert.equal(input.task.id, 'inspect');
      assert.equal(input.toolName, 'read_probe');
      order.push('consume');
    }
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(order, ['consume', 'execute']);
});

test('approval-gated tool never executes if permit consumption fails', async () => {
  let calls = 0;
  const tools = registry({ approvalPolicy: 'always', execute: async () => { calls++; return { ok: true }; } });
  const result = await runtime().runMissionTaskGraph({
    compiledPlan: makePlan(undefined, { requiresApproval: true }),
    toolRegistry: tools,
    missionToolBindings: bindings,
    consumeApproval: async () => { throw new Error('OWNER_PERMIT_NOT_APPROVED'); }
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.taskStates.inspect.status, 'failed');
  assert.equal(result.reason, 'OWNER_PERMIT_NOT_APPROVED');
  assert.equal(calls, 0);
});


test('Mission write tools fail closed instead of mutating the shared workspace without isolation', async () => {
  const writeProfile = [{ id: 'implement', version: '1', permissions: ['workspace.write'], maxRisk: 'write' }];
  const writeBindings = [{
    capabilityId: 'implement', capabilityVersion: '1',
    toolName: 'write_probe', toolVersion: '1.0.0',
    permissions: ['workspace.write'], toolCapabilities: ['workspace.write']
  }];
  const writeTools = new ToolRegistry();
  let writes = 0;
  writeTools.register({
    name: 'write_probe', version: '1.0.0', description: 'Workspace write probe',
    risk: 'write', approvalPolicy: 'never', capabilities: ['workspace.write'],
    effects: ['workspace.write'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async () => { writes++; return { changed: true }; }
  });
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-write-1', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'change-file', goal: 'Change one project file',
        capability: { id: 'implement', version: '1' }, risk: 'write',
        permissions: ['workspace.write'], dependsOn: [],
        context: { toolArguments: { path: 'src/app.js' } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: writeProfile
  });
  const result = await runtime().runMissionTaskGraph({
    compiledPlan: compiled, toolRegistry: writeTools, missionToolBindings: writeBindings
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_TASK_WORKSPACE_STORE_REQUIRED');
  assert.equal(result.taskStates['change-file'].status, 'failed');
  assert.equal(result.taskStates['change-file'].reason, 'MISSION_TASK_WORKSPACE_STORE_REQUIRED');
  assert.equal(writes, 0);
});


test('Operator dispatches a task through its exact configured bot profile and exposes the bounded worker identity', async () => {
  const botProfiles = [{
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Collects source-bound facts.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }];
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Inspect the current state',
        capability: { id: 'research', version: '1' }, risk: 'read',
        permissions: ['web.read'], dependsOn: [],
        worker: { id: 'researcher', version: '1.0.0' },
        context: { toolArguments: { query: 'status' } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: profile,
    botProfiles
  });
  const calls = [];
  const app = runtime({ botProfiles });
  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: registry({ execute: async (args, context) => {
      calls.push({ args, context });
      return { answer: args.query };
    } }), missionToolBindings: bindings
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls[0].context.workerProfile.id, 'researcher');
  assert.equal(calls[0].context.workerProfile.version, '1.0.0');
  assert.equal(calls[0].context.workerProfile.role, 'Research specialist');
  assert.equal(calls[0].context.workerProfile.workspaceScope, 'none');
  assert.equal(calls[0].context.workerProfile.independentReviewRequired, true);
  const taskStarted = app.journal.entries.find(entry => entry.name === 'mission.task_started');
  assert.equal(taskStarted.input.workerProfileId, 'researcher');
  assert.equal(taskStarted.input.workerProfileVersion, '1.0.0');
  const missing = await runtime().runMissionTaskGraph({
    compiledPlan, toolRegistry: registry(), missionToolBindings: bindings
  });
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.reason, 'MISSION_BOT_PROFILE_NOT_REGISTERED');
});

test('two configured bots hand off only an independently verified Mission result', async () => {
  const botProfiles = [
    {
      id: 'researcher', version: '1.0.0', role: 'Research specialist',
      description: 'Collects source-bound facts.', mode: 'mission_worker',
      maxRisk: 'read', capabilities: [{ id: 'research', version: '1' }],
      permissions: ['web.read'], workspaceScope: 'none'
    },
    {
      id: 'analyst', version: '1.0.0', role: 'Analysis specialist',
      description: 'Analyzes verified research outputs.', mode: 'mission_worker',
      maxRisk: 'read', capabilities: [{ id: 'analysis', version: '1' }],
      permissions: ['evidence.read'], workspaceScope: 'none'
    }
  ];
  const capabilityProfiles = [
    { id: 'research', version: '1', permissions: ['web.read'], maxRisk: 'read' },
    { id: 'analysis', version: '1', permissions: ['evidence.read'], maxRisk: 'read' }
  ];
  const missionToolBindings = [
    {
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'read_probe', toolVersion: '1.0.0',
      permissions: ['web.read'], toolCapabilities: ['web.read']
    },
    {
      capabilityId: 'analysis', capabilityVersion: '1',
      toolName: 'analysis_probe', toolVersion: '1.0.0',
      permissions: ['evidence.read'], toolCapabilities: ['evidence.read']
    }
  ];
  const tools = new ToolRegistry();
  const calls = [];
  for (const [name, capability] of [['read_probe', 'web.read'], ['analysis_probe', 'evidence.read']]) {
    tools.register({
      name, version: '1.0.0', description: 'Bounded bot handoff test tool',
      risk: 'read', capabilities: [capability], effects: ['network.read'],
      inputSchema: {
        type: 'object', properties: { query: { type: 'string' } },
        required: ['query'], additionalProperties: false
      },
      execute: async (args, context) => {
        calls.push({ name, args, workerProfile: context.workerProfile });
        return { answer: name === 'read_probe' ? 'verified source finding' : 'analysis:' + args.query };
      }
    });
  }
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-handoff', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [
        {
          id: 'research', goal: 'Collect a source-bound finding',
          capability: { id: 'research', version: '1' }, risk: 'read',
          permissions: ['web.read'], dependsOn: [],
          context: { toolArguments: { query: 'source question' } },
          resultSchema: 'nyaninja/task-result/v1',
          worker: { id: 'researcher', version: '1.0.0' }
        },
        {
          id: 'analyze', goal: 'Analyze the verified research finding',
          capability: { id: 'analysis', version: '1' }, risk: 'read',
          permissions: ['evidence.read'], dependsOn: ['research'],
          context: {
            toolArguments: { query: 'untrusted placeholder' },
            inputBindings: [{ fromTaskId: 'research', fromPath: '/answer', toPath: '/query' }]
          },
          resultSchema: 'nyaninja/task-result/v1',
          worker: { id: 'analyst', version: '1.0.0' }
        }
      ]
    },
    capabilityProfiles, botProfiles
  });
  const result = await runtime({ botProfiles }).runMissionTaskGraph({
    compiledPlan, toolRegistry: tools, missionToolBindings
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.taskStates.research.verification.status, 'passed');
  assert.equal(result.taskStates.analyze.verification.status, 'passed');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].workerProfile.id, 'researcher');
  assert.equal(calls[1].workerProfile.id, 'analyst');
  assert.deepEqual(calls[1].args, { query: 'verified source finding' });
});

test('write-capable bots cannot bypass the isolated task-snapshot workspace executor', async () => {
  const botProfiles = [{
    id: 'builder', version: '1.0.0', role: 'Isolated builder',
    description: 'Creates bounded project-local changes.',
    mode: 'mission_worker', maxRisk: 'write',
    capabilities: [{ id: 'project-write', version: '1' }],
    permissions: ['project.write'], workspaceScope: 'task_snapshot'
  }];
  const capabilityProfiles = [{
    id: 'project-write', version: '1', permissions: ['project.write'], maxRisk: 'write'
  }];
  const tools = new ToolRegistry();
  let calls = 0;
  tools.register({
    name: 'write_project', version: '1.0.0', description: 'A non-isolated project write',
    risk: 'write', capabilities: ['project.write'], effects: ['project.write'],
    inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'], additionalProperties: false },
    execute: async () => { calls++; return { changed: true }; }
  });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-write-boundary', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'change', goal: 'Change a project file',
        capability: { id: 'project-write', version: '1' }, risk: 'write',
        permissions: ['project.write'], dependsOn: [],
        context: { toolArguments: { target: 'src/example.mjs' } },
        resultSchema: 'nyaninja/task-result/v1',
        worker: { id: 'builder', version: '1.0.0' }
      }]
    },
    capabilityProfiles, botProfiles
  });
  const result = await runtime({ botProfiles }).runMissionTaskGraph({
    compiledPlan, toolRegistry: tools,
    missionToolBindings: [{
      capabilityId: 'project-write', capabilityVersion: '1',
      toolName: 'write_project', toolVersion: '1.0.0',
      permissions: ['project.write'], toolCapabilities: ['project.write']
    }]
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'MISSION_BOT_WRITE_TOOL_REQUIRES_TASK_SNAPSHOT');
  assert.equal(calls, 0);
});

test('runtime journals adaptive concurrency decisions without exposing task arguments', async () => {
  const app = runtime();
  const result = await app.runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: registry(), missionToolBindings: bindings,
    getConcurrencyBudget: async input => {
      assert.equal(input.planMaxParallelism, 1);
      return { maxParallelism: 4, source: 'runtime-capacity-test' };
    }
  });
  assert.equal(result.status, 'completed');
  const budget = app.journal.entries.find(entry => entry.name === 'mission.concurrency_budget');
  assert.ok(budget);
  assert.equal(budget.input.planMaxParallelism, 1);
  assert.equal(budget.input.effectiveParallelism, 1);
  assert.equal(budget.input.source, 'runtime-capacity-test');
  assert.equal(JSON.stringify(budget).includes('toolArguments'), false);
});


test('project asset deletion dispatches as an asset-domain side effect, not an isolated workspace file edit', async () => {
  const profile = [{
    id: 'project.asset.delete', version: '1',
    permissions: ['workspace.read', 'workspace.delete'], maxRisk: 'write'
  }];
  const binding = [{
    capabilityId: 'project.asset.delete', capabilityVersion: '1',
    toolName: 'project_asset_delete', toolVersion: '1.0.0',
    permissions: ['workspace.read', 'workspace.delete'],
    toolCapabilities: ['workspace.read', 'workspace.delete']
  }];
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-asset-delete',
      projectId: 'project-asset-delete', maxParallelism: 1,
      tasks: [{
        id: 'retire-asset', goal: 'Retire an unused project asset',
        capability: { id: 'project.asset.delete', version: '1' },
        risk: 'write', permissions: ['workspace.read', 'workspace.delete'],
        dependsOn: [], context: { toolArguments: { assetId: 'hero-main', expectedSha256: 'b'.repeat(64) } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: profile
  });
  const calls = [];
  const order = [];
  const tools = new ToolRegistry();
  tools.register({
    name: 'project_asset_delete', version: '1.0.0',
    description: 'Delete an unreferenced project asset',
    risk: 'write', capabilities: ['workspace.read', 'workspace.delete'],
    effects: ['project.asset.delete'],
    inputSchema: {
      type: 'object',
      properties: {
        assetId: { type: 'string' }, expectedSha256: { type: 'string' }
      },
      required: ['assetId', 'expectedSha256'], additionalProperties: false
    },
    execute: async args => { order.push('execute'); calls.push(args); return { status: 'deleted' }; }
  });
  const app = runtime();
  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: tools, missionToolBindings: binding,
    consumeApproval: async input => {
      order.push('approval');
      assert.equal(input.toolName, 'project_asset_delete');
      assert.deepEqual(input.arguments, { assetId: 'hero-main', expectedSha256: 'b'.repeat(64) });
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls.length, 1);
  assert.deepEqual(order, ['approval', 'execute']);
  assert.deepEqual(calls[0], { assetId: 'hero-main', expectedSha256: 'b'.repeat(64) });
});


test('operator-bound Runner capability receives the scheduler claim and Mission fence without local tool execution', async () => {
  const calls = [];
  const runnerExecutor = { executeTask: async input => {
    calls.push(input);
    return { deferred: true, runnerJobId: 'e'.repeat(32), leaseMs: 60_000 };
  } };
  const tools = new ToolRegistry();
  tools.register({
    name: 'workspace_repair', version: '1.0.0', description: 'Bounded workspace repair',
    risk: 'write', capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'], additionalProperties: false },
    execute: async () => { throw new Error('Runner-bound task must not execute locally'); }
  });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-runner-dispatch', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'repair', goal: 'Repair the workspace',
        capability: { id: 'code.repair', version: '1' }, risk: 'write',
        permissions: ['workspace.write'], dependsOn: [],
        context: { toolArguments: { target: 'src/example.mjs' } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: [{ id: 'code.repair', version: '1', permissions: ['workspace.write'], maxRisk: 'write' }]
  });
  const missionFence = { missionId: 'mission-runner-dispatch', runId: 'run-1', attemptId: 'attempt-1', generation: 3 };
  const app = runtime({
    missionRunnerExecutor: runnerExecutor,
    missionRunnerCapabilityBindings: [{ capabilityId: 'code.repair', capabilityVersion: '1' }]
  });
  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: tools,
    missionToolBindings: [{
      capabilityId: 'code.repair', capabilityVersion: '1',
      toolName: 'workspace_repair', toolVersion: '1.0.0',
      permissions: ['workspace.write'], toolCapabilities: ['workspace.write']
    }],
    missionFence
  });
  assert.equal(result.status, 'in_progress');
  assert.equal(result.reason, 'TASKS_OWNED_BY_ACTIVE_WORKER');
  assert.equal(result.taskStates.repair.status, 'running');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].taskId, 'repair');
  assert.equal(calls[0].claimId, result.taskStates.repair.claimId);
  assert.equal(calls[0].idempotencyKey, 'task_' + (await import('node:crypto')).createHash('sha256')
    .update('mission-runner-dispatch:' + compiledPlan.planDigest + ':repair').digest('hex').slice(0, 40));
  assert.deepEqual(calls[0].missionFence, missionFence);
  assert.deepEqual(calls[0].task.context.toolArguments, { target: 'src/example.mjs' });
});

test('Runner capability bindings fail closed when no trusted executor is configured', async () => {
  await assert.rejects(() => runtime({
    missionRunnerCapabilityBindings: [{ capabilityId: 'code.repair', capabilityVersion: '1' }]
  }).runMissionTaskGraph({
    compiledPlan: makePlan(), toolRegistry: registry(), missionToolBindings: bindings
  }), /MISSION_RUNNER_EXECUTOR_REQUIRED/);
});


test('assigned workers receive only a claim- and generation-bound Mission messaging capability', async () => {
  const workerProfile = {
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Shares scoped findings with other Mission workers.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  };
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Inspect and report a finding',
        capability: { id: 'research', version: '1' },
        worker: { id: 'researcher', version: '1.0.0' },
        risk: 'read', permissions: ['web.read'], dependsOn: [],
        context: { toolArguments: { query: 'status' } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: profile, botProfiles: [workerProfile]
  });
  const calls = [];
  const missionAgentMessaging = {
    async send(input) { calls.push({ kind: 'send', input }); return { status: 'sent' }; },
    async list(input) { calls.push({ kind: 'list', input }); return { messages: [], nextCursor: null }; }
  };
  const tools = registry({ execute: async (args, context) => {
    const sent = await context.agentMessaging.send({
      messageId: 'finding-1', toAgentId: 'reviewer', type: 'agent.finding',
      payload: { finding: 'The current claim is fenced.' }
    });
    const inbox = await context.agentMessaging.list({ limit: 10 });
    return { answer: args.query, sent: sent.status, inboxCount: inbox.messages.length };
  } });
  const app = runtime({ botProfiles: [workerProfile], missionAgentMessaging });
  const missionFence = {
    missionId: 'mission-1', runId: 'dispatcher-test-run',
    attemptId: 'attempt-1', generation: 2
  };
  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: tools, missionToolBindings: bindings, missionFence
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].kind, 'send');
  assert.equal(calls[0].input.fromAgentId, 'researcher');
  assert.equal(calls[0].input.taskId, 'inspect');
  assert.equal(typeof calls[0].input.claimId, 'string');
  assert.ok(calls[0].input.claimId.length > 0);
  assert.deepEqual(calls[0].input.missionFence, missionFence);
  assert.equal(calls[1].kind, 'list');
  assert.equal(calls[1].input.agentId, 'researcher');
  assert.equal(calls[1].input.claimId, calls[0].input.claimId);
  assert.deepEqual(calls[1].input.missionFence, missionFence);
});


test('assigned read-only worker runs a bounded specialist model, uses its tool and collaborates through the fenced inbox', async () => {
  const workerProfile = {
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Inspects evidence and shares findings.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  };
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Inspect the current state and report evidence',
        capability: { id: 'research', version: '1' },
        worker: { id: 'researcher', version: '1.0.0' },
        risk: 'read', permissions: ['web.read'], dependsOn: [],
        context: { toolArguments: { query: 'status' } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: profile, botProfiles: [workerProfile]
  });
  const calls = [];
  const missionAgentMessaging = {
    async send(input) { calls.push({ kind: 'send', input }); return { status: 'sent' }; },
    async list(input) { calls.push({ kind: 'list', input }); return { messages: [], nextCursor: null }; }
  };
  const modelCalls = [];
  const missionWorkerModel = {
    async complete({ messages, tools }) {
      modelCalls.push({ messageCount: messages.length, toolNames: tools.map(tool => tool.name) });
      const step = modelCalls.length;
      if (step === 1) return {
        kind: 'tool_calls',
        calls: [{ id: 'inbox-1', name: 'mission_agent_inbox', arguments: { limit: 10 } }]
      };
      if (step === 2) return {
        kind: 'tool_calls',
        calls: [{ id: 'send-1', name: 'mission_agent_send', arguments: {
          messageId: 'finding-1', toAgentId: 'reviewer', type: 'agent.finding',
          payload: { finding: 'The current status is ready for independent review.' }
        } }]
      };
      if (step === 3) return {
        kind: 'tool_calls',
        calls: [{ id: 'read-1', name: 'read_probe', arguments: { query: 'status' } }]
      };
      return { kind: 'final', text: JSON.stringify({ answer: 'found:status' }) };
    }
  };
  const tools = registry({ execute: async ({ query }) => ({ answer: 'found:' + query }) });
  const app = runtime({
    botProfiles: [workerProfile], missionAgentMessaging, missionWorkerModel
  });
  const missionFence = {
    missionId: 'mission-1', runId: 'dispatcher-test-run',
    attemptId: 'attempt-1', generation: 2
  };
  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: tools, missionToolBindings: bindings, missionFence
  });
  assert.equal(result.status, 'completed', JSON.stringify(result.taskStates));
  assert.equal(modelCalls.length, 4);
  assert.ok(modelCalls[0].toolNames.includes('mission_agent_send'));
  assert.ok(modelCalls[0].toolNames.includes('mission_agent_inbox'));
  assert.ok(modelCalls[0].toolNames.includes('read_probe'));
  assert.deepEqual(calls.map(call => call.kind), ['list', 'send']);
  assert.equal(calls[0].input.agentId, 'researcher');
  assert.equal(calls[1].input.fromAgentId, 'researcher');
  assert.equal(calls[1].input.taskId, 'inspect');
  assert.equal(calls[1].input.claimId, calls[0].input.claimId);
  assert.deepEqual(calls[1].input.missionFence, missionFence);
  assert.equal(result.taskStates.inspect.verification.status, 'passed');
});


test('read-only Mission worker invokes its own bounded model loop and must return receipt-backed tool output', async () => {
  const workerProfile = {
    id: 'researcher', version: '1.0.0', role: 'Research specialist',
    description: 'Inspects evidence and shares findings.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  };
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1',
      maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Inspect the current state and report evidence',
        capability: { id: 'research', version: '1' },
        worker: { id: 'researcher', version: '1.0.0' },
        risk: 'read', permissions: ['web.read'], dependsOn: [],
        context: { toolArguments: { query: 'status' } },
        resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: profile, botProfiles: [workerProfile]
  });
  const messages = [];
  const missionAgentMessaging = {
    async send(input) { messages.push({ kind: 'send', input }); return { status: 'sent' }; },
    async list(input) { messages.push({ kind: 'list', input }); return { messages: [], nextCursor: null }; }
  };
  const modelCalls = [];
  const missionWorkerModel = {
    async complete({ messages: history, tools }) {
      modelCalls.push({ messageCount: history.length, toolNames: tools.map(tool => tool.name) });
      if (modelCalls.length === 1) return {
        kind: 'tool_calls',
        calls: [{ id: 'inbox-1', name: 'mission_agent_inbox', arguments: { limit: 10 } }]
      };
      if (modelCalls.length === 2) return {
        kind: 'tool_calls',
        calls: [{ id: 'send-1', name: 'mission_agent_send', arguments: {
          messageId: 'finding-1', toAgentId: 'reviewer', type: 'agent.finding',
          payload: { finding: 'The current status is ready for independent review.' }
        } }]
      };
      if (modelCalls.length === 3) return {
        kind: 'tool_calls',
        calls: [{ id: 'read-1', name: 'read_probe', arguments: { query: 'status' } }]
      };
      return { kind: 'final', text: JSON.stringify({ answer: 'found:status' }) };
    }
  };
  const tools = registry({ execute: async ({ query }) => ({ answer: 'found:' + query }) });
  const app = runtime({
    botProfiles: [workerProfile], missionAgentMessaging, missionWorkerModel
  });
  const missionFence = {
    missionId: 'mission-1', runId: 'dispatcher-test-run',
    attemptId: 'attempt-1', generation: 2
  };
  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: tools, missionToolBindings: bindings, missionFence
  });
  assert.equal(result.status, 'completed', JSON.stringify(result.taskStates));
  assert.equal(modelCalls.length, 4);
  assert.ok(modelCalls[0].toolNames.includes('mission_agent_send'));
  assert.ok(modelCalls[0].toolNames.includes('mission_agent_inbox'));
  assert.ok(modelCalls[0].toolNames.includes('read_probe'));
  assert.deepEqual(messages.map(item => item.kind), ['list', 'send']);
  assert.equal(messages[0].input.agentId, 'researcher');
  assert.equal(messages[1].input.fromAgentId, 'researcher');
  assert.equal(messages[1].input.taskId, 'inspect');
  assert.equal(messages[1].input.claimId, messages[0].input.claimId);
  assert.deepEqual(messages[1].input.missionFence, missionFence);
  assert.equal(result.taskStates.inspect.verification.status, 'passed');
});


test('Mission runs two specialist workers concurrently, exchanges findings, adds a critical reviewer and independently verifies the result', async () => {
  const profiles = ['researcher_a', 'researcher_b', 'reviewer'].map(id => ({
    id, version: '1.0.0',
    role: id === 'reviewer' ? 'Critical reviewer' : 'Research specialist',
    description: 'Mission-scoped read-only specialist.',
    mode: 'mission_worker', maxRisk: 'read',
    capabilities: [{ id: 'research', version: '1' }],
    permissions: ['web.read'], workspaceScope: 'none'
  }));
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-collective-test',
      projectId: 'project-collective-test', maxParallelism: 2,
      tasks: [
        {
          id: 'research_a', goal: 'Collect the first independent finding',
          capability: { id: 'research', version: '1' },
          worker: { id: 'researcher_a', version: '1.0.0' },
          risk: 'read', permissions: ['web.read'], dependsOn: [],
          context: { toolArguments: { query: 'research_a' } },
          resultSchema: 'nyaninja/task-result/v1'
        },
        {
          id: 'research_b', goal: 'Collect the second independent finding',
          capability: { id: 'research', version: '1' },
          worker: { id: 'researcher_b', version: '1.0.0' },
          risk: 'read', permissions: ['web.read'], dependsOn: [],
          context: { toolArguments: { query: 'research_b' } },
          resultSchema: 'nyaninja/task-result/v1'
        },
        {
          id: 'critical_review', goal: 'Challenge both findings and produce a critical review',
          capability: { id: 'research', version: '1' },
          worker: { id: 'reviewer', version: '1.0.0' },
          risk: 'read', permissions: ['web.read'], dependsOn: ['research_a', 'research_b'],
          context: { toolArguments: { query: 'critical_review' } },
          resultSchema: 'nyaninja/task-result/v1'
        }
      ]
    },
    capabilityProfiles: profile, botProfiles: profiles
  });

  const messages = [];
  const inboxReads = [];
  let releaseMessageBarrier;
  const bothResearchMessages = new Promise(resolve => { releaseMessageBarrier = resolve; });
  let releaseExecutionBarrier;
  const bothResearchToolsStarted = new Promise(resolve => { releaseExecutionBarrier = resolve; });
  const parallelToolStarts = [];
  const verificationCalls = [];
  const fenceChecks = [];
  const missionAgentMessaging = {
    async send(input) {
      messages.push(structuredClone(input));
      if (messages.filter(message => message.fromAgentId.startsWith('researcher_')).length === 2) {
        releaseMessageBarrier();
      }
      return { status: 'sent', messageId: input.messageId };
    },
    async list(input) {
      await bothResearchMessages;
      const visibleMessages = messages.filter(message =>
        message.fromAgentId !== input.agentId &&
        (message.toAgentId === '*' || message.toAgentId === input.agentId)
      );
      inboxReads.push({ agentId: input.agentId, messages: structuredClone(visibleMessages) });
      return { messages: visibleMessages, nextCursor: null };
    }
  };

  const modelSteps = new Map();
  const missionWorkerModel = {
    async complete({ runId }) {
      const match = runId.match(/:worker:(research_a|research_b|critical_review):/);
      assert.ok(match, 'worker model invocation must be tied to a concrete Mission task');
      const taskId = match[1];
      const step = (modelSteps.get(taskId) ?? 0) + 1;
      modelSteps.set(taskId, step);
      if (taskId === 'critical_review') {
        if (step === 1) return {
          kind: 'tool_calls',
          calls: [{ id: 'review-inbox', name: 'mission_agent_inbox', arguments: { limit: 20 } }]
        };
        if (step === 2) return {
          kind: 'tool_calls',
          calls: [{ id: 'review-challenge', name: 'mission_agent_send', arguments: {
            messageId: 'challenge-critical-review', toAgentId: '*', type: 'agent.challenge',
            payload: { challenge: 'Check whether the two findings rely on independent evidence or the same underlying assumption.' }
          } }]
        };
        if (step === 3) return {
          kind: 'tool_calls',
          calls: [{ id: 'review-send', name: 'mission_agent_send', arguments: {
            messageId: 'review-critical-review', toAgentId: '*', type: 'agent.review',
            payload: { review: 'Both findings were examined; the shared-assumption risk is explicitly recorded.' }
          } }]
        };
      } else {
        if (step === 1) return {
          kind: 'tool_calls',
          calls: [{ id: taskId + '-send', name: 'mission_agent_send', arguments: {
            messageId: 'finding-' + taskId, toAgentId: '*', type: 'agent.finding',
            payload: { finding: 'Evidence collected by ' + taskId }
          } }]
        };
        if (step === 2) return {
          kind: 'tool_calls',
          calls: [{ id: taskId + '-inbox', name: 'mission_agent_inbox', arguments: { limit: 20 } }]
        };
      }
      if (step === (taskId === 'critical_review' ? 4 : 3)) return {
        kind: 'tool_calls',
        calls: [{ id: taskId + '-read', name: 'read_probe', arguments: { query: taskId } }]
      };
      return { kind: 'final', text: JSON.stringify({ answer: 'receipt-backed:' + taskId }) };
    }
  };

  const tools = registry({
    execute: async ({ query }) => {
      if (query === 'research_a' || query === 'research_b') {
        parallelToolStarts.push(query);
        if (parallelToolStarts.length === 2) releaseExecutionBarrier();
        await bothResearchToolsStarted;
      }
      return { answer: 'evidence:' + query };
    }
  });
  const app = runtime({
    botProfiles: profiles,
    missionAgentMessaging,
    missionWorkerModel,
    verifyMissionTask: async input => {
      verificationCalls.push({ taskId: input.task.id, resultDigest: input.resultDigest });
      return { status: 'passed', resultDigest: input.resultDigest, verifier: 'independent-collective-test-verifier' };
    },
    assertMissionRunFence: async fence => { fenceChecks.push(structuredClone(fence)); return true; }
  });
  const missionFence = {
    missionId: 'mission-collective-test', runId: 'collective-run',
    attemptId: 'collective-attempt', generation: 7
  };

  const result = await app.runMissionTaskGraph({
    compiledPlan, toolRegistry: tools, missionToolBindings: bindings, missionFence
  });

  assert.equal(result.status, 'completed', JSON.stringify(result.taskStates));
  assert.deepEqual(new Set(parallelToolStarts), new Set(['research_a', 'research_b']));
  assert.equal(parallelToolStarts.length, 2, 'both independent workers must reach their tool concurrently');
  assert.equal(result.taskStates.research_a.verification.status, 'passed');
  assert.equal(result.taskStates.research_b.verification.status, 'passed');
  assert.equal(result.taskStates.critical_review.verification.status, 'passed');
  assert.equal(verificationCalls.length, 3);
  assert.equal(new Set(verificationCalls.map(call => call.taskId)).size, 3);
  assert.ok(fenceChecks.length >= 6, 'the coordinator run fence must be rechecked around worker execution');
  assert.ok(fenceChecks.every(fence => fence.generation === missionFence.generation && fence.runId === missionFence.runId));
  assert.ok(messages.some(message => message.fromAgentId === 'researcher_a' && message.type === 'agent.finding'));
  assert.ok(messages.some(message => message.fromAgentId === 'researcher_b' && message.type === 'agent.finding'));
  assert.ok(messages.some(message => message.fromAgentId === 'reviewer' && message.type === 'agent.challenge'));
  assert.ok(messages.some(message => message.fromAgentId === 'reviewer' && message.type === 'agent.review'));
  assert.equal(modelSteps.get('research_a'), 4);
  assert.equal(modelSteps.get('research_b'), 4);
  assert.equal(modelSteps.get('critical_review'), 5);
  const reviewInbox = inboxReads.find(read => read.agentId === 'reviewer');
  assert.ok(reviewInbox, 'reviewer must read the collective inbox before issuing its review');
  assert.deepEqual(new Set(reviewInbox.messages.map(message => message.fromAgentId)), new Set(['researcher_a', 'researcher_b']));
  assert.equal(await app.journal.verify(), true);
});
