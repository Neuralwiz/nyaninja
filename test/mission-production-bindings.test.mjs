import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalJson } from '../src/core/journal.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createRegistryMissionVerifier } from '../src/core/mission-commander-bridge.mjs';
import { createMissionTaskDispatcher } from '../src/core/mission-task-dispatcher.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';
import { createMissionTaskWorkspace, integrateMissionTaskWorkspaceResult } from '../src/core/mission-task-workspace.mjs';
import { createMissionWorkspaceEditExecutor } from '../src/core/mission-workspace-edit-executor.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  PRODUCTION_MISSION_CAPABILITY_PROFILES,
  PRODUCTION_MISSION_TOOL_BINDINGS,
  PRODUCTION_MISSION_VERIFIER_BINDINGS,
  createMissionRepositoryObserveTool,
  createMissionRunnerDispatchTool,
  createMissionWorkspaceListTool,
  createProductionMissionVerifierTools,
  resolveProductionMissionBindings
} from '../src/runner/mission-production-bindings.mjs';
import { publicRepairControlEnvironment } from '../src/runner/worker-environment.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');

function workspaceCoordinator(files) {
  const store = new Map(files.map(file => [file.path, { ...file }]));
  return {
    store,
    async listWorkspaceFiles() {
      return [...store.values()].map(file => ({ path: file.path, sha256: file.sha256, size: file.content.length, version: 1 }));
    },
    async readWorkspaceFile({ path, offset = 0, maxChars = 12000 }) {
      const file = store.get(path);
      if (!file) return null;
      return {
        path, sha256: file.sha256, content: file.content.slice(offset, offset + maxChars),
        size: file.content.length, version: 1, offset,
        nextOffset: offset + maxChars < file.content.length ? offset + maxChars : null
      };
    },
    async writeWorkspaceFile({ path, content }) {
      const file = { path, content, sha256: sha256(content) };
      store.set(path, file);
      return { path, sha256: file.sha256, version: 1 };
    }
  };
}

test('reviewed production bindings activate only when every Mission JSON surface is absent', () => {
  const defaults = resolveProductionMissionBindings({});
  assert.equal(defaults.source, 'reviewed_defaults');
  assert.equal(defaults.executionBindings.length, 11);
  assert.equal(defaults.verifierBindings.length, 11);
  assert.equal(defaults.executionBindings.some(binding => binding.capabilityId === 'laboratory.checkout' && binding.toolName === 'mission_laboratory_checkout'), true);
  assert.equal(defaults.verifierBindings.some(binding => binding.toolName === 'mission_verify_laboratory_verify'), true);
  assert.equal(defaults.executionBindings.some(binding => binding.capabilityId === 'workspace.list'), true);
  assert.equal(defaults.executionBindings.find(binding => binding.capabilityId === 'workspace.list').toolName, 'mission_workspace_list');
  assert.equal(defaults.executionBindings.find(binding => binding.capabilityId === 'repository.observe').toolName, 'mission_repository_observe');
  assert.equal(defaults.executionBindings.find(binding => binding.capabilityId === 'repository.observe').toolCapabilities[0], 'mission.repository.observe');
  assert.equal(defaults.verifierBindings.find(binding => binding.capabilityId === 'repository.observe').toolName, 'mission_verify_repository_observe');
  assert.equal(defaults.executionBindings.every((binding, index) =>
    binding.toolName !== defaults.verifierBindings[index].toolName), true);
  const partial = resolveProductionMissionBindings({
    MISSION_TOOL_BINDINGS_JSON: JSON.stringify([{ capabilityId: 'workspace.read', capabilityVersion: '1.0.0', toolName: 'workspace_read_file' }])
  });
  assert.equal(partial.source, 'environment');
  assert.equal(partial.capabilityProfiles, null);
  assert.equal(partial.verifierBindings, null);
  assert.throws(() => resolveProductionMissionBindings({ MISSION_TOOL_BINDINGS_JSON: '{' }), /MISSION_TOOL_BINDINGS_JSON_INVALID/);
  const runner = resolveProductionMissionBindings({
    MISSION_RUNNER_CAPABILITY_BINDINGS_JSON: JSON.stringify([{
      capabilityId: 'code.repair', capabilityVersion: '1.0.0',
      repository: 'Neuralwiz/nyaninja', taskKind: 'source-repair',
      instructions: 'Apply the requested bounded source repair.',
      allowedWritePaths: ['src/core'],
      evaluator: { id: 'node-test-suite-v1', sha256: 'b'.repeat(64), argv: ['node', '--test', 'test/mission-production-bindings.test.mjs'] }
    }])
  });
  assert.equal(runner.source, 'reviewed_defaults_with_runner');
  assert.equal(runner.executionBindings.some(binding => binding.capabilityId === 'code.repair' && binding.toolName === 'mission_runner_dispatch'), true);
  assert.equal(runner.verifierBindings.some(binding => binding.toolName === 'mission_verify_runner_settlement'), true);
});

