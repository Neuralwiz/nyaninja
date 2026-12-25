#!/usr/bin/env node
import { performance } from 'node:perf_hooks';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { projectToolCapabilities } from '../src/core/capability-projection.mjs';
import { bindScopedToolRegistry } from '../src/runner/chat-capability-scope.mjs';
import { createLazyExecutionAgent } from '../src/runner/lazy-execution-agent.mjs';

const makeTool = index => ({
  name: 'tool_' + String(index).padStart(3, '0'),
  risk: 'read',
  description: 'Observe capability ' + index + ' for workspace source inspection and verification',
  capabilities: [index % 2 ? 'workspace.read' : 'web.read'],
  effects: ['workspace.read'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  execute: async () => ({ ok: true })
});

function time(label, fn) {
  const start = performance.now();
  const value = fn();
  return { label, ms: Number((performance.now() - start).toFixed(3)), value };
}

const tools = Array.from({ length: 108 }, (_, index) => makeTool(index));
const full = new ToolRegistry();
const registerFull = time('registerFull', () => {
  for (const tool of tools) full.register(tool);
  return full.names().length;
});
const listed = full.listForModel();
const descriptors = full.listDescriptors();
const project = time('project', () => projectToolCapabilities(descriptors));
const retrieve = time('retrieve', () => project.value.retrieve({
  goal: 'Läs workspace source och verifiera',
  requiredCapabilities: ['workspace.read'],
  knowledgeGaps: ['source_not_read']
}));
const focus = time('focus', () => focusMissionTools(listed, {
  goal: 'Läs src/core/agent-loop.mjs och verifiera testerna'
}));
const simple = bindScopedToolRegistry(new ToolRegistry(), 'none');
const registerSimple = time('registerSimple', () => {
  for (const tool of tools) simple.register(tool);
  return simple.names().length;
});
let binds = 0;
const lazy = createLazyExecutionAgent({
  getByName() {
    binds += 1;
    return { observeComputer() { return true; } };
  }
}, 'exec-' + 'c'.repeat(64));
const discovery = time('lazyDiscovery', () => Boolean(lazy));

const schemaChars = JSON.stringify(listed.map(tool => ({
  name: tool.name, description: tool.description, parameters: tool.inputSchema
}))).length;

console.log(JSON.stringify({
  schema: 'nyaninja/capability-dispatch-measurement/v1',
  registerFullMs: registerFull.ms,
  registeredFull: registerFull.value,
  registerSimpleMs: registerSimple.ms,
  registeredSimple: registerSimple.value,
  projectMs: project.ms,
  retrieveMs: retrieve.ms,
  retrieved: retrieve.value.length,
  focusMs: focus.ms,
  focused: focus.value.length,
  schemaChars,
  lazyBindsBeforeUse: binds,
  lazyDiscoveryMs: discovery.ms
}, null, 2));
