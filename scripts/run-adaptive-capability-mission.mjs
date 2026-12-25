#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { acquireMissionCapability } from '../src/core/capability-acquisition.mjs';

const runtime = createNyaNinjaRuntime({
  runId: 'adaptive-capability-mission',
  projectId: 'nyaninja',
  missionId: 'capability-connection-audit'
});
const registry = new ToolRegistry();
const graph = runtime.getCapabilityGraph();
const paths = [...new Set(graph.capabilities.flatMap(node =>
  (node.evidence ?? []).filter(item => item.kind === 'source').map(item => item.ref)))];
const sourceFiles = [];
for (const path of paths) {
  sourceFiles.push({ path, content: await readFile(new URL('../' + path, import.meta.url), 'utf8') });
}

const acquired = await acquireMissionCapability({
  authorize: async () => ({ allowed: true }),
  requiredName: 'capability_connection_audit',
  registry,
  journal: runtime.journal,
  sourceRevision: 'local-workspace',
  expectedRevision: 'local-workspace',
  projectId: 'nyaninja'
});
if (acquired.status !== 'acquired') {
  console.error(JSON.stringify(acquired, null, 2));
  process.exit(1);
}
const audit = await registry.get('capability_connection_audit').execute({
  connections: graph.connections,
  sourcePaths: sourceFiles.map(file => file.path),
  sourceRevision: 'local-workspace',
  expectedRevision: 'local-workspace'
});
const reused = await acquireMissionCapability({
  authorize: async () => ({ allowed: true }),
  requiredName: 'capability_connection_audit',
  registry,
  journal: runtime.journal,
  sourceRevision: 'local-workspace',
  expectedRevision: 'local-workspace'
});
console.log(JSON.stringify({
  acquired: acquired.status,
  reused: reused.status,
  connectionCount: audit.connectionCount,
  sourcePresentCount: audit.sourcePresentCount,
  descriptiveOnlyCount: audit.descriptiveOnlyCount,
  descriptiveOnly: audit.connections.filter(row => row.status === 'descriptive_only').map(row => ({
    from: row.from, to: row.to, evidence: row.evidence
  })),
  modelCalls: 0,
  liveVerified: 'not_run'
}, null, 2));