test('HTTP edge forwards non-secret Mission binding configuration', () => {
  const exposed = publicRepairControlEnvironment({
    MISSION_CAPABILITY_PROFILES_JSON: '[{"id":"workspace.read"}]',
    MISSION_TOOL_BINDINGS_JSON: '[{"toolName":"workspace_read_file"}]',
    MISSION_TASK_VERIFIER_BINDINGS_JSON: '[{"toolName":"mission_verify_workspace_read"}]',
    MISSION_RUNNER_CAPABILITY_BINDINGS_JSON: '[{"capabilityId":"repo.edit"}]',
    MISSION_BOT_PROFILES_JSON: '[{"id":"researcher"}]'
  });
  assert.equal(exposed.MISSION_TOOL_BINDINGS_JSON, '[{"toolName":"workspace_read_file"}]');
  assert.equal(exposed.MISSION_TASK_VERIFIER_BINDINGS_JSON, '[{"toolName":"mission_verify_workspace_read"}]');
  assert.equal(exposed.MISSION_RUNNER_CAPABILITY_BINDINGS_JSON, '[{"capabilityId":"repo.edit"}]');
  assert.equal(exposed.MISSION_BOT_PROFILES_JSON, '[{"id":"researcher"}]');
});

test('independent workspace verifiers re-read the artifact and reject a substituted digest', async () => {
  const content = 'export const ok = true;\n';
  const sha = sha256(content);
  const coordinator = workspaceCoordinator([{ path: 'src/ok.mjs', content, sha256: sha }]);
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'],     execute: async () => ({ path: 'src/ok.mjs', sha256: sha, content, offset: 0 })
  });
  for (const tool of createProductionMissionVerifierTools({ coordinator })) registry.register(tool);

  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
  });
  const result = { path: 'src/ok.mjs', sha256: sha, content, offset: 0 };
  const passed = await verify({
    task: { id: 'inspect', capability: { id: 'workspace.read', version: '1.0.0' }, context: { toolArguments: { path: 'src/ok.mjs' } } },
    result,
    resultDigest: digest(result),
    missionId: 'mission-1',
    projectId: 'a'.repeat(32),
    planDigest: 'b'.repeat(64)
  });
  assert.equal(passed.status, 'passed');

  const substituted = { path: 'src/ok.mjs', sha256: 'c'.repeat(64), content: 'changed' };
  const failed = await verify({
    task: { id: 'inspect', capability: { id: 'workspace.read', version: '1.0.0' }, context: { toolArguments: { path: 'src/ok.mjs' } } },
    result: substituted,
    resultDigest: digest(substituted),
    missionId: 'mission-1',
    projectId: 'a'.repeat(32),
    planDigest: 'b'.repeat(64)
  });
  assert.equal(failed.status, 'failed');
});

test('chat Commander path stays unavailable when the coordinator cannot mint owner permits', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /typeof projectCoordinator\.createOwnerPermit === 'function'/);
  assert.match(source, /typeof projectCoordinator\.consumeOwnerPermit === 'function'/);
  assert.match(source, /createProductionMissionVerifierTools/);
});

