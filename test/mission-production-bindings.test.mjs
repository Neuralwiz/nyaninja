import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalJson } from '../src/core/journal.mjs';
import { createRegistryMissionVerifier } from '../src/core/mission-commander-bridge.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  PRODUCTION_MISSION_TOOL_BINDINGS,
  PRODUCTION_MISSION_VERIFIER_BINDINGS,
  createProductionMissionVerifierTools,
  resolveProductionMissionBindings
} from '../src/runner/mission-production-bindings.mjs';
import { publicRepairControlEnvironment } from '../src/runner/worker-environment.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function workspaceCoordinator(files) {
  const store = new Map(files.map(file => [file.path, { ...file }]));
  return {
    async listWorkspaceFiles() {
      return [...store.values()].map(file => ({ path: file.path, sha256: file.sha256, size: file.content.length, version: 1 }));
    },
    async readWorkspaceFile({ path }) {
      const file = store.get(path);
      if (!file) return null;
      return { path, sha256: file.sha256, content: file.content, size: file.content.length, version: 1 };
    }
  };
}

test('production Mission bindings stay fail-closed without inventing tools', () => {
  const defaults = resolveProductionMissionBindings({});
  assert.equal(defaults.executionBindings.length, 4);
  assert.equal(defaults.verifierBindings.length, 4);
  assert.equal(defaults.executionBindings.every((binding, index) =>
    binding.toolName !== defaults.verifierBindings[index].toolName), true);
  const overridden = resolveProductionMissionBindings({
    MISSION_TOOL_BINDINGS_JSON: JSON.stringify([{ capabilityId: 'workspace.read', capabilityVersion: '1.0.0', toolName: 'workspace_read_file' }])
  });
  assert.equal(overridden.executionBindings[0].toolName, 'workspace_read_file');
  assert.throws(() => resolveProductionMissionBindings({ MISSION_TOOL_BINDINGS_JSON: '{' }), /MISSION_TOOL_BINDINGS_JSON_INVALID/);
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
  const sha = createHash('sha256').update(content).digest('hex');
  const coordinator = workspaceCoordinator([{ path: 'src/ok.mjs', content, sha256: sha }]);
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read', version: '1.0.0',
    capabilities: ['workspace.read'], execute: async () => ({ path: 'src/ok.mjs', sha256: sha, content })
  });
  for (const tool of createProductionMissionVerifierTools({ coordinator })) registry.register(tool);

  const verify = createRegistryMissionVerifier({
    registry,
    executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
    verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS
  });
  const result = { path: 'src/ok.mjs', sha256: sha, content };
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
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /typeof projectCoordinator\.createOwnerPermit === 'function'/);
  assert.match(source, /typeof projectCoordinator\.consumeOwnerPermit === 'function'/);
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

test('deletion verification requires a successful independent inventory read', async () => {
  const result = { applied: true, status: 'applied', files: [{ op: 'delete', path: 'src/old.mjs' }] };
  const input = { result, resultDigest: digest(result) };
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
