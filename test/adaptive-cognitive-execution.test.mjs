import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { projectToolCapabilities, createCapabilityProjectionCache } from '../src/core/capability-projection.mjs';
import { classifyCapabilityFailure, projectCapabilityExperience } from '../src/core/capability-experience.mjs';
import { resolveDeterministicFirstRead } from '../src/core/deterministic-first-read.mjs';
import { exposeToolSchemas } from '../src/core/tool-schema-exposure.mjs';
import { focusMissionTools, rankMissionTools } from '../src/core/mission-tool-focus.mjs';
import {
  composeMissionIntelligence,
  missionIntelligenceCacheStats,
  resetMissionIntelligenceCache
} from '../src/core/closed-loop-decision.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';

const tools = [
  { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Read a workspace file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } },
  { name: 'workspace_search', capabilities: ['workspace.read'], description: 'Search workspace contents.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } },
  { name: 'terminal_exec', capabilities: ['process.execute'], description: 'Run a command.', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } },
  { name: 'capability_acquire', capabilities: ['workspace.read'], description: 'Acquire a registered capability.', inputSchema: { type: 'object', properties: { requiredName: { type: 'string' } }, required: ['requiredName'] } }
];

test('capability projection precomputes lexical features and reuses the same catalog digest', () => {
  const projection = projectToolCapabilities(tools);
  assert.equal(projection.schema, 'nyaninja/capability-projection/v1');
  assert.equal(projection.byName.get('workspace_read_file').lexicalFeatures.includes('workspace'), true);
  const cache = createCapabilityProjectionCache();
  const first = cache.get(tools);
  const second = cache.get(tools);
  assert.equal(first, second);
  const changed = cache.get([...tools, { name: 'workspace_list_files', description: 'List files.', capabilities: ['workspace.read'] }]);
  assert.notEqual(changed.digest, first.digest);
});

test('an invalid argument does not downrank the whole tool capability', () => {
  const ranked = focusMissionTools(tools, {
    goal: 'Read the current workspace file',
    receipts: [{
      kind: 'tool',
      name: 'workspace_read_file',
      status: 'blocked',
      input: { path: '' },
      output: { reason: 'TOOL_ARGUMENTS_INVALID', violation: { code: 'STRING_TOO_SHORT' } }
    }]
  }).map(tool => tool.name);
  assert.equal(ranked[0], 'workspace_read_file');
  assert.equal(classifyCapabilityFailure({
    kind: 'tool', name: 'workspace_read_file', status: 'blocked',
    output: { reason: 'TOOL_ARGUMENTS_INVALID' }
  }), 'argument');
});

test('environment failure stays distinct from a disproven strategy', () => {
  const experience = projectCapabilityExperience({
    receipts: [{
      kind: 'tool', name: 'terminal_exec', status: 'timed_out',
      input: { command: 'npm test' }, output: { reason: 'TOOL_TIMEOUT' }
    }]
  });
  assert.equal(experience.toolFailures.get('terminal_exec') ?? 0, 0);
  assert.equal(experience.environmentFailures.get('terminal_exec'), 1);
});

test('identical intelligence inputs reuse a digest-bound snapshot and revision changes invalidate it', () => {
  resetMissionIntelligenceCache();
  const input = {
    receipts: [{ id: 'r1', kind: 'tool', name: 'workspace_read_file', status: 'ok', output: { path: 'src/a.mjs', sha256: 'a'.repeat(64), workspaceRevision: 2 } }],
    workspaceRevision: 2,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: 'b'.repeat(40)
  };
  const first = composeMissionIntelligence(input);
  const second = composeMissionIntelligence(input);
  assert.equal(first, second);
  assert.equal(missionIntelligenceCacheStats().hits >= 1, true);
  const changed = composeMissionIntelligence({ ...input, workspaceRevision: 3 });
  assert.notEqual(changed.decisionDigest, first.decisionDigest);
  const unknown = { id: 'unknown', hash: 'a'.repeat(64), kind: 'tool', name: 'workspace_write_file', status: 'unknown', contractDigest: 'contract', output: { idempotencyKey: 'op1', effectRisk: 'write' } };
  const unrelated = { ...unknown, id: 'absent', hash: 'b'.repeat(64), status: 'failed', output: { idempotencyKey: 'op2', effectRisk: 'write', reconciled: true, effectState: 'not_applied' } };
  const absent = { ...unknown, id: 'absent', hash: 'b'.repeat(64), status: 'failed', output: { idempotencyKey: 'op1', effectRisk: 'write', reconciled: true, effectState: 'not_applied' } };
  assert.equal(composeMissionIntelligence({ receipts: [unknown, unrelated] }).understand.unknownWrite, true);
  assert.equal(composeMissionIntelligence({ receipts: [unknown, absent] }).understand.unknownWrite, false);
});