test('workspace write verification stays not_run when the file cannot be re-read', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_write_file', description: 'Write a workspace file', risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], execute: async () => ({ path: 'src/missing.mjs', sha256: 'd'.repeat(64) })
  });
  for (const tool of createProductionMissionVerifierTools({
    coordinator: { async readWorkspaceFile() { return null; } }
  })) registry.register(tool);
  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
  });
  const result = { path: 'src/missing.mjs', sha256: 'd'.repeat(64) };
  const outcome = await verify({
    task: { id: 'write', capability: { id: 'workspace.write', version: '1.0.0' }, context: { toolArguments: { path: 'src/missing.mjs' } } },
    result,
    resultDigest: digest(result),
    missionId: 'mission-1',
    projectId: 'a'.repeat(32),
    planDigest: 'b'.repeat(64)
  });
  assert.equal(outcome.status, 'not_run');
});

test('workspace_list_files cannot settle through the Mission dispatcher while it returns an array', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_list_files', description: 'List workspace files', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => [{ path: 'src/value.mjs', sha256: 'a'.repeat(64) }]
  });
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: [{
      capabilityId: 'workspace.list', capabilityVersion: '1.0.0',
      toolName: 'workspace_list_files', toolVersion: '1.0.0',
      permissions: ['workspace.read'], toolCapabilities: ['workspace.read']
    }],
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest })
  });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-list-array', projectId: 'a'.repeat(32), maxParallelism: 1,
      tasks: [{
        id: 'inventory', goal: 'List files.', capability: { id: 'workspace.list', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: [],
        context: { toolArguments: {} }, resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: [{ id: 'workspace.list', version: '1.0.0', permissions: ['workspace.read'], maxRisk: 'read' }]
  });
  const result = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.notEqual(result.status, 'completed');
});

test('reviewed workspace.list binds a revision-bound inventory into a later dependent read', async () => {
  const original = 'export const value = 1;\n';
  const coordinator = {
    ...workspaceCoordinator([{ path: 'src/value.mjs', content: original, sha256: sha256(original) }]),
    async getWorkspaceRevision() { return 7; }
  };
  const registry = new ToolRegistry();
  registry.register(createMissionWorkspaceListTool({ coordinator }));
  registry.register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => coordinator.readWorkspaceFile({ path })
  });
  for (const tool of createProductionMissionVerifierTools({ coordinator })) registry.register(tool);

  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-prod-list',
      projectId: 'a'.repeat(32),
      maxParallelism: 1,
      tasks: [{
        id: 'inventory',
        goal: 'Discover the current workspace files.',
        capability: { id: 'workspace.list', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: [],
        context: { toolArguments: {} },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'inspect',
        goal: 'Read the discovered source file.',
        capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: ['inventory'],
        context: {
          toolArguments: { path: 'placeholder' },
          inputBindings: [{ fromTaskId: 'inventory', fromPath: '/files/0/path', toPath: '/path' }]
        },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES
  });

  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({
      registry,
      executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
      verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
    })
  });
  const result = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.equal(result.status, 'completed');
  assert.equal(result.taskStates.inventory.verification.status, 'passed');
  assert.equal(result.taskStates.inventory.result.count, 1);
  assert.equal(result.taskStates.inventory.result.revision, 7);
  assert.equal(result.taskStates.inspect.verification.status, 'passed');
  assert.equal(result.taskStates.inspect.result.path, 'src/value.mjs');
});

test('independent workspace list verification rejects a substituted inventory', async () => {
  const coordinator = {
    ...workspaceCoordinator([{ path: 'src/value.mjs', content: 'ok', sha256: sha256('ok') }]),
    async getWorkspaceRevision() { return 3; }
  };
  const tool = createProductionMissionVerifierTools({ coordinator }).find(item => item.name === 'mission_verify_workspace_list');
  const honest = { files: [{ path: 'src/value.mjs', sha256: sha256('ok') }], count: 1, revision: 3 };
  assert.equal((await tool.execute({
    task: { id: 'inventory' }, result: honest, resultDigest: digest(honest),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  })).status, 'passed');
  const forged = { files: [{ path: 'src/value.mjs', sha256: 'f'.repeat(64) }], count: 1, revision: 3 };
  assert.equal((await tool.execute({
    task: { id: 'inventory' }, result: forged, resultDigest: digest(forged),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  })).status, 'failed');
});

