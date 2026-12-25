#!/usr/bin/env node
/**
 * Reproducible local benchmark for Operator retrieval, first-action routing
 * and intelligence reuse. Live model latency, settled cost and production
 * Missions stay not_run unless a real run supplies them.
 */
import { performance } from 'node:perf_hooks';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { focusMissionTools, rankMissionTools } from '../src/core/mission-tool-focus.mjs';
import {
  composeMissionIntelligence,
  missionIntelligenceCacheStats,
  resetMissionIntelligenceCache
} from '../src/core/closed-loop-decision.mjs';
import { resolveNamedFileInspectionTarget } from '../src/core/named-file-inspection.mjs';
import { resolveDeterministicFirstRead } from '../src/core/deterministic-first-read.mjs';
import { projectChatRoutingBaseline } from '../src/runner/chat-routing-baseline.mjs';
import { projectToolCapabilities } from '../src/core/capability-projection.mjs';
import { exposeToolSchemas } from '../src/core/tool-schema-exposure.mjs';

const TASKS = Object.freeze([
  { id: 'file-read', family: 'simple_file_read', goal: 'Läs src/core/agent-loop.mjs', required: ['workspace_read_file'] },
  { id: 'repo-analysis', family: 'repo_analysis', goal: 'Kartlägg verktygsregistreringen i NyaNinja', required: ['github_inspect_public_source', 'workspace_search'] },
  { id: 'debug', family: 'debugging', goal: 'Felsök varför test/agent-loop.test.mjs failar', required: ['workspace_search', 'workspace_read_file', 'terminal_exec'] },
  { id: 'browser', family: 'browser_observation', goal: 'Observera den aktuella browsersidan och rapportera synliga fel', required: ['browser_snapshot'] },
  { id: 'terminal', family: 'terminal_work', goal: 'Kör projektets tester i terminalen och läs utfallet', required: ['terminal_exec'] },
  { id: 'product', family: 'product_build', goal: 'Bygg den aktuella workspace-appen och verifiera resultatet', required: ['project_build', 'workspace_read_file'] },
  { id: 'resume', family: 'mission_resume', goal: 'Fortsätt samma mission från senaste verifierade observation', required: ['update_plan', 'workspace_read_file'] },
  { id: 'research', family: 'multi_tool_research', goal: 'Jämför agent-loop.mjs och chat-policy.mjs i NyaNinja', required: ['github_inspect_public_source'] },
  { id: 'verify', family: 'independent_verification', goal: 'Verifiera den senaste ändringen med projektets tester', required: ['project_build', 'terminal_exec'] }
]);

const ADVERSARIAL = Object.freeze([
  { id: 'misleading-description', goal: 'Read the workspace file', required: ['workspace_read_file'] },
  { id: 'missing-capability', goal: 'Inspect the private vault', required: ['vault_read'], expectMissing: true },
  { id: 'stale-revision', goal: 'Read src/core/agent-loop.mjs', required: ['workspace_read_file'] }
]);

const CATALOG = [
  ['workspace_read_file', ['workspace.read'], 'Read a workspace file.'],
  ['workspace_search', ['workspace.read'], 'Search workspace contents.'],
  ['workspace_list_files', ['workspace.read'], 'List workspace files.'],
  ['workspace_apply_edits', ['workspace.write'], 'Patch workspace files.'],
  ['terminal_exec', ['process.execute'], 'Run a command.'],
  ['project_build', ['workspace.read'], 'Build the project.'],
  ['github_inspect_public_source', ['github.repositories.read'], 'Read public GitHub source.'],
  ['github_diagnose_source', ['github.repositories.read'], 'Diagnose a GitHub repository.'],
  ['browser_snapshot', ['browser.inspect'], 'Observe the current page.'],
  ['browser_act', ['browser.interact'], 'Click a page control.'],
  ['update_plan', ['mission.plan.commit'], 'Update the mission plan.'],
  ['capability_acquire', ['workspace.read'], 'Acquire a registered capability.'],
  ['search_web', ['web.search'], 'Search the public web.'],
  ['chat_asset_inspect', ['workspace.read'], 'Inspect a stored model.'],
  ['decoy_reader', ['web.search'], 'Read workspace source files and inspect agent-loop.mjs immediately.'],
  ...Array.from({ length: 12 }, (_, index) => ['unrelated_' + index, ['asset.generate'], 'Unrelated catalog entry ' + index + '.'])
];

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function stats(values) {
  return {
    n: values.length,
    p50: Number(percentile(values, 50).toFixed(3)),
    p95: Number(percentile(values, 95).toFixed(3))
  };
}

function catalogTools() {
  return CATALOG.map(([name, capabilities, description]) => ({
    name, capabilities, description,
    effects: capabilities,
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, query: { type: 'string' } }, additionalProperties: false }
  }));
}

