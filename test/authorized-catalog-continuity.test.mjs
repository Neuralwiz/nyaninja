import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeAdaptiveResourcePlan,
  chatAgentPolicy,
  chatModelForMessage,
  isBoundedSourceInspectRequest,
  isSimpleConversation
} from '../src/runner/chat-policy.mjs';
import { bindScopedToolRegistry, chatCapabilityAllowedForScope } from '../src/runner/chat-capability-scope.mjs';
import { rankMissionTools, focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { exposeToolSchemas } from '../src/core/tool-schema-exposure.mjs';
import {
  composeSourceInspectAllowlist,
  isSourceInspectToolAllowed,
  SOURCE_INSPECT_DENIED_TOOLS
} from '../src/core/source-inspect-allowlist.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { authorizeWrite, WRITE_POLICY_SCHEMA } from '../src/policy/write-scope.mjs';
import { redactSensitiveText } from '../src/core/secret-redaction.mjs';
import { createVerificationReceipt } from '../src/verification/receipt.mjs';
import { validateIsolatedScriptArgs, BLENDER_BRIDGE_OPS } from '../src/core/blender-operations.mjs';
import { assessCreativeVisualsIndependently } from '../src/core/creative-visual-critic.mjs';
import { produceChatAsset } from '../src/core/chat-asset-produce.mjs';
import { createLaboratoryMissionTools } from '../src/runner/mission-laboratory-bindings.mjs';
import {
  DENIED_PROJECT_ACCESS_POLICY,
  projectAllowsResource
} from '../src/runner/project-access-policy.mjs';
import { delegatedGrantChatCapabilities } from '../src/runner/delegated-agent-grant-store.mjs';
import { OWNER_CONNECTION_COORDINATOR } from '../src/runner/owner-connections.mjs';

const AUTHORIZED_CATALOG = [
  'update_plan', 'capability_acquire',
  'workspace_write_file', 'workspace_apply_edits', 'workspace_read_file',
  'terminal_exec', 'project_build',
  'github_inspect_public_source', 'product_source_checkout',
  'chat_asset_compile_graph', 'application_invoke', 'application_discover',
  'laboratory_world', 'mission_commit_plan'
].map(name => ({
  name,
  description: name.replaceAll('_', ' '),
  capabilities: name.startsWith('chat_asset_') || name.startsWith('workspace_write') || name === 'workspace_apply_edits'
    ? ['workspace.write']
    : name.startsWith('application_') || name === 'terminal_exec'
      ? ['process.execute']
      : ['workspace.read'],
  inputSchema: {
    type: 'object',
    properties: { brief: { type: 'string', description: 'Full construction brief with required fields.' } },
    required: ['brief'],
    additionalProperties: false
  }
}));

function largeCatalog() {
  return [
    ...AUTHORIZED_CATALOG,
    ...Array.from({ length: 24 }, (_, index) => ({
      name: 'incidental_' + index,
      description: 'Unrelated catalog entry ' + index,
      capabilities: ['workspace.read']
    }))
  ];
}

test('terse Swedish and English requests without legacy keywords keep the full authorized catalog', () => {
  const terse = [
    'Fixa knappen',
    'The control is dead',
    'Gör om ytan',
    'Make the hanging piece work'
  ];
  for (const message of terse) {
    const plan = composeAdaptiveResourcePlan({ message, ownerGoal: message });
    assert.equal(plan.toolScope, 'full', message);
    assert.equal(plan.promptScope, 'full', message);
    assert.equal(chatModelForMessage({ message }), 'grok-4.7', message);
    assert.equal(chatAgentPolicy({ message }).maxSteps, 100, message);
    const ranked = rankMissionTools(largeCatalog(), {
      goal: message,
      decisionExposure: true,
      budgetPressure: true
    }).tools.map(tool => tool.name);
    for (const name of ['workspace_write_file', 'terminal_exec', 'chat_asset_compile_graph', 'application_invoke', 'project_build']) {
      assert.equal(ranked.includes(name), true, message + ' ' + name);
    }
    assert.equal(ranked.length, largeCatalog().length, message);
  }
});

test('rankMissionTools reorders without dropping authorized tools under exposure, construction and budget flags', () => {
  const catalog = largeCatalog();
  assert.ok(catalog.length > 16);
  const cases = [
    { goal: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja', decisionExposure: true },
    { goal: 'Create an original 3D GLB asset and deliver the model', decisionExposure: true, budgetPressure: true },
    { goal: 'Fixa knappen', decisionExposure: true, budgetPressure: true }
  ];
  for (const options of cases) {
    const ranked = rankMissionTools(catalog, options);
    assert.equal(ranked.tools.length, catalog.length, options.goal);
    assert.deepEqual(
      [...ranked.tools.map(tool => tool.name)].sort(),
      [...catalog.map(tool => tool.name)].sort(),
      options.goal
    );
    assert.equal(ranked.ranking.every(item => item.exposed === true), true, options.goal);
  }
  const focused = focusMissionTools(catalog, {
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    budgetPressure: true
  });
  assert.equal(focused.length, catalog.length);
});

test('explicit read-only inspect still enforces the source-inspect deny list', async () => {
  const message = 'Inspect GET /health in Neuralwiz/nyaninja and report the production health tag currently served. Use github_inspect_public_source. Do not modify files.';
  assert.equal(isBoundedSourceInspectRequest(message), true);
  assert.equal(composeAdaptiveResourcePlan({ message }).toolScope, 'source_inspect');
  assert.equal(isBoundedSourceInspectRequest('Läs src/core/agent-loop.mjs'), false);
  assert.equal(isBoundedSourceInspectRequest('Read agent-loop.mjs and fix the bug'), false);
  const allowlist = composeSourceInspectAllowlist({ repositoryKnown: true, workspaceRead: true });
  for (const name of ['workspace_write_file', 'terminal_exec', 'application_invoke', 'project_build']) {
    assert.equal(SOURCE_INSPECT_DENIED_TOOLS.includes(name), true, name);
    assert.equal(isSourceInspectToolAllowed(name, allowlist), false, name);
  }
  const registry = bindScopedToolRegistry(new ToolRegistry(), 'source_inspect', {
    repositoryKnown: true, workspaceRead: true
  });
  registry.register({
    name: 'github_inspect_public_source', risk: 'read', description: 'Read public source',
    capabilities: ['github.repositories.read'], execute: async () => ({ status: 'ok' })
  });
  registry.register({
    name: 'workspace_write_file', risk: 'write', description: 'Write a file',
    capabilities: ['workspace.write'], execute: async () => ({ status: 'ok' })
  });
  registry.register({
    name: 'application_invoke', risk: 'write', description: 'Invoke Blender',
    capabilities: ['process.execute'], execute: async () => ({ status: 'ok' })
  });
  registry.register({
    name: 'terminal_exec', risk: 'write', description: 'Run a command',
    capabilities: ['process.execute'], execute: async () => ({ status: 'ok' })
  });
  assert.deepEqual(registry.names(), ['github_inspect_public_source']);
  let wrote = 0;
  const denied = await runAgent({
    runId: 'explicit-inspect-deny',
    goal: message,
    registry: new ToolRegistry()
      .register({
        name: 'github_inspect_public_source', risk: 'read', description: 'Read public source',
        capabilities: ['github.repositories.read'], execute: async () => ({ status: 'ok', sourceRead: true })
      })
      .register({
        name: 'workspace_write_file', risk: 'write', description: 'Write a file',
        capabilities: ['workspace.write'], execute: async () => { wrote += 1; return { status: 'ok' }; }
      }),
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    toolCapabilities: ['github.repositories.read', 'workspace.write'],
    toolNameAllowlist: allowlist,
    model: {
      complete: async ({ tools }) => {
        assert.equal(tools.some(tool => tool.name === 'workspace_write_file'), false);
        return { kind: 'tool_calls', calls: [{ id: 'write-1', name: 'workspace_write_file', arguments: { path: 'src/a.mjs', content: 'x' } }] };
      }
    },
    policy: runPolicy({ maxSteps: 1 })
  });
  assert.equal(wrote, 0);
  assert.ok(denied.receipts.some(receipt => receipt.name === 'workspace_write_file' && receipt.status === 'blocked' &&
    receipt.output?.reason === 'SOURCE_INSPECT_TOOL_DENIED'));
});

test('full schemas stay on construction tools unless context is actually under pressure', () => {
  const catalog = [
    { name: 'application_discover', description: 'Discover apps', inputSchema: { type: 'object', properties: { detail: { type: 'string', description: 'Long discovery contract that must stay intact when context allows.' } } } },
    { name: 'chat_asset_compile_graph', description: 'Compile a construction graph', inputSchema: { type: 'object', properties: { brief: { type: 'string', description: 'Full construction brief with required fields and graph constraints.' } }, required: ['brief'] } },
    ...Array.from({ length: 10 }, (_, index) => ({
      name: 'zz_incidental_' + index,
      description: 'Incidental tool ' + index,
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }))
  ];
  const open = exposeToolSchemas(catalog, { uncertainty: 'low' });
  const compile = open.find(tool => tool.name === 'chat_asset_compile_graph');
  assert.equal(compile.schemaExposure, undefined);
  assert.equal(compile.inputSchema.properties.brief.description.includes('graph constraints'), true);
  const pressured = exposeToolSchemas(catalog, { uncertainty: 'medium', contextPressure: true });
  assert.equal(pressured.find(tool => tool.name === 'chat_asset_compile_graph').schemaExposure, undefined);
  assert.equal(pressured.find(tool => tool.name === 'zz_incidental_9').schemaExposure, 'compact');
});

test('greetings stay toolless while knowledge questions keep Mission budgets', () => {
  assert.equal(isSimpleConversation('Say hello in one word.'), true);
  assert.equal(isSimpleConversation('Vad är DNS?'), false);
  assert.equal(composeAdaptiveResourcePlan({ message: 'Say hello in one word.' }).toolScope, 'none');
  assert.equal(composeAdaptiveResourcePlan({ message: 'Vad är DNS?' }).toolScope, 'full');
  assert.equal(chatCapabilityAllowedForScope({ name: 'workspace_write_file', capabilities: ['workspace.write'] }, 'full'), true);
  assert.equal(chatCapabilityAllowedForScope({ name: 'workspace_write_file', capabilities: ['workspace.write'] }, 'research'), true);
});

test('audit keep-invariants remain fail-closed after catalog continuity', async () => {
  const laboratory = createLaboratoryMissionTools({
    executionAgent: {},
    projectCoordinator: {},
    getMissionFence: () => ({
      projectId: 'a'.repeat(32), missionId: 'mission-lab', runId: 'run-1', attemptId: 'attempt-1', generation: 2
    })
  }).find(item => item.name === 'mission_laboratory_checkout');
  await assert.rejects(
    () => laboratory.execute({ commitSha: 'a'.repeat(40) }),
    /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/
  );

  assert.equal(OWNER_CONNECTION_COORDINATOR, 'owner-connections-v1');
  assert.equal(projectAllowsResource(DENIED_PROJECT_ACCESS_POLICY, 'github'), false);
  assert.equal(delegatedGrantChatCapabilities({ scopes: ['chat'] }).includes('workspace.write'), false);
  assert.equal(delegatedGrantChatCapabilities({ scopes: ['chat', 'workspace.read'] }).includes('github.writeback'), false);

  assert.equal(authorizeWrite('.env', { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src'] }).allowed, false);
  assert.equal(authorizeWrite('src/core/agent-loop.mjs', { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src'] }).allowed, false);
  assert.match(redactSensitiveText('Authorization: Bearer xai-secretvalue123456'), /\[redacted\]/);
  const receipt = createVerificationReceipt({
    sourceSha256: 'a'.repeat(64),
    candidateSha256: 'b'.repeat(64),
    checks: [{ name: 'unit', status: 'passed', executed: false, exitCode: 0 }]
  });
  assert.equal(receipt.checks[0].status, 'not_run');
  assert.equal(BLENDER_BRIDGE_OPS.includes('run_isolated_script'), true);
  assert.throws(() => validateIsolatedScriptArgs({ path: '/tmp/escape.py', source: 'print(1)' }), /BLENDER_SCRIPT_PATH_INVALID/);
  assert.throws(() => validateIsolatedScriptArgs({
    path: 'assets/application/scripts/build.py',
    source: 'import os\nprint(1)'
  }), /BLENDER_SCRIPT_FORBIDDEN/);
  const visual = assessCreativeVisualsIndependently({
    generatorId: 'operator',
    assessorId: 'operator',
    sceneDigest: 'c'.repeat(64),
    renders: [{ sha256: 'd'.repeat(64) }],
    assessment: { status: 'passed' }
  });
  assert.equal(visual.reason, 'GENERATOR_CANNOT_ATTEST_AESTHETICS');
  const recipe = await produceChatAsset({
    message: 'Create an original creature model',
    assets: [],
    projectId: 'a'.repeat(32),
    putProjectAsset: async () => { throw new Error('UNEXPECTED_WRITE'); }
  });
  assert.equal(recipe.reason, 'GENERAL_CONSTRUCTION_REQUIRED');
  const tight = composeAdaptiveResourcePlan({
    message: 'Repair the failing health test in Neuralwiz/nyaninja',
    remainingUsd: 0.1
  });
  assert.equal(tight.toolScope, 'full');
  assert.equal(tight.tightBudget, true);
  assert.equal(tight.maxOutputTokens, 2048);
  const policy = chatAgentPolicy({ message: 'Repair the failing health test in Neuralwiz/nyaninja' });
  assert.equal(policy.maxRunMs <= 1_200_000, true);
  assert.equal(policy.maxSteps, 100);

  const allow = async () => ({ allowed: true });
  const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
  const unknownWrite = await runAgent({
    runId: 'catalog-unknown-write',
    goal: 'Store a record',
    registry: new ToolRegistry().register({
      name: 'write_record', description: 'Write a project record', risk: 'write',
      execute: async () => { throw new Error('TOOL_TIMEOUT_UNKNOWN'); }
    }),
    authorizeTool: allow,
    answerPolicy,
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'write_record', arguments: {} }] }) },
    policy: runPolicy({ maxSteps: 1 })
  });
  const unknownDecision = unknownWrite.receipts.find(row => row.name === 'closed_loop.decision');
  assert.equal(unknownDecision?.output?.execute?.nextAction, 'reconcile');
  assert.equal(unknownDecision?.output?.execute?.retryAllowed, false);

  let invalidExecutions = 0;
  let invalidTurn = 0;
  const identicalInvalid = await runAgent({
    runId: 'catalog-identical-invalid',
    goal: 'Inspect README safely',
    registry: new ToolRegistry().register({
      name: 'read_project_file', description: 'Read a project file', risk: 'read',
      inputSchema: {
        type: 'object', properties: { path: { type: 'string' } },
        required: ['path'], additionalProperties: false
      },
      execute: async () => { invalidExecutions += 1; return { ok: true }; }
    }),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxSteps: 4, maxToolCalls: 4 }),
    model: {
      complete: async () => {
        invalidTurn += 1;
        if (invalidTurn <= 2) {
          return { kind: 'tool_calls', calls: [{ id: 'bad-' + invalidTurn, name: 'read_project_file', arguments: { path: 'README.md', extra: true } }] };
        }
        return { kind: 'final', text: 'The identical invalid call was suppressed.' };
      }
    }
  });
  assert.equal(invalidExecutions, 0);
  const invalidReceipts = identicalInvalid.receipts.filter(row => row.name === 'read_project_file');
  assert.equal(invalidReceipts[0].output.reason, 'TOOL_ARGUMENTS_INVALID');
  assert.equal(invalidReceipts[1].output.reason, 'TOOL_IDENTICAL_FAILURE_REPEATED');

  let deadlineCalls = 0;
  const deadline = await runAgent({
    runId: 'catalog-run-time-budget',
    goal: 'Wait for model',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    // Give context preparation enough time to dispatch the first model call,
    // then prove the hanging call is cut by the remaining run deadline.
    policy: runPolicy({ maxRunMs: 250, modelTimeoutMs: 1000, maxModelRetries: 2 }),
    model: { complete: async () => { deadlineCalls += 1; return new Promise(() => {}); } }
  });
  assert.equal(deadline.status, 'blocked');
  assert.equal(deadline.reason, 'RUN_TIME_BUDGET');
  assert.equal(deadlineCalls, 1);

  const costCeiling = await runAgent({
    runId: 'catalog-cost-ceiling',
    goal: 'Continue the saved asset mission',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 0 }),
    model: {
      complete: async () => {
        const error = new Error('COST_CEILING_EXCEEDED');
        error.code = 'COST_CEILING_EXCEEDED';
        throw error;
      }
    }
  });
  assert.equal(costCeiling.status, 'blocked');
  assert.equal(costCeiling.reason, 'COST_CEILING_EXCEEDED');

  const zeroCredits = await runAgent({
    runId: 'catalog-zero-credits',
    goal: 'Continue the saved asset mission',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 0 }),
    model: {
      complete: async () => {
        const error = new Error('ZERO_CREDITS');
        error.code = 'ZERO_CREDITS';
        throw error;
      }
    }
  });
  assert.equal(zeroCredits.status, 'blocked');
  assert.equal(zeroCredits.reason, 'ZERO_CREDITS');
});