test('deletion verification requires a successful independent inventory read', async () => {
  const result = { applied: true, status: 'applied', files: [{ op: 'delete', path: 'src/old.mjs' }] };
  const input = {
    task: { id: 'edit', context: { toolArguments: { edits: [{ path: 'src/old.mjs', expected_sha256: 'a'.repeat(64), delete: true }] } } },
    result, resultDigest: digest(result)
  };
  for (const [coordinator, expected] of [
    [{ async readWorkspaceFile() { throw new Error('unavailable'); } }, 'not_run'],
    [{ async listWorkspaceFiles() { throw new Error('unavailable'); } }, 'not_run'],
    [{ async listWorkspaceFiles() { return [{}]; } }, 'not_run'],
    [{ async listWorkspaceFiles() { return [{ path: 'src/old.mjs' }]; } }, 'failed'],
    [{ async listWorkspaceFiles() { return []; } }, 'passed']
  ]) {
    const tool = createProductionMissionVerifierTools({ coordinator }).find(tool => tool.name === 'mission_verify_workspace_edit');
    assert.equal((await tool.execute(input)).status, expected);
  }
});

test('independent verifiers bind acceptance to the committed task rather than executor-reported coverage', async () => {
  const requested = 'requested-content-AAAA';
  const other = 'other-content-BBBB';
  const coordinator = {
    ...workspaceCoordinator([
      { path: 'src/requested.mjs', content: requested, sha256: sha256(requested) },
      { path: 'src/other.mjs', content: other, sha256: sha256(other) }
    ]),
    async getWorkspaceRevision() { return 9; }
  };
  const tools = Object.fromEntries(createProductionMissionVerifierTools({ coordinator }).map(tool => [tool.name, tool]));
  const identity = { missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64) };

  const emptyEdit = { applied: true, status: 'applied', files: [] };
  assert.equal((await tools.mission_verify_workspace_edit.execute({
    ...identity,
    task: { id: 'edit', context: { toolArguments: { edits: [{ path: 'src/requested.mjs', expected_sha256: sha256(requested), new_content: 'changed' }] } } },
    result: emptyEdit, resultDigest: digest(emptyEdit)
  })).status, 'failed');

  const partialEdit = { applied: true, status: 'applied', files: [{ path: 'src/other.mjs', new_sha256: sha256(other) }] };
  assert.equal((await tools.mission_verify_workspace_edit.execute({
    ...identity,
    task: { id: 'edit', context: { toolArguments: { edits: [
      { path: 'src/requested.mjs', expected_sha256: sha256(requested), new_content: 'changed' },
      { path: 'src/other.mjs', expected_sha256: sha256(other), new_content: other }
    ] } } },
    result: partialEdit, resultDigest: digest(partialEdit)
  })).status, 'failed');

  const writeWrongPath = { path: 'src/other.mjs', sha256: sha256(other) };
  assert.equal((await tools.mission_verify_workspace_write.execute({
    ...identity,
    task: { id: 'write', context: { toolArguments: { path: 'src/requested.mjs', content: requested, mode: 'replace', expectedSha256: sha256(requested) } } },
    result: writeWrongPath, resultDigest: digest(writeWrongPath)
  })).status, 'failed');

  const readWrongContent = { path: 'src/requested.mjs', sha256: sha256(requested), content: 'FABRICATED', offset: 0 };
  assert.equal((await tools.mission_verify_workspace_read.execute({
    ...identity,
    task: { id: 'read', context: { toolArguments: { path: 'src/requested.mjs', offset: 0, maxChars: 12 } } },
    result: readWrongContent, resultDigest: digest(readWrongContent)
  })).status, 'failed');

  const honestRange = {
    path: 'src/requested.mjs', sha256: sha256(requested),
    content: requested.slice(0, 12), offset: 0
  };
  assert.equal((await tools.mission_verify_workspace_read.execute({
    ...identity,
    task: { id: 'read', context: { toolArguments: { path: 'src/requested.mjs', offset: 0, maxChars: 12 } } },
    result: honestRange, resultDigest: digest(honestRange)
  })).status, 'passed');

  const listNoRevision = {
    files: [
      { path: 'src/other.mjs', sha256: sha256(other) },
      { path: 'src/requested.mjs', sha256: sha256(requested) }
    ],
    count: 2
  };
  assert.equal((await tools.mission_verify_workspace_list.execute({
    ...identity,
    task: { id: 'list', context: { toolArguments: {} } },
    result: listNoRevision, resultDigest: digest(listNoRevision)
  })).status, 'failed');
});

