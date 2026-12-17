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


test('assigned specialist can use only the fenced Mission message channel alongside its exact task tool', async () => {
  const messages = [];
  let modelCalls = 0;
  const messageTool = {
    name: 'mission_agent_message', version: '1.0.0',
    description: 'Send or read a typed Mission team message.',
    risk: 'write',
    capabilities: ['mission.journal.append', 'mission.journal.read'],
    effects: ['mission_journal_append'],
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['send', 'inbox'] },
        toAgentId: { type: 'string' },
        kind: { type: 'string' },
        content: { type: 'string' },
        threadId: { type: 'string' },
        taskId: { type: 'string' }
      },
      required: ['action'], additionalProperties: false
    },
    execute: async (messageArgs, context) => {
      messages.push({ args: messageArgs, context });
      return { status: 'sent', messageId: 'message-1' };
    }
  };
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    messageToolFactory: async ({ worker: assignedWorker, taskId }) => {
      assert.equal(assignedWorker.id, worker.id);
      assert.equal(taskId, task.id);
      return messageTool;
    },
    modelFactory: async () => ({
      provider: 'test', model: 'worker-test',
      complete: async request => {
        modelCalls++;
        assert.equal(request.tools.length, 2);
        if (modelCalls === 1) return {
          kind: 'tool_calls',
          calls: [
            {
              id: 'message-call-1', name: 'mission_agent_message',
              arguments: {
                action: 'send', toAgentId: 'analyst', kind: 'question',
                content: 'Can you review the source finding?',
                threadId: 'thread-1'
              }
            },
            { id: 'worker-call-1', name: 'read_status', arguments: args }
          ]
        };
        return { kind: 'final', text: 'I sent a review question and inspected the status.' };
      }
    })
  });
  const result = await runtime.executeTask(input());
  assert.deepEqual(result, { status: 'healthy' });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].args.taskId, task.id);
  assert.equal(messages[0].context.taskId, task.id);
  assert.equal(messages[0].args.toAgentId, 'analyst');
});


test('specialist cannot bind a Mission message to another worker task', async () => {
  let messageExecutions = 0;
  let modelCalls = 0;
  const messageTool = {
    name: 'mission_agent_message', version: '1.0.0', description: 'Typed Mission messaging.',
    risk: 'write', capabilities: ['mission.journal.append', 'mission.journal.read'],
    effects: ['mission_journal_append'],
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string' }, taskId: { type: 'string' } },
      required: ['action'], additionalProperties: false
    },
    execute: async () => { messageExecutions++; return { status: 'sent' }; }
  };
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    messageToolFactory: async () => messageTool,
    modelFactory: async () => ({
      provider: 'test', model: 'worker-test',
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) return {
          kind: 'tool_calls',
          calls: [
            {
              id: 'spoofed-message', name: 'mission_agent_message',
              arguments: { action: 'inbox', taskId: 'another-workers-task' }
            },
            { id: 'worker-call-1', name: 'read_status', arguments: args }
          ]
        };
        return { kind: 'final', text: 'I inspected the assigned task; the cross-task inbox request was denied.' };
      }
    })
  });
  const result = await runtime.executeTask(input());
  assert.deepEqual(result, { status: 'healthy' });
  assert.equal(messageExecutions, 0);
});
