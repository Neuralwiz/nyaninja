import test from 'node:test';
import assert from 'node:assert/strict';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';

test('active plan and recent strategy reorder only the authorized contracts', () => {
  const tools = [{ name: 'game_build' }, { name: 'workspace_reconcile', description: 'avstämning' }, { name: 'inspect' }];
  const context = { goal: 'game', mission: { plan: [{ status: 'in_progress', title: 'avstämning' }] } };
  assert.equal(focusMissionTools(tools, context)[0], tools[1]);
  context.receipts = [{ kind: 'tool', name: tools[1].name, status: 'failed' }];
  assert.equal(focusMissionTools(tools, context)[0], tools[0]);
  context.receipts.push({ kind: 'strategy', name: 'adaptive.strategy_decision', status: 'ok', output: { selected: { toolName: 'inspect' } } });
  assert.equal(focusMissionTools(tools, context)[0], tools[2]);
  context.receipts.at(-1).output.selected.toolName = 'unauthorized';
  assert.deepEqual(focusMissionTools(tools, context), tools);
});

import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createWorkspaceReconcileTool } from '../src/tools/workspace-reconcile.mjs';

test('ordinary agent loop presents the relevant workspace tool without granting hidden access', async () => {
  const registry = new ToolRegistry();
  for (const name of ['game_probe', 'private_probe']) registry.register({
    name, risk: 'read', description: 'Observe a probe',
    capabilities: [name === 'game_probe' ? 'workspace.read' : 'private.read'], execute: async () => ({})
  });
  registry.register(createWorkspaceReconcileTool({}));
  let presented;
  await runAgent({ runId: 'financial-focus', goal: 'Gör avstämning av leverantörer',
    registry, toolCapabilities: ['workspace.read'], authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: { complete: async ({ tools }) => {
      presented = tools.map(tool => tool.name);
      return { kind: 'final', text: 'Underlag saknas.' };
    } }, policy: runPolicy({ maxSteps: 1 }) });
  assert.deepEqual(presented, ['workspace_reconcile', 'game_probe']);
});