test('reviewed workspace DAG binds a verified read into a later dependent read', async () => {
  const original = 'export const value = 1;\n';
  const coordinator = workspaceCoordinator([{ path: 'src/value.mjs', content: original, sha256: sha256(original) }]);
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => coordinator.readWorkspaceFile({ path })
  });
  for (const tool of createProductionMissionVerifierTools({ coordinator })) registry.register(tool);

  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-prod-dag',
      projectId: 'a'.repeat(32),
      maxParallelism: 1,
      tasks: [{
        id: 'discover',
        goal: 'Read the current source file.',
        capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: [],
        context: { toolArguments: { path: 'src/value.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'inspect',
        goal: 'Re-read the same file using the verified path.',
        capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: ['discover'],
        context: {
          toolArguments: { path: 'placeholder' },
          inputBindings: [{ fromTaskId: 'discover', fromPath: '/path', toPath: '/path' }]
        },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES
  });

  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({
      registry,
      executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
      verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
    })
  });
  const result = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.equal(result.status, 'completed');
  assert.equal(result.taskStates.discover.verification.status, 'passed');
  assert.equal(result.taskStates.inspect.verification.status, 'passed');
  assert.equal(result.taskStates.inspect.result.path, 'src/value.mjs');
});

function fakeStorage() {
  let rows = new Map();
  return {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      list({ prefix = '' } = {}) {
        return [...rows.entries()].filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('reviewed workspace write settles only after isolated integration and independent re-read', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const original = 'export const value = 1;\n';
  await store.writeFile({ path: 'src/value.mjs', content: original, mode: 'create', expectedSha256: null });
  const next = 'export const value = 2;\n';
  const coordinator = {
    readWorkspaceFile: input => store.readFile(input),
    listWorkspaceFiles: () => store.listFiles()
  };
  const registry = new ToolRegistry();
  let sharedWrites = 0;
  registry.register({
    name: 'workspace_write_file', description: 'Write a workspace file', risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' }, content: { type: 'string' },
        mode: { type: 'string' }, expectedSha256: { type: ['string', 'null'] }
      },
      required: ['path', 'content', 'mode', 'expectedSha256'], additionalProperties: false
    },
    execute: async () => { sharedWrites++; throw new Error('shared writer must not run'); }
  });
  for (const tool of createProductionMissionVerifierTools({ coordinator })) registry.register(tool);
  const executeWorkspaceTask = createMissionWorkspaceEditExecutor({
    reviewCandidate: async input => ({ status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'independent-test-reviewer' })
  });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-prod-write', projectId: 'a'.repeat(32), maxParallelism: 1,
      tasks: [{
        id: 'revise', goal: 'Replace the source file.', capability: { id: 'workspace.write', version: '1.0.0' },
        risk: 'write', permissions: ['workspace.write'], dependsOn: [],
        context: { toolArguments: { path: 'src/value.mjs', content: next, mode: 'replace', expectedSha256: sha256(original) } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'confirm', goal: 'Re-read the written file.', capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: ['revise'],
        context: { toolArguments: { path: 'src/value.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES
  });
  registry.register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => coordinator.readWorkspaceFile({ path })
  });
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({
      registry,
      executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
      verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
    }),
    executeWorkspaceTask,
    createTaskWorkspace: input => createMissionTaskWorkspace({ ...input, workspaceStore: store }),
    integrateTaskWorkspaceResult: input => integrateMissionTaskWorkspaceResult({ ...input, workspaceStore: store })
  });
  const result = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.equal(sharedWrites, 0);
  assert.equal(result.status, 'completed');
  assert.equal(result.taskStates.revise.verification.status, 'passed');
  assert.equal(result.taskStates.confirm.verification.status, 'passed');
  assert.equal((await store.readFile({ path: 'src/value.mjs' })).content, next);
});

