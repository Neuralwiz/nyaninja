import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createMissionWorkerModelExecutor } from '../src/core/mission-worker-model-executor.mjs';

const worker = Object.freeze({
  id: 'researcher', version: '1.0.0', role: 'Research specialist',
  mode: 'mission_worker', maxRisk: 'read', workspaceScope: 'none',
  independentReviewRequired: true
});
const args = { query: 'current project health' };
const task = {
  id: 'inspect-health', goal: 'Inspect the current project health.',
  risk: 'read', worker
};
const tool = {
  name: 'read_status', version: '1.0.0',
  description: 'Read project health status.',
  risk: 'read', capabilities: ['project.read'],
  effects: ['workspace.read'],
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false
  },
  outputSchema: {
    type: 'object',
    properties: { status: { type: 'string' } },
    required: ['status'],
    additionalProperties: false
  },
  execute: async () => ({ status: 'healthy' })
};
const input = (overrides = {}) => ({
  task, tool, args,
  executionContext: { missionId: 'mission-1', assertMissionRunFence: async () => true },
  missionId: 'mission-1', projectId: 'project-1',
  planDigest: 'a'.repeat(64), taskId: task.id, claimId: 'claim-1234567890123456',
  idempotencyKey: 'task_' + 'b'.repeat(40),
  ...overrides
});
const journal = () => new RunJournal({ runId: 'parent-run', store: memoryJournalStore() });

test('assigned specialist gets its own bounded model loop and exactly one assigned read tool', async () => {
  let modelCalls = 0;
  let executions = 0;
  let factoryCalls = 0;
  const registryTool = { ...tool, execute: async received => {
    executions++;
    assert.deepEqual(received, args);
    return { status: 'healthy' };
  } };
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    modelFactory: async identity => {
      factoryCalls++;
      assert.equal(identity.worker.id, worker.id);
      assert.equal(identity.taskId, task.id);
      return {
        provider: 'test', model: 'worker-test',
        complete: async request => {
          modelCalls++;
          assert.equal(request.tools.length, 1);
          assert.equal(request.tools[0].name, 'read_status');
          if (modelCalls === 1) {
            return { kind: 'tool_calls', calls: [{ id: 'worker-call-1', name: 'read_status', arguments: args }] };
          }
          return { kind: 'final', text: 'The project health tool reports healthy.' };
        }
      };
    }
  });
  const result = await runtime.executeTask(input({ tool: registryTool }));
  assert.deepEqual(result, { status: 'healthy' });
  assert.equal(factoryCalls, 1);
  assert.equal(modelCalls, 2);
  assert.equal(executions, 1);
});

test('specialist cannot change the committed tool arguments or execute a second tool', async () => {
  let executions = 0;
  let modelCalls = 0;
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    modelFactory: async () => ({
      provider: 'test', model: 'worker-test',
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [{
            id: 'worker-call-1', name: 'read_status',
            arguments: { query: 'different query' }
          }] };
        }
        return { kind: 'final', text: 'No tool result was produced.' };
      }
    })
  });
  await assert.rejects(() => runtime.executeTask(input({
    tool: { ...tool, execute: async () => { executions++; return { status: 'healthy' }; } }
  })), { message: 'MISSION_WORKER_TOOL_NOT_EXECUTED' });
  assert.equal(executions, 0);
});

test('worker model executor refuses write and external tasks before creating a model', async () => {
  let factoryCalls = 0;
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    modelFactory: async () => { factoryCalls++; return { complete: async () => ({ kind: 'final', text: 'no' }) }; }
  });
  await assert.rejects(() => runtime.executeTask(input({
    task: { ...task, risk: 'write' },
    tool: { ...tool, risk: 'write', effects: ['workspace.write'] }
  })), { message: 'MISSION_WORKER_MODEL_TASK_MUST_BE_READ_ONLY' });
  await assert.rejects(() => runtime.executeTask(input({
    task: { ...task, risk: 'external' },
    tool: { ...tool, risk: 'external', effects: ['network.write'] }
  })), { message: 'MISSION_WORKER_MODEL_TASK_MUST_BE_READ_ONLY' });
  assert.equal(factoryCalls, 0);
});
