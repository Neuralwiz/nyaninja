import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { projectToolCapabilities } from '../src/core/capability-projection.mjs';
import { resolveDirectChatDispatch } from '../src/core/direct-chat-dispatch.mjs';
import { chatCapabilityAllowedForScope, bindScopedToolRegistry } from '../src/runner/chat-capability-scope.mjs';
import { createLazyExecutionAgent } from '../src/runner/lazy-execution-agent.mjs';
import { createAgentRunBudget } from '../src/core/agent-run-budget.mjs';
import { finishGuardDecision, evidenceCompletionDecision } from '../src/core/agent-completion-guards.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { runPolicy } from '../src/core/agent-loop.mjs';

const readTool = (name, capabilities, description = name) => ({
  name, risk: 'read', description, capabilities, effects: capabilities, execute: async () => ({ ok: true })
});

test('capability projection retrieves by capability and lexical features without execute closures', () => {
  const registry = new ToolRegistry();
  registry.register(readTool('workspace_read_file', ['workspace.read'], 'Read a workspace source file'));
  registry.register(readTool('search_web', ['web.search'], 'Search the public web for current news'));
  registry.register(readTool('browser_snapshot', ['browser.inspect'], 'Observe the current browser page'));
  const projection = projectToolCapabilities(registry.listDescriptors());
  assert.equal(projection.schema, 'nyaninja/capability-projection/v1');
  assert.equal(projection.descriptors.every(item => item.execute === undefined), true);
  const found = projection.retrieve({
    goal: 'läs workspace source file',
    requiredCapabilities: ['workspace.read'],
    knowledgeGaps: ['source_not_read']
  });
  assert.equal(found[0].name, 'workspace_read_file');
  assert.equal(projection.byCapability.get('web.search').includes('search_web'), true);
});

test('scoped registration keeps ToolRegistry authoritative and skips unused families', () => {
  const simple = bindScopedToolRegistry(new ToolRegistry(), 'none');
  simple.register(readTool('search_web', ['web.search']));
  simple.register(readTool('laboratory_wake', ['process.execute']));
  assert.deepEqual(simple.names(), []);

  const inspect = bindScopedToolRegistry(new ToolRegistry(), 'source_inspect', {
    repositoryKnown: true, workspaceRead: true
  });
  inspect.register(readTool('github_diagnose_source', ['github.repositories.read']));
  inspect.register(readTool('workspace_read_file', ['workspace.read']));
  inspect.register(readTool('laboratory_wake', ['process.execute']));
  inspect.register(readTool('terminal_exec', ['process.execute']));
  assert.deepEqual(inspect.names(), ['github_diagnose_source', 'workspace_read_file']);

  const research = bindScopedToolRegistry(new ToolRegistry(), 'research');
  research.register(readTool('search_web', ['web.search']));
  research.register(readTool('web_read', ['web.read']));
  research.register(readTool('workspace_write_file', ['workspace.write']));
  assert.deepEqual(research.names(), ['search_web', 'web_read', 'workspace_write_file']);
  assert.equal(chatCapabilityAllowedForScope(readTool('project_build', ['project.build']), 'full'), true);

  const writeTool = (name, capabilities) => ({
    name, risk: 'write', description: name, capabilities, effects: capabilities,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ ok: true })
  });
  const inspectWrites = bindScopedToolRegistry(new ToolRegistry(), 'source_inspect', {
    repositoryKnown: true, workspaceRead: true
  });
  inspectWrites.register(writeTool('game_asset_generate', ['workspace.write']));
  inspectWrites.register(writeTool('game_asset_edit', ['workspace.write']));
  assert.equal(inspectWrites.get('game_asset_generate'), null, 'bounded inspect scope skips unused image write tools');
  assert.equal(inspectWrites.get('game_asset_edit'), null);
});

test('lazy execution agent binds the stub only on first use and stays request-local', () => {
  let binds = 0;
  const namespace = {
    getByName(id) {
      binds += 1;
      return {
        id,
        observeComputer: async () => ({ id, observed: true }),
        executeBrowserScoped: async () => ({ ok: true }),
        getBrowserLiveView: async () => ({ ok: true })
      };
    }
  };
  const first = createLazyExecutionAgent(namespace, 'exec-' + 'a'.repeat(64));
  const second = createLazyExecutionAgent(namespace, 'exec-' + 'b'.repeat(64));
  assert.equal(binds, 0);
  assert.equal(first.__lazyExecution.bound, false);
  assert.equal(typeof first.observeComputer, 'function');
  assert.equal(binds, 1);
  assert.equal(first.__lazyExecution.bound, true);
  assert.equal(second.__lazyExecution.bound, false);
  assert.equal(createLazyExecutionAgent(namespace, 'bad'), null);
});