test('a successful executor claim is not settlement when independent verification fails', async () => {
  const coordinator = workspaceCoordinator([{ path: 'src/value.mjs', content: 'old', sha256: sha256('old') }]);
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async () => ({ path: 'src/value.mjs', sha256: 'f'.repeat(64), content: 'claimed' })
  });
  for (const tool of createProductionMissionVerifierTools({ coordinator })) registry.register(tool);
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-prod-fail', projectId: 'a'.repeat(32), maxParallelism: 1,
      tasks: [{
        id: 'inspect', goal: 'Read the file.', capability: { id: 'workspace.read', version: '1.0.0' },
        risk: 'read', permissions: ['workspace.read'], dependsOn: [],
        context: { toolArguments: { path: 'src/value.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES
  });
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({
      registry,
      executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
      verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
    })
  });
  const result = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.notEqual(result.status, 'completed');
  assert.equal(result.taskStates.inspect.verification.status, 'failed');
});

test('configured runner capabilities dispatch through the existing Runner executor and stay locally forbidden', async () => {
  const bindings = resolveProductionMissionBindings({
    MISSION_RUNNER_CAPABILITY_BINDINGS_JSON: JSON.stringify([{
      capabilityId: 'code.repair', capabilityVersion: '1.0.0',
      repository: 'Neuralwiz/nyaninja', taskKind: 'source-repair',
      instructions: 'Apply the requested bounded source repair.',
      allowedWritePaths: ['src/core'],
      evaluator: { id: 'node-test-suite-v1', sha256: 'b'.repeat(64), argv: ['node', '--test', 'test/mission-production-bindings.test.mjs'] }
    }])
  });
  const calls = [];
  const registry = new ToolRegistry();
  registry.register(createMissionRunnerDispatchTool());
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-runner-bind', projectId: 'a'.repeat(32),
      maxParallelism: 1,
      tasks: [{
        id: 'repair', goal: 'Repair the confirmed verifier defect.',
        capability: { id: 'code.repair', version: '1.0.0' }, risk: 'write',
        permissions: ['workspace.write'], dependsOn: [],
        context: { toolArguments: {} },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: bindings.capabilityProfiles
  });
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: bindings.executionBindings,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest }),
    runnerExecutor: {
      executeTask: async input => {
        calls.push(input);
        return { deferred: true, runnerJobId: 'e'.repeat(32), leaseMs: 60_000 };
      }
    },
    runnerCapabilityBindings: bindings.runnerCapabilityBindings
  });
  const result = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.equal(result.status, 'in_progress');
  assert.equal(result.taskStates.repair.status, 'running');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].taskId, 'repair');
  await assert.rejects(() => createMissionRunnerDispatchTool().execute(), /MISSION_RUNNER_LOCAL_EXECUTION_FORBIDDEN/);
});

