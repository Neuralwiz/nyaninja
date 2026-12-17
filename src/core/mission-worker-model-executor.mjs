import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { runAgent, runPolicy, memoryIdempotencyStore } from './agent-loop.mjs';
import { ToolRegistry } from './tool-registry.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const same = (left, right) => canonicalJson(left) === canonicalJson(right);

/**
 * Run one plan-assigned, read-only specialist task in its own bounded model loop.
 * The specialist receives exactly one pre-authorized tool and must call it once
 * with the committed task arguments. It cannot choose tools, permissions or scope.
 * Its tool receipts are appended to the parent Mission journal.
 */
export function createMissionWorkerModelExecutor({ modelFactory, journal } = {}) {
  if (typeof modelFactory !== 'function') fail('MISSION_WORKER_MODEL_FACTORY_REQUIRED');
  if (typeof journal?.append !== 'function') fail('MISSION_WORKER_JOURNAL_REQUIRED');

  return Object.freeze({
    async executeTask(input = {}) {
      const { task, tool, args, executionContext } = input;
      const worker = task?.worker;
      if (!isRecord(task) || !isRecord(worker) || !isRecord(args) ||
          !isRecord(executionContext) || typeof tool?.execute !== 'function') {
        fail('MISSION_WORKER_TASK_INPUT_INVALID');
      }
      if (task.risk !== 'read' || tool.risk !== 'read' ||
          tool.effects.some(effect => effect.endsWith('.write') || effect.endsWith('.delete')) ||
          tool.effects.includes('network.write') || tool.effects.includes('external.write')) {
        fail('MISSION_WORKER_MODEL_TASK_MUST_BE_READ_ONLY');
      }
      if (typeof input.missionId !== 'string' || typeof input.taskId !== 'string' ||
          input.taskId !== task.id || typeof input.claimId !== 'string' ||
          typeof input.planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.planDigest)) {
        fail('MISSION_WORKER_TASK_IDENTITY_INVALID');
      }
      if (input.signal?.aborted) fail('MISSION_WORKER_CANCELLED');

      const workerRunId = 'worker_' + createHash('sha256')
        .update([input.missionId, input.planDigest, input.taskId, input.claimId, worker.id, worker.version].join(':'))
        .digest('hex').slice(0, 40);
      const model = await modelFactory({
        worker: structuredClone(worker),
        missionId: input.missionId,
        taskId: input.taskId,
        workerRunId
      });
      if (typeof model?.complete !== 'function') fail('MISSION_WORKER_MODEL_UNAVAILABLE');

      const workerRegistry = new ToolRegistry();
      let executed = false;
      let output;
      workerRegistry.register({
        name: tool.name,
        version: tool.version,
        description: tool.description,
        risk: 'read',
        approvalPolicy: 'never',
        idempotency: 'required',
        timeoutMs: tool.timeoutMs ?? 30_000,
        capabilities: [...tool.capabilities],
        effects: [...tool.effects],
        inputSchema: structuredClone(tool.inputSchema),
        ...(tool.outputSchema ? { outputSchema: structuredClone(tool.outputSchema) } : {}),
        execute: async (workerArgs, callContext) => {
          if (executed || !same(workerArgs, args)) fail('MISSION_WORKER_TOOL_CALL_OUT_OF_SCOPE');
          if (input.signal?.aborted) fail('MISSION_WORKER_CANCELLED');
          if (typeof executionContext.assertMissionRunFence === 'function') {
            await executionContext.assertMissionRunFence();
          }
          executed = true;
          output = await tool.execute(structuredClone(workerArgs), {
            ...executionContext,
            signal: callContext?.signal ?? input.signal ?? executionContext.signal,
            // The outer scheduler owns the durable task idempotency identity.
            // The inner model loop has its own local guard, but must not replace it.
            idempotencyKey: input.idempotencyKey,
            operationId: input.idempotencyKey,
            executionId: callContext?.executionId,
            workerRunId,
            workerProfile: structuredClone(worker)
          });
          if (typeof executionContext.assertMissionRunFence === 'function') {
            await executionContext.assertMissionRunFence();
          }
          return output;
        }
      });

      const goal = [
        'You are the specialist assigned to one bounded Mission task.',
        'Your identity and role are pinned by the committed Mission plan: ' + worker.id + '@' + worker.version + ' — ' + worker.role + '.',
        'Task objective: ' + task.goal,
        'You have exactly one authorized read-only tool: ' + tool.name + '.',
        'Call that tool exactly once with these exact arguments, without changing, adding or omitting any field:',
        canonicalJson(args),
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
          if (decision?.tool?.name !== tool.name || !same(decision.arguments, args)) {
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
          maxSteps: 3,
          maxToolCalls: 1,
          maxCallsPerStep: 1,
          maxRunMs: 90_000,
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
      return output;
    }
  });
}
