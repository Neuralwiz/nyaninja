import { createHash } from 'node:crypto';
import { canonicalJson, memoryJournalStore, RunJournal } from './journal.mjs';
import { createMissionReplaySnapshot } from './mission-replay-projection.mjs';
import { createMissionDnaSnapshot, compareMissionDna, buildMissionCausalGraph } from './mission-dna.mjs';
import { projectMissionSignals, backtraceMissionFailure } from './echo-field.mjs';
import { analyzeEchoTomography } from './echo-tomography.mjs';
import { runAgent, runPolicy } from './agent-loop.mjs';
import { ToolRegistry, validateToolArguments } from './tool-registry.mjs';
import { runMissionTaskGraph as executeMissionTaskGraph } from './mission-task-scheduler.mjs';
import { createMissionTaskDispatcher } from './mission-task-dispatcher.mjs';
import { deriveMissionConcurrencyBudget } from './mission-concurrency-budget.mjs';
import { evaluateMissionTwin as evaluateMissionTwinEvidence } from './mission-twin.mjs';
import { deriveAttentionSignalsFromJournal, rankCognitiveAttention } from './cognitive-attention.mjs';
import { consolidateMissionExperience as consolidateExperience } from '../reality/experience-consolidation.mjs';
import { runRepairAgent, runRepairAgentLoop } from '../repair/repair-agent.mjs';
import { createPatternEngine } from '../patterns/pattern-engine.mjs';
import { createSubNinjaBridge } from '../patterns/subninja-bridge.mjs';
import { createMissionTaskWorkspace, integrateMissionTaskWorkspaceResult } from './mission-task-workspace.mjs';
import { createMissionWorkspaceEditExecutor } from './mission-workspace-edit-executor.mjs';
import { runSubNinjaReview } from './subninja-review.mjs';
import { normalizeBotProfiles } from './bot-profiles.mjs';
import { findCausalLessons as findCausalLessonsInJournal, recordCausalExperiment as recordCausalExperimentInJournal } from '../reality/causal-learning.mjs';
import { recordPrediction as recordPredictionInJournal, resolvePrediction as resolvePredictionInJournal, summarizePredictionCalibration as summarizeCalibration } from '../reality/prediction-calibration.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Compose one NyaNinja runtime around one authoritative run journal.
 * Providers, proof verification and specialist workers remain explicit adapters.
 */