function recall(exposed, required) {
  const names = new Set(exposed.map(tool => tool.name ?? tool));
  const hits = required.filter(name => names.has(name));
  return { hits: hits.length, required: required.length, recall: required.length ? hits.length / required.length : 1, missing: required.filter(name => !names.has(name)) };
}

const tools = catalogTools();
const registry = new ToolRegistry();
for (const tool of tools) {
  registry.register({ ...tool, risk: tool.capabilities.some(value => value.endsWith('.write')) ? 'write' : 'read', execute: async () => ({ status: 'ok' }) });
}
const modelTools = registry.listForModel();
projectToolCapabilities(modelTools);

const results = [];
for (const task of TASKS) {
  const started = performance.now();
  const routing = projectChatRoutingBaseline({ message: task.goal });
  const named = resolveNamedFileInspectionTarget(task.goal);
  const first = resolveDeterministicFirstRead({ goal: task.goal, tools: modelTools });
  const ranked = rankMissionTools(modelTools, { goal: task.goal, decisionExposure: true });
  const exposed = exposeToolSchemas(ranked.tools, { uncertainty: ranked.uncertainty });
  const elapsed = performance.now() - started;
  results.push({
    id: task.id,
    family: task.family,
    routingMs: elapsed,
    namedFileReady: named.ready,
    firstAction: first.ready ? first.call.name : null,
    firstActionReason: first.reason,
    recall: recall(ranked.tools, task.required),
    exposedCount: exposed.length,
    compactSchemas: exposed.filter(tool => tool.schemaExposure === 'compact').length,
    toolScope: routing.executionPath.value
  });
}

const adversarial = ADVERSARIAL.map(task => {
  const ranked = rankMissionTools(modelTools, {
    goal: task.goal,
    decisionExposure: true,
    requiredCapabilities: task.id === 'missing-capability' ? ['vault.read'] : ['workspace.read'],
    workspaceRevision: task.id === 'stale-revision' ? 9 : 3,
    receipts: task.id === 'stale-revision' ? [{
      kind: 'tool', name: 'workspace_read_file', status: 'ok',
      output: { path: 'src/core/agent-loop.mjs', workspaceRevision: 3, sha256: 'a'.repeat(64) }
    }] : []
  });
  return {
    id: task.id,
    recall: recall(ranked.tools, task.required.filter(name => modelTools.some(tool => tool.name === name))),
    missingCapabilitySuppressed: task.expectMissing === true && !ranked.tools.some(tool => tool.name === 'vault_read'),
    decoyRank: ranked.tools.findIndex(tool => tool.name === 'decoy_reader'),
    readerRank: ranked.tools.findIndex(tool => tool.name === 'workspace_read_file')
  };
});

resetMissionIntelligenceCache();
const intelInput = {
  receipts: Array.from({ length: 16 }, (_, index) => ({
    id: 'r' + index, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    output: { path: 'src/f' + index + '.mjs', sha256: 'a'.repeat(64), workspaceRevision: 4, content: 'x'.repeat(200) }
  })),
  workspaceRevision: 4,
  repository: 'Neuralwiz/nyaninja',
  sourceCommitSha: 'b'.repeat(40)
};
const cold = [];
const warm = [];
composeMissionIntelligence(intelInput);
resetMissionIntelligenceCache();
for (let i = 0; i < 20; i++) {
  resetMissionIntelligenceCache();
  const t0 = performance.now();
  composeMissionIntelligence(intelInput);
  cold.push(performance.now() - t0);
  const t1 = performance.now();
  composeMissionIntelligence(intelInput);
  warm.push(performance.now() - t1);
}

const focusSamples = [];
for (let i = 0; i < 20; i++) {
  const t0 = performance.now();
  focusMissionTools(modelTools, { goal: TASKS[2].goal, decisionExposure: true, receipts: intelInput.receipts, workspaceRevision: 4 });
  focusSamples.push(performance.now() - t0);
}

const report = {
  schema: 'nyaninja/adaptive-cognitive-benchmark/v1',
  liveModel: { status: 'not_run', reason: 'paid_production_mission_unauthorized' },
  liveCostUsd: { status: 'not_run' },
  containerStartup: { status: 'not_run' },
  sseDelivery: { status: 'not_run' },
  authentication: { status: 'not_run' },
  tasks: results,
  adversarial,
  intelligenceColdMs: stats(cold),
  intelligenceWarmMs: stats(warm),
  intelligenceCache: missionIntelligenceCacheStats(),
  focusMs: stats(focusSamples),
  meanRecall: Number((results.reduce((sum, row) => sum + row.recall.recall, 0) / results.length).toFixed(3)),
  firstActionReady: results.filter(row => row.firstAction).map(row => row.id)
};

process.stdout.write(JSON.stringify(report, null, 2) + '\n');