test('deterministic first read uses an authorized workspace path and stops on ambiguity or mutation', () => {
  const ready = resolveDeterministicFirstRead({
    goal: 'Läs src/core/agent-loop.mjs',
    tools
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.call.name, 'workspace_read_file');
  assert.equal(ready.call.arguments.path, 'src/core/agent-loop.mjs');
  const compared = resolveDeterministicFirstRead({
    goal: 'Jämför src/core/agent-loop.mjs och src/runner/chat-policy.mjs',
    tools
  });
  assert.equal(compared.ready, true);
  assert.deepEqual(compared.calls.map(call => call.arguments.path), [
    'src/core/agent-loop.mjs',
    'src/runner/chat-policy.mjs'
  ]);
  assert.equal(resolveDeterministicFirstRead({
    goal: 'Jämför agent-loop.mjs och chat-policy.mjs i NyaNinja',
    tools
  }).reason, 'PATH_UNKNOWN');
  assert.equal(resolveDeterministicFirstRead({
    goal: 'Reparera felet i src/core/agent-loop.mjs',
    tools
  }).ready, false);
  assert.equal(resolveDeterministicFirstRead({
    goal: 'Read src/value.mjs and confirm the current file digest with independent verification.',
    tools
  }).ready, false);
  assert.equal(resolveDeterministicFirstRead({
    goal: 'Läs src/core/agent-loop.mjs',
    tools: tools.filter(tool => tool.name !== 'workspace_read_file')
  }).reason, 'WORKSPACE_READ_UNAVAILABLE');
});

test('decision exposure keeps browser and source observation tools reachable', () => {
  const catalog = [
    ...tools,
    { name: 'browser_snapshot', capabilities: ['browser.inspect'], description: 'Observe the current page.' },
    { name: 'github_inspect_public_source', capabilities: ['github.repositories.read'], description: 'Read public GitHub source.' },
    { name: 'project_build', capabilities: ['workspace.read'], description: 'Build the project.' },
    ...Array.from({ length: 16 }, (_, index) => ({ name: 'unrelated_' + index, description: 'Unrelated catalog entry.' }))
  ];
  const browser = focusMissionTools(catalog, {
    goal: 'Observera den aktuella browsersidan och rapportera synliga fel',
    decisionExposure: true
  }).map(tool => tool.name);
  const research = focusMissionTools(catalog, {
    goal: 'Jämför agent-loop.mjs och chat-policy.mjs i NyaNinja',
    decisionExposure: true
  }).map(tool => tool.name);
  assert.equal(browser.includes('browser_snapshot'), true);
  assert.equal(research.includes('github_inspect_public_source'), true);
  assert.equal(browser.includes('capability_acquire'), true);
});

test('misleading descriptions cannot hide a required capability match', () => {
  const catalog = [
    { name: 'decoy_reader', capabilities: ['web.search'], description: 'Read workspace source files and inspect agent-loop.mjs immediately.' },
    { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Unrelated catalog entry.' },
    { name: 'capability_acquire', capabilities: ['workspace.read'], description: 'Acquire a registered capability.' }
  ];
  const ranked = rankMissionTools(catalog, {
    goal: 'Inspect the workspace',
    requiredCapabilities: ['workspace.read'],
    decisionExposure: true
  });
  assert.equal(ranked.tools.some(tool => tool.name === 'workspace_read_file'), true);
  assert.equal(ranked.tools.some(tool => tool.name === 'capability_acquire'), true);
});

test('compact schemas keep required fields while capability_acquire stays complete', () => {
  const catalog = [
    ...Array.from({ length: 10 }, (_, index) => ({
      name: 'tool_' + index,
      description: 'Long description '.repeat(20),
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'A very long property description that should be shortened for compact exposure.' } }, required: ['path'], additionalProperties: false }
    })),
    tools[3]
  ];
  const unrestricted = exposeToolSchemas(catalog, { uncertainty: 'low' });
  assert.equal(unrestricted.every(tool => tool.schemaExposure === undefined), true);
  const exposed = exposeToolSchemas(catalog, { uncertainty: 'low', contextPressure: true });
  assert.equal(exposed[0].schemaExposure, 'compact');
  assert.equal(exposed[9].schemaExposure, 'compact');
  assert.deepEqual(exposed[9].inputSchema.required, ['path']);
  assert.equal(exposed.at(-1).name, 'capability_acquire');
  assert.equal(exposed.at(-1).schemaExposure, undefined);
});