export function createNyaNinjaRuntime({
  runId, journal = null, store = memoryJournalStore(), idempotency = null, verifyPatternProof = null,
  specialists = [], botProfiles = [], projectId = null, missionId = null, attemptId = null, repository = null,
  sourceCommitSha = null, workspaceRevision = null, now = () => new Date(),
  missionTaskStore = null, agentCheckpointStore = null, executeMissionTask = null, verifyMissionTask = null, authorizeMissionTask = null, projectWorkspaceStore = null, executeWorkspaceTask = null, projectMemoryStore = null, verifyMissionTwinTrial = null, getMissionConcurrencyTelemetry = null, missionRunnerExecutor = null, missionRunnerCapabilityBindings = [], missionAgentMessaging = null, missionWorkerModel = null
} = {}) {
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('RUNTIME_RUN_ID_REQUIRED');
  if (getMissionConcurrencyTelemetry !== null && typeof getMissionConcurrencyTelemetry !== 'function') throw new Error('RUNTIME_CONCURRENCY_TELEMETRY_PROVIDER_INVALID');
  if (missionWorkerModel !== null && typeof missionWorkerModel?.complete !== 'function') throw new Error('RUNTIME_MISSION_WORKER_MODEL_INVALID');
  const trustedBotProfiles = normalizeBotProfiles(botProfiles);
  const sharedJournal = journal ?? new RunJournal({ runId, store, now, projectId, missionId, attemptId });
  if (sharedJournal.runId && sharedJournal.runId !== runId) throw new Error('RUNTIME_JOURNAL_RUN_MISMATCH');

  const patternEngine = createPatternEngine({
    journal: sharedJournal,
    verifyProof: verifyPatternProof,
    now,
    persistPattern: projectMemoryStore?.remember && projectId ? async ({ pattern, outcome, receipt }) => {
      await projectMemoryStore.remember({
        projectId, kind: 'lesson',
        text: ('Pattern ' + pattern.patternId + ': ' + pattern.title).slice(0, 390),
        by: 'agent', source: { missionId, runId },
        metadata: {
          schema: 'nyaninja/pattern-memory/v1', projectId, pattern, outcome,
          sourceReceipt: { runId, receiptId: receipt?.id, receiptHash: receipt?.hash }
        }
      });
    } : null
  });
  const subNinja = createSubNinjaBridge({ patternEngine, specialists });
  let missionWriteReviewCount = 0;
  const missionWorkspaceEditExecutor = createMissionWorkspaceEditExecutor({
    reviewCandidate: async input => {
      if (missionWriteReviewCount >= 2) return {
        status: 'not_run', reviewer: 'subninja-review-budget', reason: 'MISSION_WRITE_REVIEW_BUDGET_EXHAUSTED'
      };
      missionWriteReviewCount++;
      const review = await runSubNinjaReview({
        patternEngine, subNinja, runId,
        goal: 'Independently review this exact Mission workspace edit candidate before integration.',
        context: {
          missionId: input.missionId, taskId: input.taskId, planDigest: input.planDigest,
          candidateDigest: input.candidateDigest, baseRevision: input.baseRevision,
          baseSnapshotDigest: input.baseSnapshotDigest,
          task: input.task, changedFiles: input.changedFiles
        }
      });
      const complete = review.status === 'completed' &&
        Array.isArray(review.results) && review.results.length > 0 &&
        review.results.every(item => item.status === 'completed' &&
          item.findings && Array.isArray(item.findings.counterexamples) &&
          item.findings.counterexamples.length === 0 &&
          Array.isArray(item.findings.weaknesses) && item.findings.weaknesses.length === 0);
      return {
        status: complete ? 'passed' : 'not_run',
        reviewer: 'subninja-consensus-gate',
        reviewStatus: review.status,
        reviewDigest: createHash('sha256').update(canonicalJson(review)).digest('hex')
      };
    }
  });
  const workspaceTaskExecutor = executeWorkspaceTask ?? missionWorkspaceEditExecutor;
  const createTaskWorkspaceForRun = async input => {
    const workspace = await createMissionTaskWorkspace({ ...input, workspaceStore: input?.workspaceStore ?? projectWorkspaceStore });
    await sharedJournal.append({
      kind: 'mission', name: 'mission.task_workspace_created', status: 'completed',
      input: {
        missionId: workspace.missionId, taskId: workspace.taskId, planDigest: workspace.planDigest,
        baseRevision: workspace.baseRevision, baseSnapshotDigest: workspace.baseSnapshotDigest
      },
      output: { snapshotId: workspace.baseSnapshotId, workspaceDigest: workspace.workspaceDigest }
    });
    return workspace;
  };
  const integrateTaskWorkspaceForRun = async input => {
    const result = await integrateMissionTaskWorkspaceResult({ ...input, workspaceStore: input?.workspaceStore ?? projectWorkspaceStore });
    await sharedJournal.append({
      kind: 'mission', name: 'mission.task_workspace_integration',
      status: result.status === 'integrated' ? 'completed' : 'blocked',
      input: {
        missionId: input.taskWorkspace.missionId, taskId: input.taskWorkspace.taskId,
        planDigest: input.taskWorkspace.planDigest, baseRevision: input.taskWorkspace.baseRevision
      },
      output: {
        status: result.status, reason: result.reason ?? null,
        candidateDigest: result.candidateDigest, reviewer: result.reviewer ?? null,
        revision: result.revision ?? null
      }
    });
    return result;
  };

  const executeMissionBotTask = missionWorkerModel && missionAgentMessaging ? async ({
    task, tool, arguments: args, executionContext, workerProfile, agentMessaging, signal
  }) => {
    if (!workerProfile || workerProfile.maxRisk !== 'read' || task.risk !== 'read' ||
        tool.risk !== 'read' || tool.approvalPolicy === 'always' || !agentMessaging) {
      throw new Error('MISSION_BOT_AUTONOMOUS_SCOPE_DENIED');
    }
    const workerRunId = runId + ':worker:' + task.id + ':' + executionContext.claimId;
    const registry = new ToolRegistry();
    registry.register({
      name: tool.name, version: tool.version, description: tool.description,
      risk: tool.risk, approvalPolicy: tool.approvalPolicy,
      capabilities: [...tool.capabilities], effects: [...tool.effects],
      inputSchema: tool.inputSchema, ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      timeoutMs: tool.timeoutMs,
      execute: async (toolArguments, context) => {
        await executionContext.assertMissionRunFence?.();
        return tool.execute(structuredClone(toolArguments), {
          ...executionContext, signal: context.signal,
          idempotencyKey: context.idempotencyKey, operationId: context.operationId,
          onEvent: executionContext.onEvent
        });
      }
    });
    registry.register({
      name: 'mission_agent_send', version: '1.0.0',
      description: 'Send a bounded, typed message to another worker assigned to this exact Mission, or broadcast to assigned workers.',
      risk: 'write', approvalPolicy: 'never',
      capabilities: ['mission.agent.message.send'], effects: ['mission.agent.message'],
      inputSchema: {
        type: 'object',
        properties: {
          messageId: { type: 'string', minLength: 1, maxLength: 128 },
          toAgentId: { type: 'string', minLength: 1, maxLength: 64 },
          type: { type: 'string', enum: [
            'task.proposed', 'task.assigned', 'agent.started', 'agent.finding',
            'agent.question', 'agent.challenge', 'agent.handoff', 'agent.blocked',
            'agent.result', 'agent.review', 'agent.disagreement', 'agent.consensus'
          ] },
          payload: { type: 'object' },
          correlationId: { type: 'string', maxLength: 128 },
          causationId: { type: 'string', maxLength: 128 }
        },
        required: ['messageId', 'toAgentId', 'type', 'payload'],
        additionalProperties: false
      },
      execute: async (message, context) => {
        await executionContext.assertMissionRunFence?.();
        return agentMessaging.send({ ...message });
      }
    });
    registry.register({
      name: 'mission_agent_inbox', version: '1.0.0',
      description: 'Read this assigned worker’s Mission-scoped inbox, including direct messages and explicit broadcasts.',
      risk: 'read', approvalPolicy: 'never',
      capabilities: ['mission.agent.message.read'], effects: ['mission.agent.message.read'],
      inputSchema: {
        type: 'object',
        properties: {
          after: { type: 'string', minLength: 1, maxLength: 128 },
          limit: { type: 'integer', minimum: 1, maximum: 100 }
        },
        additionalProperties: false
      },
      execute: async (query, context) => {
        await executionContext.assertMissionRunFence?.();
        return agentMessaging.list(query);
      }
    });

    const workerAnswerPolicy = {
      async validate(answer, receipts) {
        let value;
        try { value = JSON.parse(answer); } catch {
          return { ok: false, violations: ['MISSION_WORKER_RESULT_JSON_REQUIRED'] };
        }
        if (!isRecord(value)) return { ok: false, violations: ['MISSION_WORKER_RESULT_OBJECT_REQUIRED'] };
        if (tool.outputSchema) {
          const checked = validateToolArguments(tool.outputSchema, value);
          if (!checked.ok) return { ok: false, violations: ['MISSION_WORKER_RESULT_SCHEMA_INVALID'] };
        }
        const start = workerReceiptStart;
        const hasToolEvidence = receipts.slice(start).some(receipt =>
          receipt?.kind === 'tool' && receipt.name === tool.name && receipt.status === 'ok'
        );
        if (!hasToolEvidence) return { ok: false, violations: ['MISSION_WORKER_ASSIGNED_TOOL_EVIDENCE_REQUIRED'] };
        return { ok: true };
      },
      async strip() {
        return JSON.stringify({ status: 'unknown', reason: 'MISSION_WORKER_RESULT_NOT_VERIFIED' });
      }
    };
    const workerReceiptStart = sharedJournal.entries.length;
    const goal = [
      'You are a specialist worker inside an existing NyaNinja Mission.',
      'Your identity, task claim, plan digest and run generation are assigned by the platform. Never impersonate another worker or claim permissions you do not have.',
      'TASK: ' + task.goal,
      'TASK CONTEXT: ' + canonicalJson(task.context ?? {}),
      'Your only domain tool is ' + tool.name + '. Use it for read-only evidence gathering; do not invent results.',
      'You may use mission_agent_inbox to read relevant findings and mission_agent_send to share concise, source-grounded findings, questions, challenges or handoffs with assigned colleagues.',
      'Return one JSON object that matches the assigned tool output schema exactly' +
        (tool.outputSchema ? ': ' + canonicalJson(tool.outputSchema) : '.') +
        ' The result must be grounded in the tool receipts. No markdown fences or prose outside JSON.'
    ].join('\n');
    const result = await runAgent({
      runId: workerRunId, goal, model: missionWorkerModel, registry,
      authorizeTool: async ({ tool: requested }) => {
        await executionContext.assertMissionRunFence?.();
        const allowed = requested.name === tool.name ||
          requested.name === 'mission_agent_send' || requested.name === 'mission_agent_inbox' ||
          requested.name === 'update_plan';
        if (!allowed) return { allowed: false, reason: 'MISSION_WORKER_TOOL_NOT_ASSIGNED' };
        if (requested.name === tool.name && requested.risk !== 'read') {
          return { allowed: false, reason: 'MISSION_WORKER_TOOL_RISK_MISMATCH' };
        }
        return { allowed: true };
      },
      answerPolicy: workerAnswerPolicy,
      journal: sharedJournal, idempotency: idempotency ?? undefined,
      checkpointStore: agentCheckpointStore ?? undefined, checkpointKey: workerRunId,
      policy: runPolicy({
        maxSteps: 6, maxToolCalls: 8, maxCallsPerStep: 3,
        maxRunMs: 90_000, modelTimeoutMs: 60_000, toolTimeoutMs: 20_000,
        maxModelRetries: 1
      }),
      missionMemory: false,
      missionIdentity: { projectId: executionContext.projectId, missionId: executionContext.missionId },
      workerProfiles: [workerProfile],
      specialistRoster: [{ id: workerProfile.id, role: workerProfile.role, focus: task.goal, mode: 'mission_worker' }],
      signal,
      onEvent: event => {
        try { executionContext.onEvent?.({ ...event, taskId: task.id, missionId: executionContext.missionId }); } catch {}
      }
    });
    if (result.status !== 'completed') {
      const status = String(result.status ?? 'unknown').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      const reason = String(result.reason ?? 'NO_REASON').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64);
      const toolEvidence = result.receipts?.slice(workerReceiptStart)
        .filter(receipt => receipt?.kind === 'tool')
        .map(receipt => receipt.name + ':' + receipt.status).join(',').slice(0, 160) || 'NO_TOOL_RECEIPTS';
      throw new Error('MISSION_WORKER_AGENT_NOT_COMPLETED:' + status + ':' + reason + ':' + toolEvidence);
    }
    let output;
    try { output = JSON.parse(result.answer); } catch { throw new Error('MISSION_WORKER_RESULT_JSON_INVALID'); }
    if (!isRecord(output)) throw new Error('MISSION_WORKER_RESULT_OBJECT_REQUIRED');
    if (tool.outputSchema) {
      const checked = validateToolArguments(tool.outputSchema, output);
      if (!checked.ok) throw new Error('MISSION_WORKER_RESULT_SCHEMA_INVALID');
    }
    if (!sharedJournal.entries.slice(workerReceiptStart).some(receipt =>
      receipt?.kind === 'tool' && receipt.name === tool.name && receipt.status === 'ok'
    )) throw new Error('MISSION_WORKER_ASSIGNED_TOOL_EVIDENCE_REQUIRED');
    return output;
  } : null;

  const runMissionGraph = async (input = {}) => {
    const storeForRun = input.store ?? missionTaskStore;
    const getConcurrencyBudget = typeof getMissionConcurrencyTelemetry === 'function'
      ? async context => deriveMissionConcurrencyBudget({
          telemetry: await getMissionConcurrencyTelemetry(context),
          planMaxParallelism: context.planMaxParallelism
        })
      : input.getConcurrencyBudget;
    const verifier = input.verifyTask ?? verifyMissionTask;
    const authorizer = input.authorizeTask ?? authorizeMissionTask;
    const pendingJournalWrites = [];
    const taskReceiptTips = new Map();
    let journalWriteError = null;
    const onEvent = async event => {
      const type = typeof event?.type === 'string' && event.type.startsWith('mission.') && /^[a-z_]{1,80}$/.test(event.type.slice(8))
        ? event.type : 'mission.event';
      const allowed = {};
      for (const key of ['missionId', 'projectId', 'planDigest', 'taskId', 'taskIds', 'permitId', 'toolName', 'actionDigest', 'expiresAt', 'status', 'workerProfileId', 'workerProfileVersion', 'planMaxParallelism', 'effectiveParallelism', 'activeTaskCount', 'source']) {
        if (event?.[key] !== undefined) allowed[key] = event[key];
      }
      // Resolve the bot identity from the immutable compiled plan, never from model-authored event text.
      const assignedTask = input.compiledPlan?.tasks?.find(task => task.id === event?.taskId);
      if (assignedTask?.worker) {
        allowed.workerProfileId = assignedTask.worker.id;
        allowed.workerProfileVersion = assignedTask.worker.version;
      }
      // Mint a stable task-scoped correlation ID when the scheduler emits the event.
      if (typeof event?.taskId === 'string' && typeof event?.planDigest === 'string') {
        allowed.correlationId = 'task:' + createHash('sha256')
          .update(String(event.missionId) + ':' + event.planDigest + ':' + event.taskId).digest('hex').slice(0, 48);
        const parentReceiptHash = taskReceiptTips.get(allowed.correlationId);
        if (parentReceiptHash) allowed.parentReceiptHash = parentReceiptHash;
      }
      const output = {};
      for (const key of ['reason', 'verification', 'resultDigest', 'permitId', 'toolName', 'actionDigest', 'expiresAt', 'status', 'workerProfileId', 'workerProfileVersion', 'planMaxParallelism', 'effectiveParallelism', 'activeTaskCount', 'source']) {
        if (event?.[key] !== undefined) output[key] = event[key];
      }
      const status = type.endsWith('_completed') ? 'completed'
        : type.endsWith('_unknown') ? 'unknown'
        : type.endsWith('_blocked') || type.endsWith('_unavailable') ? 'blocked' : 'running';
      const write = sharedJournal.append({
        kind: 'mission', name: type, status, input: allowed, output
      }).then(receipt => {
        if (allowed.correlationId) taskReceiptTips.set(allowed.correlationId, receipt.hash);
      }).catch(error => { journalWriteError ??= error; });
      pendingJournalWrites.push(write);
      await write;
      try { input.onEvent?.(event); } catch {}
      return write;
    };
    let result;
    if (input.toolRegistry) {
      const dispatcher = createMissionTaskDispatcher({
        registry: input.toolRegistry,
        bindings: input.missionToolBindings,
        botProfiles: trustedBotProfiles,
        authorizeTask: authorizer,
        verifyTask: verifier,
        consumeApproval: input.consumeApproval,
        now: input.now,
        ownerId: input.ownerId ?? 'commander',
        executeWorkspaceTask: input.executeWorkspaceTask ?? workspaceTaskExecutor,
        createTaskWorkspace: createTaskWorkspaceForRun,
        integrateTaskWorkspaceResult: integrateTaskWorkspaceForRun,
        runnerExecutor: missionRunnerExecutor,
        runnerCapabilityBindings: missionRunnerCapabilityBindings,
        missionAgentMessaging,
        executeMissionBotTask
      });
      result = await dispatcher.run({ ...input, getConcurrencyBudget, store: storeForRun, onEvent });
    } else {
      if (input.compiledPlan?.tasks?.some(task => task?.worker)) throw new Error('MISSION_BOT_DISPATCHER_REQUIRED');
      result = await executeMissionTaskGraph({
        ...input,
        getConcurrencyBudget,
        store: storeForRun,
        executeTask: input.executeTask ?? executeMissionTask,
        verifyTask: verifier,
        authorizeTask: authorizer,
        onEvent
      });
    }
    await Promise.all(pendingJournalWrites);
    if (journalWriteError) throw new Error('MISSION_JOURNAL_EVENT_PERSISTENCE_FAILED');
    await evaluateJournalAttention();
    await consolidateMissionExperience();
    return result;
  };

  const evaluateMissionTwin = async input => {
    if (typeof verifyMissionTwinTrial !== 'function') throw new Error('MISSION_TWIN_VERIFIER_UNAVAILABLE');
    const evaluation = await evaluateMissionTwinEvidence({
      ...input,
      verifyTrial: verifyMissionTwinTrial
    });
    const receipt = await sharedJournal.append({
      kind: 'mission',
      name: 'mission.twin_evaluated',
      status: evaluation.status === 'candidate_supported_on_holdout' ? 'completed' : 'blocked',
      input: {
        missionId, projectId,
        developmentSnapshotDigest: evaluation.trials.development.snapshotDigest,
        holdoutSnapshotDigest: evaluation.trials.holdout.snapshotDigest
      },
      output: {
        status: evaluation.status,
        decision: evaluation.decision,
        comparisons: evaluation.comparisons,
        promotionPerformed: false,
        policyChanged: false
      }
    });
    return Object.freeze({ ...evaluation, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const evaluateCognitiveAttention = async input => {
    const evaluation = rankCognitiveAttention(input);
    const receipt = await sharedJournal.append({
      kind: 'cognition',
      name: 'cognition.attention_evaluated',
      status: 'completed',
      input: {
        missionId, projectId,
        signalCount: evaluation.signalCount,
        focusId: evaluation.focus?.id ?? null
      },
      output: {
        status: evaluation.status,
        focus: evaluation.focus,
        ranked: evaluation.ranked,
        deferred: evaluation.deferred,
        policy: evaluation.policy
      }
    });
    return Object.freeze({
      ...evaluation,
      journalReceipt: { id: receipt.id, hash: receipt.hash }
    });
  };

  const consolidateMissionExperience = async ({ limit = 500 } = {}) =>
    consolidateExperience({ journal: sharedJournal, limit });

  const getMissionReplaySnapshot = async ({ missionId: requestedMissionId = missionId, limit = 600 } = {}) =>
    createMissionReplaySnapshot({ journal: sharedJournal, missionId: requestedMissionId, limit });

  const getMissionDnaSnapshot = async ({ missionId: requestedMissionId = missionId, limit = 600 } = {}) =>
    createMissionDnaSnapshot({ journal: sharedJournal, missionId: requestedMissionId, limit });

  const compareMissionDnaSnapshots = (left, right) => compareMissionDna(left, right);

  const getMissionCausalGraph = async ({ missionId: requestedMissionId = missionId, limit = 600 } = {}) =>
    buildMissionCausalGraph(await getMissionDnaSnapshot({ missionId: requestedMissionId, limit }));

  const getMissionEchoSignals = async ({ missionId: requestedMissionId = missionId, limit = 600 } = {}) =>
    projectMissionSignals(await getMissionDnaSnapshot({ missionId: requestedMissionId, limit }));

  const analyzeMissionEchoTomography = input => analyzeEchoTomography(input);

  const backtraceMissionReceipt = async ({ missionId: requestedMissionId = missionId, limit = 600, targetReceiptHash } = {}) => {
    const snapshot = await getMissionDnaSnapshot({ missionId: requestedMissionId, limit });
    const graph = buildMissionCausalGraph(snapshot);
    return backtraceMissionFailure({ snapshot, graph, targetReceiptHash });
  };

  const evaluateJournalAttention = async ({ currentFocusId = null, maxFocus = 5, limit = 48 } = {}) => {
    const signals = deriveAttentionSignalsFromJournal(sharedJournal.entries, { limit });
    return evaluateCognitiveAttention({ signals, currentFocusId, maxFocus });
  };

  const recordCausalExperiment = async experiment => {
    const result = await recordCausalExperimentInJournal({ journal: sharedJournal, experiment });
    if (result.status !== 'admitted' || typeof projectMemoryStore?.remember !== 'function') {
      return Object.freeze({ ...result, projectMemoryPersistence: { status: 'not_connected' } });
    }
    try {
      const stored = await projectMemoryStore.remember({
        projectId: result.lesson.scope.projectId,
        kind: 'lesson',
        text: ('Verifierad kausal lärdom ' + result.lesson.lessonId + ': ' + result.lesson.hypothesis.statement).slice(0, 390),
        by: 'agent',
        source: { missionId, runId },
        metadata: {
          schema: 'nyaninja/causal-lesson-memory/v1',
          lesson: result.lesson,
          sourceReceipt: { runId, receiptId: result.receipt.id, receiptHash: result.receipt.hash }
        }
      });
      return Object.freeze({
        ...result,
        projectMemoryPersistence: {
          status: 'persisted',
          recordId: stored?.record?.id ?? null
        }
      });
    } catch {
      return Object.freeze({
        ...result,
        projectMemoryPersistence: { status: 'not_run', reason: 'CAUSAL_LESSON_PROJECT_MEMORY_WRITE_FAILED' }
      });
    }
  };
  const recordPrediction = async prediction => recordPredictionInJournal({ journal: sharedJournal, prediction });
  const resolvePrediction = async input => resolvePredictionInJournal({ journal: sharedJournal, ...input });
  const summarizePredictionCalibration = async ({ projectId: scopeProjectId = projectId } = {}) =>
    summarizeCalibration({ journal: sharedJournal, projectId: scopeProjectId });

  const findCausalLessons = async query => {
    const local = await findCausalLessonsInJournal({ journal: sharedJournal, ...query });
    if (typeof projectMemoryStore?.list !== 'function') return local;
    const records = await projectMemoryStore.list({ projectId: query.projectId });
    const exact = records
      .filter(record => record?.kind === 'lesson' && record.status === 'active' &&
        record.metadata?.schema === 'nyaninja/causal-lesson-memory/v1')
      .map(record => record.metadata.lesson)
      .filter(lesson => lesson?.scope?.projectId === query.projectId &&
        lesson.scope.taskType === query.taskType &&
        lesson.scope.failureSignature === query.failureSignature &&
        lesson.scope.environmentDigest === query.environmentDigest &&
        lesson.scope.evaluatorDigest === query.evaluatorDigest &&
        lesson.scope.toolchainDigest === query.toolchainDigest);
    const byId = new Map([...exact, ...local].map(lesson => [lesson.lessonId, lesson]));
    return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };

  return Object.freeze({
    runId,
    journal: sharedJournal,
    recordCausalExperiment,
    findCausalLessons,
    recordPrediction,
    resolvePrediction,
    summarizePredictionCalibration,
    evaluateMissionTwin,
    evaluateCognitiveAttention,
    evaluateJournalAttention,
    getMissionReplaySnapshot,
    getMissionDnaSnapshot,
    compareMissionDnaSnapshots,
    getMissionCausalGraph,
    getMissionEchoSignals,
    analyzeMissionEchoTomography,
    backtraceMissionReceipt,
    consolidateMissionExperience,
    patternEngine,
    subNinja,
    runMissionTaskGraph: runMissionGraph,
    createMissionTaskWorkspace: createTaskWorkspaceForRun,
    integrateMissionTaskWorkspaceResult: integrateTaskWorkspaceForRun,
    runAgent: async input => {
      const result = await runAgent({
        ...input,
        runId: input?.runId ?? runId,
        journal: sharedJournal,
        idempotency: input?.idempotency ?? idempotency ?? undefined,
        checkpointStore: input?.checkpointStore ?? agentCheckpointStore ?? undefined,
        checkpointKey: input?.checkpointKey ?? input?.runId ?? runId,
        patternEngine,
        repository: input?.repository ?? repository,
        sourceCommitSha: input?.sourceCommitSha ?? sourceCommitSha,
        workspaceRevision: input?.workspaceRevision ?? workspaceRevision,
        specialistRoster: specialists.map(specialist => ({ id: specialist.id, role: specialist.role, focus: specialist.focus, mode: specialist.mode })),
        workerProfiles: trustedBotProfiles
      });
      await evaluateJournalAttention();
      await consolidateMissionExperience();
      return result;
    },
    runRepairAgent: input => runRepairAgent({
      ...input,
      projectId: input?.projectId ?? projectId,
      missionId: input?.missionId ?? missionId,
      repository: input?.repository ?? repository,
      sourceCommitSha: input?.sourceCommitSha ?? sourceCommitSha,
      workspaceRevision: input?.workspaceRevision ?? workspaceRevision,
      patternEngine,
      journal: sharedJournal
    }),
    runRepairAgentLoop: (input, options) => runRepairAgentLoop(
      repairInput => runRepairAgent({
        ...repairInput,
        projectId: repairInput?.projectId ?? projectId,
        missionId: repairInput?.missionId ?? missionId,
        repository: repairInput?.repository ?? repository,
        sourceCommitSha: repairInput?.sourceCommitSha ?? sourceCommitSha,
        workspaceRevision: repairInput?.workspaceRevision ?? workspaceRevision,
        patternEngine, journal: sharedJournal
      }),
      { ...input, journal: sharedJournal },
      options
    )
  });
}