test('lazy execution agent invokes workerd RPC methods without touching stub.bind', async () => {
  const calls = [];
  const rpcMethod = (name, impl) => {
    const method = async (...args) => {
      calls.push([name, args]);
      return impl(...args);
    };
    Object.defineProperty(method, 'bind', {
      configurable: true,
      get() {
        throw new Error('The RPC receiver does not implement the method "bind"');
      }
    });
    return method;
  };
  const stub = {
    observeComputer: rpcMethod('observeComputer', async fence => ({ observed: true, fence })),
    executeTerminal: rpcMethod('executeTerminal', async input => ({ success: true, command: input.command })),
    getMissionConcurrencyTelemetry: rpcMethod('getMissionConcurrencyTelemetry', async context => ({
      maxParallelism: 1, source: 'execution-agent', missionId: context?.missionId ?? null
    }))
  };
  const lazy = createLazyExecutionAgent({
    getByName() { return stub; }
  }, 'exec-' + 'c'.repeat(64));

  const observation = await lazy.observeComputer({ missionId: 'm1' });
  const terminal = await lazy.executeTerminal({ command: 'uname -a' });
  const telemetry = await lazy.getMissionConcurrencyTelemetry({ missionId: 'm1' });

  assert.deepEqual(observation, { observed: true, fence: { missionId: 'm1' } });
  assert.deepEqual(terminal, { success: true, command: 'uname -a' });
  assert.equal(telemetry.maxParallelism, 1);
  assert.deepEqual(calls.map(item => item[0]), [
    'observeComputer', 'executeTerminal', 'getMissionConcurrencyTelemetry'
  ]);
});

test('direct dispatch accepts only unambiguous authorized reads', () => {
  const registry = new ToolRegistry();
  registry.register(readTool('mission_requirement_status', ['workspace.read']));
  registry.register(readTool('workspace_read_file', ['workspace.read']));
  assert.equal(resolveDirectChatDispatch({
    message: 'Visa mission requirement status',
    registry
  }).name, 'mission_requirement_status');
  assert.equal(resolveDirectChatDispatch({
    message: 'Läs src/core/agent-loop.mjs',
    registry,
    workspaceFiles: ['src/core/agent-loop.mjs']
  }).arguments.path, 'src/core/agent-loop.mjs');
  assert.equal(resolveDirectChatDispatch({
    message: 'Reparera src/core/agent-loop.mjs',
    registry,
    workspaceFiles: ['src/core/agent-loop.mjs']
  }), null);
  assert.equal(resolveDirectChatDispatch({
    message: 'Visa mission requirement status',
    registry,
    continuation: true
  }), null);
  assert.equal(resolveDirectChatDispatch({
    message: 'Läs src/core/agent-loop.mjs och src/core/journal.mjs',
    registry,
    workspaceFiles: ['src/core/agent-loop.mjs', 'src/core/journal.mjs']
  }), null);
  assert.equal(resolveDirectChatDispatch({
    message: 'Read src/value.mjs and confirm the current file digest with independent verification.',
    registry,
    workspaceFiles: ['src/value.mjs']
  }), null);
});

test('two registries do not share availability or descriptors', () => {
  const left = new ToolRegistry();
  const right = new ToolRegistry();
  left.register(readTool('workspace_read_file', ['workspace.read']));
  right.register({ ...readTool('workspace_read_file', ['workspace.read']), availability: false, availabilityReason: 'TOOL_RUNTIME_UNAVAILABLE' });
  left.setAvailability('workspace_read_file', false, 'CAPABILITY_NOT_ENABLED_FOR_RUN');
  assert.equal(left.get('workspace_read_file').availability, false);
  assert.equal(right.get('workspace_read_file').availabilityReason, 'TOOL_RUNTIME_UNAVAILABLE');
  assert.equal(projectToolCapabilities(left.listDescriptors()).descriptors[0].availability, false);
  assert.equal(projectToolCapabilities(right.listDescriptors()).descriptors[0].availability, false);
});

test('run budget and completion guards keep fail-closed decisions', () => {
  let now = 1_000;
  const budget = createAgentRunBudget({ policy: runPolicy({ maxRunMs: 100, maxRunCostUsd: 1 }), now: () => now, started: now });
  now = 1_050;
  assert.equal(budget.remainingRunMs(), 50);
  budget.addCost(1);
  assert.equal(budget.exhaustedReason(), 'COST_CEILING_EXCEEDED');
  budget.restore({ remainingActiveMs: 20, runCostUsd: 0.2, integrity: 'verified' });
  assert.equal(budget.costUsd(), 0.2);
  assert.equal(finishGuardDecision({
    nudge: { message: 'Need proof', reason: 'REQUIREMENT_PROOF', blocked: true }
  }).action, 'block');
  assert.equal(evidenceCompletionDecision({
    candidate: { answer: 'done', receiptId: 'r1' },
    receipts: [{ id: 'r1', kind: 'tool', status: 'ok' }],
    checked: { ok: true }
  }).accept, true);
});

test('metadata retrieval still ranks an authorized workspace read for a source gap', () => {
  const tools = [
    { name: 'search_web', description: 'Search news', capabilities: ['web.search'], effects: ['network.read'] },
    { name: 'workspace_read_file', description: 'Read workspace source', capabilities: ['workspace.read'], effects: ['workspace.read'] },
    { name: 'game_probe', description: 'Observe a game', capabilities: ['workspace.read'], effects: ['workspace.read'] }
  ];
  const ranked = focusMissionTools(tools, {
    goal: 'inspect workspace source',
    receipts: [{ kind: 'tool', name: 'workspace_write_file', status: 'ok' }],
    requiredCapabilities: ['workspace.read']
  });
  assert.equal(ranked[0].name === 'workspace_read_file' || ranked[0].name === 'game_probe', true);
  assert.equal(ranked.some(tool => tool.name === 'workspace_read_file'), true);
});
