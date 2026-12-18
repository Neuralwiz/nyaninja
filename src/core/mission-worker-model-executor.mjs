import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { runAgent, runPolicy, memoryIdempotencyStore } from './agent-loop.mjs';
import { ToolRegistry } from './tool-registry.mjs';
import { normalizeProjectPath, isSensitiveProjectPath } from '../policy/write-scope.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const same = (left, right) => canonicalJson(left) === canonicalJson(right);

/**
 * Run one plan-assigned specialist task in its own bounded model loop.
 * Read tasks use one exact pre-authorized tool call. Write tasks may propose one
 * snapshot-scoped workspace edit through the isolated workspace adapter; the
 * parent Mission still owns review, CAS integration, leases and cancellation.
 */
export function createMissionWorkerModelExecutor({ modelFactory, journal, messageToolFactory = null } = {}) {
  if (typeof modelFactory !== 'function') fail('MISSION_WORKER_MODEL_FACTORY_REQUIRED');
  if (typeof journal?.append !== 'function') fail('MISSION_WORKER_JOURNAL_REQUIRED');

  return Object.freeze({
    async executeTask(input = {}) {
      const { task, tool, args, executionContext, taskWorkspace, executeWorkspaceTask } = input;
      const worker = input.workerProfile ?? task?.worker;
      if (!isRecord(task) || !isRecord(worker) || !isRecord(args) ||
          !isRecord(executionContext) || typeof tool?.execute !== 'function') {
        fail('MISSION_WORKER_TASK_INPUT_INVALID');
      }
      const readOnlyTask = task.risk === 'read' && tool.risk === 'read' &&
        !tool.effects.some(effect => effect.endsWith('.write') || effect.endsWith('.delete')) &&
        !tool.effects.includes('network.write') && !tool.effects.includes('external.write');
      const workspaceWriteTask = task.risk === 'write' && tool.risk === 'write' &&
        tool.name === 'workspace_apply_edits' && tool.effects.includes('workspace.write') &&
        worker.maxRisk === 'write' && worker.workspaceScope === 'task_snapshot' &&
        isRecord(taskWorkspace) &&
        taskWorkspace.schema === 'nyaninja/mission-task-workspace/v1' &&
        taskWorkspace.missionId === input.missionId &&
        taskWorkspace.taskId === input.taskId &&
        taskWorkspace.planDigest === input.planDigest &&
        Array.isArray(taskWorkspace.snapshot?.files) &&
        typeof executeWorkspaceTask === 'function' &&
        Array.isArray(task.context?.workspaceFiles) && task.context.workspaceFiles.length > 0 &&
        task.context.workspaceFiles.length <= 8;
      if (!readOnlyTask && !workspaceWriteTask) {
        // Specialists are read-only unless the complete, validated task-snapshot
        // write path is present. Keep the denial reason precise for unsafe tasks.
        if (task.risk !== 'read' || tool.risk !== 'read' ||
            tool.effects.some(effect => effect.endsWith('.write') || effect.endsWith('.delete')) ||
            tool.effects.includes('network.write') || tool.effects.includes('external.write')) {
          fail('MISSION_WORKER_MODEL_TASK_MUST_BE_READ_ONLY');
        }
        fail('MISSION_WORKER_MODEL_TASK_SCOPE_UNSUPPORTED');
      }
      const workspaceReadEnabled = workspaceWriteTask &&
        Array.isArray(task.permissions) && task.permissions.includes('workspace.read') &&
        Array.isArray(worker.permissions) && worker.permissions.includes('workspace.read');
      if (typeof input.missionId !== 'string' || typeof input.taskId !== 'string' ||
          input.taskId !== task.id || typeof input.claimId !== 'string' ||
          typeof input.planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.planDigest)) {
        fail('MISSION_WORKER_TASK_IDENTITY_INVALID');
      }
      if (input.signal?.aborted) fail('MISSION_WORKER_CANCELLED');

      const workerRunId = 'worker_' + createHash('sha256')
        .update([input.missionId, input.planDigest, input.taskId, input.claimId, worker.id, worker.version].join(':'))
        .digest('hex').slice(0, 40);
      const workerRegistry = new ToolRegistry();
      let executed = false;
      let output;
      let workspaceCandidate = null;
      const selectedWorkspacePaths = workspaceWriteTask ? [...new Set(task.context.workspaceFiles)] : [];
      if (workspaceWriteTask && selectedWorkspacePaths.length !== task.context.workspaceFiles.length) {
        fail('MISSION_WORKER_WORKSPACE_PATHS_DUPLICATE');
      }
      const snapshotFiles = new Map((taskWorkspace?.snapshot?.files ?? []).map(file => [file.path, file]));
      const workspaceContext = [];
      if (workspaceWriteTask) {
        let totalChars = 0;
        for (const path of selectedWorkspacePaths) {
          if (typeof path !== 'string' || !path) fail('MISSION_WORKER_WORKSPACE_PATH_INVALID');
          try {
            if (normalizeProjectPath(path) !== path || isSensitiveProjectPath(path)) {
              fail('MISSION_WORKER_WORKSPACE_PATH_INVALID');
            }
          } catch { fail('MISSION_WORKER_WORKSPACE_PATH_INVALID'); }
          const file = snapshotFiles.get(path);
          if (!file) {
            workspaceContext.push({ path, exists: false, sha256: null, content: null });
            continue;
          }
          if (workspaceReadEnabled) {
            workspaceContext.push({ path, exists: true, sha256: file.sha256, size: file.size });
            continue;
          }
          if (typeof file.content !== 'string' || file.content.length > 16_000 ||
              totalChars + file.content.length > 64_000) {
            fail('MISSION_WORKER_WORKSPACE_CONTEXT_TOO_LARGE');
          }
          totalChars += file.content.length;
          workspaceContext.push({ path, exists: true, sha256: file.sha256, content: file.content });
        }
      }
      const model = await modelFactory({
        worker: structuredClone(worker),
        missionId: input.missionId,
        taskId: input.taskId,
        workerRunId
      });
      if (typeof model?.complete !== 'function') fail('MISSION_WORKER_MODEL_UNAVAILABLE');

      workerRegistry.register({
        name: tool.name,
        version: tool.version,
        description: tool.description,
        risk: workspaceWriteTask ? 'write' : 'read',
        approvalPolicy: 'never',
        idempotency: 'required',
        timeoutMs: tool.timeoutMs ?? 30_000,
        capabilities: [...tool.capabilities],
        effects: [...tool.effects],
        inputSchema: structuredClone(tool.inputSchema),
        ...(tool.outputSchema ? { outputSchema: structuredClone(tool.outputSchema) } : {}),
        execute: async (workerArgs, callContext) => {
          if (executed || (readOnlyTask && !same(workerArgs, args))) {
            fail('MISSION_WORKER_TOOL_CALL_OUT_OF_SCOPE');
          }
          if (input.signal?.aborted) fail('MISSION_WORKER_CANCELLED');
          if (typeof executionContext.assertMissionRunFence === 'function') {
            await executionContext.assertMissionRunFence();
          }
          if (workspaceWriteTask) {
            if (!Array.isArray(workerArgs?.edits) || workerArgs.edits.some(edit =>
              !selectedWorkspacePaths.includes(edit?.path) ||
              (edit?.delete === true && !task.permissions.includes('workspace.delete')))) {
              fail('MISSION_WORKER_WORKSPACE_EDIT_OUT_OF_SCOPE');
            }
          }
          executed = true;
          if (workspaceWriteTask) {
            workspaceCandidate = await executeWorkspaceTask({
              task: structuredClone(task),
              tool: { name: tool.name, version: tool.version, risk: tool.risk, effects: [...tool.effects] },
              arguments: structuredClone(workerArgs),
              context: {
                ...executionContext,
                signal: callContext?.signal ?? input.signal ?? executionContext.signal,
                idempotencyKey: input.idempotencyKey,
                workerRunId,
                workerProfile: structuredClone(worker)
              },
              taskWorkspace
            });
            if (!isRecord(workspaceCandidate) || !isRecord(workspaceCandidate.output) ||
                !Array.isArray(workspaceCandidate.edits) ||
                typeof workspaceCandidate.reviewCandidate !== 'function') {
              fail('MISSION_WORKER_WORKSPACE_CANDIDATE_INVALID');
            }
            output = workspaceCandidate.output;
          } else {
            output = await tool.execute(structuredClone(workerArgs), {
              ...executionContext,
              signal: callContext?.signal ?? input.signal ?? executionContext.signal,
              idempotencyKey: input.idempotencyKey,
              operationId: input.idempotencyKey,
              executionId: callContext?.executionId,
              workerRunId,
              workerProfile: structuredClone(worker)
            });
          }
          if (typeof executionContext.assertMissionRunFence === 'function') {
            await executionContext.assertMissionRunFence();
          }
          return output;
        }
      });

      let workspaceReadCalls = 0;
      const workspaceReadTool = workspaceReadEnabled ? {
        name: 'mission_workspace_read',
        version: '1.0.0',
        description: 'Read a bounded chunk from one file in this task\'s immutable workspace snapshot.',
        risk: 'read',
        capabilities: ['workspace.read'],
        effects: ['workspace.read'],
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', minLength: 1, maxLength: 240 },
            offset: { type: 'integer', minimum: 0 },
            maxChars: { type: 'integer', minimum: 1, maximum: 24_000 }
          },
          required: ['path'],
          additionalProperties: false
        },
        outputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' }, offset: { type: 'integer' },
            content: { type: 'string' }, sha256: { type: 'string' },
            nextOffset: { type: ['integer', 'null'] }
          },
          required: ['path', 'offset', 'content', 'sha256', 'nextOffset'],
          additionalProperties: false
        },
        toReceiptOutput: ({ output }) => ({
          path: output.path, offset: output.offset, sha256: output.sha256,
          chars: output.content.length,
          contentDigest: createHash('sha256').update(output.content).digest('hex'),
          nextOffset: output.nextOffset
        }),
        toModelOutput: ({ output }) => JSON.stringify(output),
        execute: async ({ path, offset = 0, maxChars = 24_000 } = {}) => {
          if (++workspaceReadCalls > 4 || !selectedWorkspacePaths.includes(path) ||
              !Number.isSafeInteger(offset) || offset < 0 ||
              !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 24_000) {
            fail('MISSION_WORKER_WORKSPACE_READ_OUT_OF_SCOPE');
          }
          if (input.signal?.aborted) fail('MISSION_WORKER_CANCELLED');
          if (typeof executionContext.assertMissionRunFence === 'function') {
            await executionContext.assertMissionRunFence();
          }
          const file = snapshotFiles.get(path);
          if (!file) fail('MISSION_WORKER_WORKSPACE_FILE_NOT_FOUND');
          if (typeof file.content !== 'string' || typeof file.sha256 !== 'string') {
            fail('MISSION_WORKER_WORKSPACE_SNAPSHOT_FILE_INVALID');
          }
          const content = file.content.slice(offset, offset + maxChars);
          const nextOffset = offset + content.length < file.content.length ? offset + content.length : null;
          return { path, offset, content, sha256: file.sha256, nextOffset };
        }
      } : null;
      if (workspaceReadTool) workerRegistry.register(workspaceReadTool);

      const messageTool = typeof messageToolFactory === 'function'
        ? await messageToolFactory({
            worker: structuredClone(worker), missionId: input.missionId,
            projectId: input.projectId, taskId: input.taskId,
            planDigest: input.planDigest, workerRunId
          })
        : null;
      if (messageTool) {
        if (messageTool.name !== 'mission_agent_message' || messageTool.risk !== 'write' ||
            typeof messageTool.execute !== 'function' || !Array.isArray(messageTool.capabilities) ||
            !Array.isArray(messageTool.effects) || !isRecord(messageTool.inputSchema)) {
          fail('MISSION_WORKER_MESSAGE_TOOL_INVALID');
        }
        let messageCalls = 0;
        workerRegistry.register({
          name: messageTool.name,
          version: messageTool.version ?? '1.0.0',
          description: messageTool.description,
          risk: 'write',
          approvalPolicy: 'never',
          idempotency: 'required',
          capabilities: [...messageTool.capabilities],
          effects: [...messageTool.effects],
          inputSchema: structuredClone(messageTool.inputSchema),
          execute: async (messageArgs, callContext) => {
            if (++messageCalls > 2 || (messageArgs.taskId !== undefined && messageArgs.taskId !== task.id)) {
              fail('MISSION_WORKER_MESSAGE_SCOPE_INVALID');
            }
            if (input.signal?.aborted) fail('MISSION_WORKER_CANCELLED');
            if (typeof executionContext.assertMissionRunFence === 'function') {
              await executionContext.assertMissionRunFence();
            }
            return messageTool.execute(
              { ...structuredClone(messageArgs), taskId: task.id },
              { ...callContext, taskId: task.id, missionId: input.missionId, projectId: input.projectId }
            );
          }
        });
      }
      const workerCapabilities = [...new Set([
        ...tool.capabilities,
        ...(workspaceReadTool?.capabilities ?? []),
        ...(messageTool?.capabilities ?? [])
      ])];

      const goal = [
        'You are the specialist assigned to one bounded Mission task.',
        'Your identity and role are pinned by the committed Mission plan: ' + worker.id + '@' + worker.version + ' — ' + worker.role + '.',
        'Task objective: ' + task.goal,
        ...(readOnlyTask
          ? ['You have exactly one authorized read-only task tool: ' + tool.name + '.', 'Call it exactly once with these exact arguments:', canonicalJson(args)]
          : [
              'You may propose one edit batch using only the assigned workspace_apply_edits tool.',
              'You may change only these task-assigned paths. Snapshot file metadata follows:',
              canonicalJson(workspaceContext),
              ...(workspaceReadTool ? [
                'Use mission_workspace_read to inspect relevant files in chunks before editing. It can read only the listed paths, up to four chunks of 24,000 characters each.',
                'For existing files use the exact sha256 from the read result as expected_sha256. For a new file use expected_sha256:null.'
              ] : [
                'Existing file contents are included above. For existing files use the exact sha256 shown above as expected_sha256. For a new file use expected_sha256:null.'
              ]),
              'Keep edits small and grounded in the supplied snapshot. Never target any other path or delete a file unless the task explicitly has workspace.delete permission.'
            ]),
        ...(messageTool ? ['You also have a bounded Mission messaging tool. Use it only to read your assigned team inbox or send a concise message to another worker assigned to this same Mission. Your task identity is bound automatically; never supply a different taskId.'] : []),
        'Do not invent other tools, request broader permissions, or claim work that the tool did not perform.',
        'After the tool returns, summarize only what its result establishes and identify uncertainty.'
      ].join('\n\n');

      const pendingEvents = [];
      const emit = event => {
        if (typeof input.onEvent !== 'function') return;
        const phase = ({
          'agent.model_started': 'model_started',
          'agent.model_progress': 'model_progress',
          'agent.model_completed': 'model_completed',
          'agent.model_failed': 'model_failed',
          'agent.tool_started': 'tool_started',
          'agent.tool_completed': 'tool_completed',
          'agent.tool_failed': 'tool_failed',
          'agent.answer_ready': 'answer_ready'
        })[event?.type];
        if (!phase) return;
        try {
          pendingEvents.push(Promise.resolve(input.onEvent({
            type: 'mission.worker_model_progress',
            missionId: input.missionId,
            projectId: input.projectId,
            planDigest: input.planDigest,
            taskId: input.taskId,
            workerProfileId: worker.id,
            workerProfileVersion: worker.version,
            workerRunId,
            phase,
            ...(typeof event.step === 'number' ? { step: event.step } : {}),
            ...(typeof event.reason === 'string' ? { reason: event.reason } : {})
          })).catch(() => {}));
        } catch {}
      };

      let result;
      try {
        result = await runAgent({
        runId: workerRunId,
        goal,
        model,
        registry: workerRegistry,
        authorizeTool: async decision => {
          if (workspaceReadTool && decision?.tool?.name === workspaceReadTool.name) {
            if (!isRecord(decision.arguments) ||
                !selectedWorkspacePaths.includes(decision.arguments.path) ||
                (decision.arguments.offset !== undefined &&
                  (!Number.isSafeInteger(decision.arguments.offset) || decision.arguments.offset < 0)) ||
                (decision.arguments.maxChars !== undefined &&
                  (!Number.isSafeInteger(decision.arguments.maxChars) || decision.arguments.maxChars < 1 || decision.arguments.maxChars > 24_000))) {
              return { allowed: false, reason: 'MISSION_WORKER_WORKSPACE_READ_OUT_OF_SCOPE' };
            }
          } else if (messageTool && decision?.tool?.name === messageTool.name) {
            if (!isRecord(decision.arguments) ||
                (decision.arguments.taskId !== undefined && decision.arguments.taskId !== task.id)) {
              return { allowed: false, reason: 'MISSION_WORKER_MESSAGE_SCOPE_INVALID' };
            }
          } else if (decision?.tool?.name !== tool.name ||
              (readOnlyTask && !same(decision.arguments, args))) {
            return { allowed: false, reason: 'MISSION_WORKER_TOOL_CALL_OUT_OF_SCOPE' };
          }
          if (input.signal?.aborted) return { allowed: false, reason: 'MISSION_WORKER_CANCELLED' };
          if (typeof executionContext.assertMissionRunFence === 'function') {
            try { await executionContext.assertMissionRunFence(); }
            catch { return { allowed: false, reason: 'MISSION_RUN_FENCE_LOST' }; }
          }
          return { allowed: true };
        },
        answerPolicy: {
          validate: async answer => ({
            ok: typeof answer === 'string' && answer.trim().length > 0,
            violations: typeof answer === 'string' && answer.trim() ? [] : ['WORKER_SUMMARY_EMPTY']
          }),
          strip: async answer => String(answer ?? '').slice(0, 4000)
        },
        journal,
        idempotency: memoryIdempotencyStore(),
        policy: runPolicy({
          maxSteps: workspaceReadTool ? 8 : 3,
          maxToolCalls: 1 + (workspaceReadTool ? 4 : 0) + (messageTool ? 2 : 0),
          maxCallsPerStep: workspaceReadTool ? 3 : (messageTool ? 2 : 1),
          maxRunMs: workspaceReadTool ? 120_000 : 90_000,
          modelTimeoutMs: 60_000,
          toolTimeoutMs: 30_000,
          maxModelRetries: 0,
          maxModelTimeoutRetries: 0,
          maxOpenPlanContinuations: 0,
          stallNoteAfter: 2,
          stallStopAfter: 3
        }),
        signal: input.signal ?? null,
        onEvent: emit,
        missionIdentity: {
          missionId: input.missionId,
          projectId: input.projectId ?? null,
          taskId: input.taskId,
          workerProfileId: worker.id,
          workerProfileVersion: worker.version
        },
        now: () => Date.now()
        });
      } finally {
        await Promise.all(pendingEvents);
      }

      if (result.status !== 'completed' || !executed || !isRecord(output)) {
        fail(result.reason ?? (executed ? 'MISSION_WORKER_MODEL_INCOMPLETE' : 'MISSION_WORKER_TOOL_NOT_EXECUTED'));
      }
      return workspaceWriteTask ? workspaceCandidate : output;
    }
  });
}