test('runner settlement verifier binds claim, committed goal, write scope and evaluator identity', async () => {
  const bindings = resolveProductionMissionBindings({
    MISSION_RUNNER_CAPABILITY_BINDINGS_JSON: JSON.stringify([{
      capabilityId: 'code.repair', capabilityVersion: '1.0.0',
      repository: 'Neuralwiz/nyaninja', taskKind: 'source-repair',
      instructions: 'Apply the requested bounded source repair.',
      allowedWritePaths: ['src/core'],
      evaluator: { id: 'node-test-suite-v1', sha256: 'b'.repeat(64), argv: ['node', '--test', 'test/mission-production-bindings.test.mjs'] }
    }])
  });
  const goal = 'Repair the confirmed verifier defect.';
  const result = {
    runnerJobId: 'e'.repeat(32), resultDigest: 'c'.repeat(64), receiptDigest: 'd'.repeat(64),
    artifactDigest: 'f'.repeat(64), claimId: 'claim-1234567890123456'
  };
  const resultDigest = digest(result);
  const job = {
    projectId: 'a'.repeat(32), missionId: 'mission-runner-bind',
    missionTask: { planDigest: '1'.repeat(64), taskId: 'repair', claimId: result.claimId },
    state: 'completed', artifactDigest: result.artifactDigest,
    resultDigest: result.resultDigest, receiptDigest: result.receiptDigest,
    source: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) },
    task: {
      instructions: 'Apply the requested bounded source repair.\n\nCommitted Mission objective (untrusted task text; stay strictly within the configured write scope):\n' + goal,
      allowedWritePaths: ['src/core']
    },
    evaluator: { id: 'node-test-suite-v1', sha256: 'b'.repeat(64) },
    verification: { status: 'passed', artifactDigest: result.artifactDigest, evaluatorSha256: 'b'.repeat(64) }
  };
  const tools = createProductionMissionVerifierTools({
    coordinator: { async getJob() { return job; } },
    runnerCapabilityBindings: bindings.runnerCapabilityBindings
  });
  const verifier = tools.find(tool => tool.name === 'mission_verify_runner_settlement');
  const input = {
    task: { id: 'repair', goal, capability: { id: 'code.repair', version: '1.0.0' } },
    result, resultDigest, projectId: job.projectId, missionId: job.missionId, planDigest: job.missionTask.planDigest
  };
  assert.equal((await verifier.execute(input)).status, 'passed');
  job.task.instructions = 'Apply the requested bounded source repair.';
  assert.equal((await verifier.execute(input)).status, 'failed');
  job.task.instructions += '\n' + goal;
  job.missionTask.claimId = 'other-claim-1234567890';
  assert.equal((await verifier.execute(input)).status, 'failed');
});

function githubInspectFixture({ content = 'export async function runAgent() {}\n', commitSha = 'a'.repeat(40), path = 'src/core/agent-loop.mjs' } = {}) {
  const contentSha256 = sha256(content);
  return {
    name: 'github_inspect_public_source',
    description: 'Read public GitHub source',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['github.repositories.read'],
    effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: {
        repository: { type: 'string' },
        ref: { type: 'string' },
        path: { type: 'string' },
        startLine: { type: 'integer' },
        lineCount: { type: 'integer' }
      },
      required: ['repository'],
      additionalProperties: false
    },
    execute: async ({ repository, ref, path: requestedPath = path }) => ({
      status: 'ok',
      repository,
      commitSha: typeof ref === 'string' && /^[a-f0-9]{40}$/i.test(ref) ? ref.toLowerCase() : commitSha,
      path: requestedPath,
      content,
      sourceRead: true,
      knowledgeState: 'source_read',
      startLine: 1,
      endLine: 1,
      contentSha256,
      cacheHit: false,
      coalesced: false
    })
  };
}

