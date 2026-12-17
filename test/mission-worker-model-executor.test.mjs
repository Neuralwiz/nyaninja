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
  })), { message: 'MISSION_WORKER_MODEL_TASK_SCOPE_UNSUPPORTED' });
  await assert.rejects(() => runtime.executeTask(input({
    task: { ...task, risk: 'external' },
    tool: { ...tool, risk: 'external', effects: ['network.write'] }
  })), { message: 'MISSION_WORKER_MODEL_TASK_SCOPE_UNSUPPORTED' });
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


test('assigned coding specialist proposes one bounded edit batch against its pinned task snapshot', async () => {
  const writeWorker = {
    id: 'builder', version: '1.0.0', role: 'Isolated coding specialist',
    maxRisk: 'write', workspaceScope: 'task_snapshot'
  };
  const writeTask = {
    id: 'edit-source', goal: 'Add a safe greeting helper.',
    risk: 'write', permissions: ['workspace.write'],
    context: { workspaceFiles: ['src/example.mjs'] },
    worker: writeWorker
  };
  const baseContent = 'export const value = 1;\n';
  const baseHash = 'c'.repeat(64);
  const taskWorkspace = {
    schema: 'nyaninja/mission-task-workspace/v1',
    missionId: 'mission-1', taskId: writeTask.id, planDigest: 'a'.repeat(64),
    snapshot: { files: [{ path: 'src/example.mjs', content: baseContent, sha256: baseHash }] }
  };
  const proposed = {
    edits: [{
      path: 'src/example.mjs', expected_sha256: baseHash,
      new_content: "export const value = 1;\nexport const greet = () => 'hello';\n"
    }]
  };
  const writeTool = {
    name: 'workspace_apply_edits', version: '1.0.0',
    description: 'Propose snapshot-bound workspace edits.',
    risk: 'write', capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        edits: {
          type: 'array', minItems: 1, maxItems: 24,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              expected_sha256: { type: ['string', 'null'] },
              new_content: { type: 'string' }
            },
            required: ['path', 'expected_sha256', 'new_content'],
            additionalProperties: false
          }
        }
      },
      required: ['edits'], additionalProperties: false
    },
    outputSchema: {
      type: 'object', properties: { status: { type: 'string' } },
      required: ['status'], additionalProperties: false
    },
    execute: async () => { throw new Error('shared workspace tool must never execute'); }
  };
  let adapterCalls = 0;
  let modelCalls = 0;
  const candidate = {
    output: { status: 'candidate_ready' },
    edits: [{ path: 'src/example.mjs', op: 'replace', expectedSha256: baseHash, content: proposed.edits[0].new_content }],
    reviewCandidate: async () => ({ status: 'passed' })
  };
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    modelFactory: async identity => {
      assert.equal(identity.worker.id, writeWorker.id);
      return {
        provider: 'test', model: 'coding-worker-test',
        complete: async request => {
          modelCalls++;
          assert.equal(request.tools.length, 1);
          assert.equal(request.tools[0].name, 'workspace_apply_edits');
          if (modelCalls === 1) return {
            kind: 'tool_calls',
            calls: [{ id: 'write-call-1', name: 'workspace_apply_edits', arguments: proposed }]
          };
          return { kind: 'final', text: 'I proposed the helper in the assigned source file.' };
        }
      };
    }
  });
  const result = await runtime.executeTask({
    task: writeTask, tool: writeTool, args: {},
    executionContext: { missionId: 'mission-1', assertMissionRunFence: async () => true },
    taskWorkspace,
    executeWorkspaceTask: async input => {
      adapterCalls++;
      assert.deepEqual(input.arguments, proposed);
      assert.equal(input.taskWorkspace, taskWorkspace);
      return candidate;
    },
    missionId: 'mission-1', projectId: 'project-1',
    planDigest: 'a'.repeat(64), taskId: writeTask.id,
    claimId: 'claim-1234567890123456',
    idempotencyKey: 'task_' + 'b'.repeat(40)
  });
  assert.equal(result, candidate);
  assert.equal(adapterCalls, 1);
  assert.equal(modelCalls, 2);
});

test('coding specialist cannot propose edits outside its task-assigned file set', async () => {
  const writeWorker = {
    id: 'builder', version: '1.0.0', role: 'Isolated coding specialist',
    maxRisk: 'write', workspaceScope: 'task_snapshot'
  };
  const writeTask = {
    id: 'edit-source', goal: 'Edit only the assigned file.',
    risk: 'write', permissions: ['workspace.write'],
    context: { workspaceFiles: ['src/example.mjs'] }, worker: writeWorker
  };
  const tool = {
    name: 'workspace_apply_edits', version: '1.0.0', description: 'Snapshot-bound edits.',
    risk: 'write', capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object', properties: {
        edits: { type: 'array', items: { type: 'object', properties: {
          path: { type: 'string' }, expected_sha256: { type: ['string', 'null'] },
          new_content: { type: 'string' }
        }, required: ['path', 'expected_sha256', 'new_content'], additionalProperties: false } }
      }, required: ['edits'], additionalProperties: false
    },
    execute: async () => { throw new Error('must not execute shared tool'); }
  };
  let adapterCalls = 0;
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    modelFactory: async () => ({
      provider: 'test', model: 'coding-worker-test',
      complete: async () => ({ kind: 'tool_calls', calls: [{
        id: 'write-call-1', name: 'workspace_apply_edits',
        arguments: { edits: [{ path: 'src/private.mjs', expected_sha256: null, new_content: 'unsafe' }] }
      }] })
    })
  });
  await assert.rejects(() => runtime.executeTask({
    task: writeTask, tool, args: {},
    executionContext: { missionId: 'mission-1' },
    taskWorkspace: {
      schema: 'nyaninja/mission-task-workspace/v1', missionId: 'mission-1',
      taskId: writeTask.id, planDigest: 'a'.repeat(64), snapshot: { files: [] }
    },
    executeWorkspaceTask: async () => { adapterCalls++; return {}; },
    missionId: 'mission-1', projectId: 'project-1',
    planDigest: 'a'.repeat(64), taskId: writeTask.id,
    claimId: 'claim-1234567890123456',
    idempotencyKey: 'task_' + 'b'.repeat(40)
  }), { message: 'TOOL_CALL_BUDGET' });
  assert.equal(adapterCalls, 0);
});