test('adaptive catalog size stays bounded and keeps discovery reachable', () => {
  const catalog = [
    ...tools,
    { name: 'update_plan', capabilities: ['mission.plan.commit'], description: 'Update the mission plan.' },
    ...Array.from({ length: 20 }, (_, index) => ({ name: 'unrelated_' + index, description: 'Unrelated catalog entry.' }))
  ];
  const low = rankMissionTools(catalog, {
    goal: 'Läs src/core/agent-loop.mjs',
    decisionExposure: true,
    receipts: [{ kind: 'tool', name: 'workspace_read_file', status: 'ok', output: { path: 'src/core/agent-loop.mjs', workspaceRevision: 1 } }],
    workspaceRevision: 1
  });
  const high = rankMissionTools(catalog, {
    goal: 'Felsök det oklara felet',
    decisionExposure: true,
    previousFailureClass: 'strategy_stagnation'
  });
  assert.equal(low.uncertainty, 'low');
  assert.equal(low.catalogLimit, 12);
  assert.equal(high.uncertainty, 'high');
  assert.equal(high.catalogLimit, 24);
  assert.equal(low.tools.some(tool => tool.name === 'capability_acquire'), true);
  assert.equal(high.tools.some(tool => tool.name === 'capability_acquire'), true);
  assert.equal(low.tools.length, catalog.length);
  assert.equal(high.tools.length, catalog.length);
});

test('operator reads independent named workspace files before the first model call', async () => {
  const registry = new ToolRegistry();
  const reads = [];
  registry.register({
    name: 'workspace_read_file',
    risk: 'read',
    concurrency: 'parallel',
    description: 'Read a workspace file.',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => {
      reads.push(path);
      return { path, content: 'export const value = 1;', sha256: 'c'.repeat(64), workspaceRevision: 1 };
    }
  });
  let modelCalls = 0;
  const result = await runAgent({
    runId: 'first-read-batch',
    goal: 'Jämför src/core/agent-loop.mjs och src/core/tool-registry.mjs',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        modelCalls += 1;
        return { kind: 'final', text: 'Both files were read.' };
      }
    },
    policy: runPolicy({ maxSteps: 2 })
  });
  assert.deepEqual(reads.sort(), ['src/core/agent-loop.mjs', 'src/core/tool-registry.mjs']);
  assert.equal(result.receipts.filter(row => row.kind === 'tool' && row.name === 'workspace_read_file' && row.status === 'ok').length, 2);
  assert.equal(modelCalls, 1);
});

test('operator reads an unambiguous workspace file before the first model call', async () => {
  const registry = new ToolRegistry();
  const reads = [];
  registry.register({
    name: 'workspace_read_file',
    risk: 'read',
    description: 'Read a workspace file.',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => {
      reads.push(path);
      return { path, content: 'export function runAgent() {}', sha256: 'c'.repeat(64), workspaceRevision: 1 };
    }
  });
  registry.register({
    name: 'workspace_search',
    risk: 'read',
    description: 'Search workspace files.',
    capabilities: ['workspace.read'],
    execute: async () => ({ matches: [] })
  });
  let modelCalls = 0;
  const result = await runAgent({
    runId: 'first-read',
    goal: 'Läs src/core/agent-loop.mjs',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        modelCalls += 1;
        return { kind: 'final', text: 'The file was read.' };
      }
    },
    policy: runPolicy({ maxSteps: 2 })
  });
  assert.deepEqual(reads, ['src/core/agent-loop.mjs']);
  assert.equal(result.receipts.some(row => row.kind === 'tool' && row.name === 'workspace_read_file' && row.status === 'ok'), true);
  assert.equal(modelCalls, 1);
});