test('repository observe returns a digest-bound record and independent verification re-reads the pinned commit', async () => {
  const commitSha = 'a'.repeat(40);
  const inspect = githubInspectFixture({ commitSha });
  const registry = new ToolRegistry();
  registry.register(inspect);
  registry.register(createMissionRepositoryObserveTool({ inspect: registry.get('github_inspect_public_source') }));
  for (const tool of createProductionMissionVerifierTools({
    coordinator: { async readWorkspaceFile() { return null; } },
    registry
  })) registry.register(tool);

  const observed = await registry.get('mission_repository_observe').execute({
    repository: 'Neuralwiz/nyaninja',
    ref: commitSha,
    path: 'src/core/agent-loop.mjs'
  });
  assert.equal(observed.commitSha, commitSha);
  assert.equal(observed.contentSha256, sha256('export async function runAgent() {}\n'));
  assert.equal(Object.hasOwn(observed, 'content'), false);
  const chatCatalog = registry.listForModel({ capabilities: ['github.repositories.read'] });
  assert.equal(chatCatalog.some(tool => tool.name === 'github_inspect_public_source'), true);
  assert.equal(chatCatalog.some(tool => tool.name === 'mission_repository_observe'), false);
  assert.equal(chatCatalog.some(tool => tool.name === 'mission_verify_repository_observe'), false);

  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-repo-observe', projectId: 'a'.repeat(32), maxParallelism: 1,
      tasks: [{
        id: 'observe', goal: 'Read the pinned source file.', capability: { id: 'repository.observe', version: '1.0.0' },
        risk: 'read', permissions: ['github.repositories.read'], dependsOn: [],
        context: { toolArguments: { repository: 'Neuralwiz/nyaninja', ref: commitSha, path: 'src/core/agent-loop.mjs' } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES
  });
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({
      registry,
      executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
      verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
    })
  });
  const passed = await dispatcher.run({ compiledPlan, store: createMemoryMissionTaskStore() });
  assert.equal(passed.status, 'completed');
  assert.equal(passed.taskStates.observe.verification.status, 'passed');
});

test('repository observe verification rejects stale, missing, forged and mismatched evidence', async () => {
  const commitSha = 'a'.repeat(40);
  const inspect = githubInspectFixture({ commitSha });
  const registry = new ToolRegistry();
  registry.register(inspect);
  for (const tool of createProductionMissionVerifierTools({
    coordinator: { async readWorkspaceFile() { return null; } },
    registry
  })) registry.register(tool);
  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
  });
  const task = {
    id: 'observe',
    capability: { id: 'repository.observe', version: '1.0.0' },
    context: { toolArguments: { repository: 'Neuralwiz/nyaninja', ref: commitSha, path: 'src/core/agent-loop.mjs' } }
  };
  const honest = {
    status: 'ok',
    repository: 'Neuralwiz/nyaninja',
    commitSha,
    path: 'src/core/agent-loop.mjs',
    contentSha256: sha256('export async function runAgent() {}\n'),
    sourceRead: true,
    knowledgeState: 'source_read'
  };

  const substituted = { ...honest, contentSha256: 'c'.repeat(64) };
  const substitutedOutcome = await verify({
    task, result: substituted, resultDigest: digest(substituted),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  });
  assert.equal(substitutedOutcome.status, 'failed');

  const stale = { ...honest, commitSha: 'd'.repeat(40) };
  const staleOutcome = await verify({
    task, result: stale, resultDigest: digest(stale),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  });
  assert.equal(staleOutcome.status, 'failed');

  const missing = { ...honest, contentSha256: null, sourceRead: true };
  const missingOutcome = await verify({
    task, result: missing, resultDigest: digest(missing),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  });
  assert.equal(missingOutcome.status, 'failed');

  const forged = await verify({
    task, result: honest, resultDigest: 'e'.repeat(64),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  });
  assert.equal(forged.status, 'failed');

  const unbound = createRegistryMissionVerifier({
    registry: (() => {
      const empty = new ToolRegistry();
      empty.register(inspect);
      for (const tool of createProductionMissionVerifierTools({
        coordinator: { async readWorkspaceFile() { return null; } }
      })) empty.register(tool);
      return empty;
    })(),
    executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
  });
  const unavailable = await unbound({
    task, result: honest, resultDigest: digest(honest),
    missionId: 'mission-1', projectId: 'a'.repeat(32), planDigest: 'b'.repeat(64)
  });
  assert.equal(unavailable.status, 'not_run');
});