test('coding specialist reads large assigned files through bounded snapshot chunks before proposing edits', async () => {
  const writeWorker = {
    id: 'builder', version: '1.0.0', role: 'Snapshot coding specialist',
    maxRisk: 'write', workspaceScope: 'task_snapshot',
    permissions: ['workspace.read', 'workspace.write']
  };
  const writeTask = {
    id: 'edit-large-source', goal: 'Inspect the assigned large source file and add a helper.',
    risk: 'write', permissions: ['workspace.read', 'workspace.write'],
    context: { workspaceFiles: ['src/large.mjs'] }, worker: writeWorker
  };
  const baseContent = 'x'.repeat(30_000);
  const baseHash = 'd'.repeat(64);
  const taskWorkspace = {
    schema: 'nyaninja/mission-task-workspace/v1',
    missionId: 'mission-1', taskId: writeTask.id, planDigest: 'a'.repeat(64),
    snapshot: { files: [{ path: 'src/large.mjs', content: baseContent, sha256: baseHash, size: 30_000 }] }
  };
  const proposed = {
    edits: [{ path: 'src/large.mjs', expected_sha256: baseHash, new_content: baseContent + '\nexport const ready = true;\n' }]
  };
  const writeTool = {
    name: 'workspace_apply_edits', version: '1.0.0', description: 'Apply a snapshot-scoped edit.',
    risk: 'write', capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object', properties: { edits: { type: 'array', minItems: 1, maxItems: 24,
        items: { type: 'object', properties: {
          path: { type: 'string' }, expected_sha256: { type: ['string', 'null'] },
          new_content: { type: 'string' },
          replace: { type: 'object', properties: {
            old_string: { type: 'string' }, new_string: { type: 'string' }
          }, required: ['old_string', 'new_string'], additionalProperties: false }
        }, required: ['path', 'expected_sha256'], additionalProperties: false } } },
      required: ['edits'], additionalProperties: false
    },
    execute: async () => { throw new Error('shared project write must never execute'); }
  };
  let modelCalls = 0;
  let adapterCalls = 0;
  const runtime = createMissionWorkerModelExecutor({
    journal: journal(),
    modelFactory: async () => ({
      provider: 'test', model: 'large-file-coding-worker',
      complete: async request => {
        modelCalls++;
        const names = request.tools.map(item => item.name);
        assert.ok(names.includes('mission_workspace_read'));
        assert.ok(names.includes('workspace_apply_edits'));
        if (modelCalls === 1) return {
          kind: 'tool_calls',
          calls: [{ id: 'read-1', name: 'mission_workspace_read', arguments: { path: 'src/large.mjs', offset: 0 } }]
        };
        if (modelCalls === 2) return {
          kind: 'tool_calls',
          calls: [{ id: 'read-2', name: 'mission_workspace_read', arguments: { path: 'src/large.mjs', offset: 24_000 } }]
        };
        if (modelCalls === 3) return {
          kind: 'tool_calls',
          calls: [{ id: 'write-1', name: 'workspace_apply_edits', arguments: proposed }]
        };
        return { kind: 'final', text: 'I inspected both bounded chunks and proposed the helper.' };
      }
    })
  });
  const candidate = {
    output: { status: 'candidate_ready' },
    edits: [{ path: 'src/large.mjs', op: 'replace', expectedSha256: baseHash, content: baseContent.replace('x', 'y') }],
    reviewCandidate: async () => ({ status: 'passed' })
  };
  const result = await runtime.executeTask({
    task: writeTask, workerProfile: writeWorker, tool: writeTool, args: {},
    executionContext: { missionId: 'mission-1', assertMissionRunFence: async () => true },
    taskWorkspace,
    executeWorkspaceTask: async input => {
      adapterCalls++;
      assert.deepEqual(input.arguments, proposed);
      return candidate;
    },
    missionId: 'mission-1', projectId: 'project-1',
    planDigest: 'a'.repeat(64), taskId: writeTask.id,
    claimId: 'claim-1234567890123456',
    idempotencyKey: 'task_' + 'b'.repeat(40)
  });
  assert.equal(result, candidate);
  assert.equal(modelCalls, 4);
  assert.equal(adapterCalls, 1);
});
