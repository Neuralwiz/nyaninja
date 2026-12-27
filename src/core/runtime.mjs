import { createHash } from 'node:crypto';
import { canonicalJson, memoryJournalStore, RunJournal } from './journal.mjs';
import { createMissionReplaySnapshot } from './mission-replay-projection.mjs';
import { createMissionDnaSnapshot, compareMissionDna, buildMissionCausalGraph } from './mission-dna.mjs';
import { projectMissionSignals, backtraceMissionFailure } from './echo-field.mjs';
import { analyzeEchoTomography } from './echo-tomography.mjs';
import { runAgent } from './agent-loop.mjs';
import { createMissionWorkerModelExecutor } from './mission-worker-model-executor.mjs';
import { runMissionTaskGraph as executeMissionTaskGraph } from './mission-task-scheduler.mjs';
import { createMissionTaskDispatcher } from './mission-task-dispatcher.mjs';
import { deriveMissionConcurrencyBudget } from './mission-concurrency-budget.mjs';
import { createMissionPostureController } from './mission-posture-controller.mjs';
import { createCapabilityGraph, analyzeCapabilityPrerequisites } from './capability-graph.mjs';
import { buildPredictiveRealitySnapshot } from '../reality/predictive-reality-loop.mjs';
import { evaluateMissionTwin as evaluateMissionTwinEvidence } from './mission-twin.mjs';
import { currentJournalActions, deriveAttentionSignalsFromJournal, rankCognitiveAttention } from './cognitive-attention.mjs';
import { consolidateMissionExperience as consolidateExperience, deriveVerifiedExperienceLesson } from '../reality/experience-consolidation.mjs';
import { runRepairAgent, runRepairAgentLoop } from '../repair/repair-agent.mjs';
import { createPatternEngine } from '../patterns/pattern-engine.mjs';
import { createSubNinjaBridge } from '../patterns/subninja-bridge.mjs';
import { createMissionTaskWorkspace, integrateMissionTaskWorkspaceResult } from './mission-task-workspace.mjs';
import { createMissionWorkspaceEditExecutor } from './mission-workspace-edit-executor.mjs';
import { runSubNinjaReview } from './subninja-review.mjs';
import { normalizeBotProfiles } from './bot-profiles.mjs';
import { findCausalLessons as findCausalLessonsInJournal, recordCausalExperiment as recordCausalExperimentInJournal } from '../reality/causal-learning.mjs';
import { recordPrediction as recordPredictionInJournal, resolvePrediction as resolvePredictionInJournal, summarizePredictionCalibration as summarizeCalibration, derivePredictionPreparation as derivePreparation } from '../reality/prediction-calibration.mjs';
import { runMissionIntelligencePulse } from './mission-intelligence-pulse.mjs';
import { createCognitiveSkillEngine } from '../reality/cognitive-skill-engine.mjs';
import { bindEvidenceDrivenSkillRetrieval } from './capability-reuse.mjs';
import { closeCognitiveFlywheel, recordFlywheelPrediction } from '../reality/cognitive-flywheel.mjs';
import { deriveOperatorInvestigationResult } from '../reality/investigation-runtime.mjs';
import { critiqueEngineeringCandidate } from './engineering-invariant-critic.mjs';

/**
 * Compose one NyaNinja runtime around one authoritative run journal.
 * Providers, proof verification and specialist workers remain explicit adapters.
 */
export function createNyaNinjaRuntime({
  runId, journal = null, store = memoryJournalStore(), idempotency = null, verifyPatternProof = null,
  verifySkill = null, investigationObserver = null, investigationLiveFetch = null,
  specialists = [], botProfiles = [], projectId = null, missionId = null, attemptId = null, repository = null,
  sourceCommitSha = null, workspaceRevision = null, now = () => new Date(),
  missionTaskStore = null, agentCheckpointStore = null, executeMissionTask = null, verifyMissionTask = null, authorizeMissionTask = null, projectWorkspaceStore = null, executeWorkspaceTask = null, projectMemoryStore = null, verifyMissionTwinTrial = null, getMissionConcurrencyTelemetry = null, getMissionPostureSignals = null, missionPostureState = null, missionRunnerExecutor = null, missionRunnerCapabilityBindings = [], missionWorkerModelFactory = null, missionWorkerMessageToolFactory = null
} = {}) {
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('RUNTIME_RUN_ID_REQUIRED');
  if (getMissionConcurrencyTelemetry !== null && typeof getMissionConcurrencyTelemetry !== 'function') throw new Error('RUNTIME_CONCURRENCY_TELEMETRY_PROVIDER_INVALID');
  if (getMissionPostureSignals !== null && typeof getMissionPostureSignals !== 'function') throw new Error('RUNTIME_POSTURE_SIGNAL_PROVIDER_INVALID');
  const missionPosture = createMissionPostureController(missionPostureState);
  const trustedBotProfiles = normalizeBotProfiles(botProfiles);
  const sharedJournal = journal ?? new RunJournal({ runId, store, now, projectId, missionId, attemptId });
  const missionWorkerModelExecutor = typeof missionWorkerModelFactory === 'function'
    ? createMissionWorkerModelExecutor({ modelFactory: missionWorkerModelFactory, journal: sharedJournal, messageToolFactory: missionWorkerMessageToolFactory })
    : null;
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
  const reuseContext = { priorReceipts: [] };
  const cognitiveSkillEngine = bindEvidenceDrivenSkillRetrieval(createCognitiveSkillEngine({
    journal: sharedJournal,
    patternEngine,
    projectId,
    verifySkill,
    persistSkill: projectMemoryStore?.remember && projectId ? async ({ skill, receipt }) => {
      await projectMemoryStore.remember({
        projectId, kind: 'lesson',
        text: ('Skill ' + skill.skillId + ' v' + (skill.version ?? 1) + ': ' + skill.title).slice(0, 390),
        by: 'agent', source: { missionId, runId },
        metadata: {
          schema: 'nyaninja/cognitive-skill-memory/v1', projectId, skill,
          verificationStatus: skill.status === 'proven_in_scope' ? 'passed' : 'not_run',
          independentVerifier: skill.status === 'proven_in_scope',
          proofDigest: skill.proofDigest ?? skill.skillSha256,
          sourceReceipt: { runId, receiptId: receipt?.id, receiptHash: receipt?.hash }
        }
      });
    } : null
  }), {
    getReceipts: () => [...reuseContext.priorReceipts, ...(sharedJournal.entries ?? [])]
  });
  let missionWriteReviewCount = 0;
  const missionWorkspaceEditExecutor = createMissionWorkspaceEditExecutor({
    reviewCandidate: async input => {
      const critic = critiqueEngineeringCandidate({
        edits: Array.isArray(input.edits) ? input.edits : Array.isArray(input.changedFiles) ? input.changedFiles : []
      });
      if (critic.ok !== true) return {
        status: 'rejected', reviewer: 'engineering-invariant-critic', reason: critic.reasons.join(','),
        candidateDigest: input.candidateDigest
      };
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
        candidateDigest: input.candidateDigest,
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

  const runMissionGraph = async (input = {}) => {
    const storeForRun = input.store ?? missionTaskStore;
    const getConcurrencyBudget = async context => {
      const telemetry = typeof getMissionConcurrencyTelemetry === 'function'
        ? await getMissionConcurrencyTelemetry(context) : null;
      const delegatedBudget = !telemetry && typeof input.getConcurrencyBudget === 'function'
        ? await input.getConcurrencyBudget(context) : null;
      const resourceBudget = telemetry
        ? deriveMissionConcurrencyBudget({
          telemetry, planMaxParallelism: context.planMaxParallelism,
          expectedRuntimeId: typeof context.projectId === 'string' ? context.projectId : null
        })
        : delegatedBudget !== null
          ? delegatedBudget
          : { maxParallelism: context.planMaxParallelism, source: 'plan-ceiling' };
      const resourceMaxParallelism = Number.isInteger(resourceBudget)
        ? resourceBudget : resourceBudget?.maxParallelism;
      if (!Number.isInteger(resourceMaxParallelism) || resourceMaxParallelism < 0) {
        throw new Error('RUNTIME_CONCURRENCY_BUDGET_INVALID');
      }
      const scope = 'mission:' + context.missionId;
      // Refresh built-in journal attention on every dispatch decision. Optional
      // external sensors add runner/resource observations; they do not replace it.
      const externalSignals = typeof getMissionPostureSignals === 'function'
        ? await getMissionPostureSignals({ ...context, telemetry }) : [];
      if (!Array.isArray(externalSignals)) throw new Error('RUNTIME_POSTURE_SIGNALS_INVALID');
      const readiness = await evaluateMissionReadiness({ scope, additionalSignals: externalSignals });
      const currentPosture = missionPosture.getPosture(scope);
      return {
        ...missionPosture.getConcurrencyBudget({
          scope, planMaxParallelism: context.planMaxParallelism,
          resourceMaxParallelism: Math.min(context.planMaxParallelism, resourceMaxParallelism)
        }),
        source: currentPosture.level === 'normal'
          ? (resourceBudget.source ?? 'caller-budget')
          : (resourceBudget.source ?? 'caller-budget') + '+attention-posture',
        posture: currentPosture.level,
        postureScore: currentPosture.score
      };
    };
    const verifier = input.verifyTask ?? verifyMissionTask;
    const authorizer = input.authorizeTask ?? authorizeMissionTask;
    const pendingJournalWrites = [];
    const taskReceiptTips = new Map();
    let journalWriteError = null;
    const onEvent = async event => {
      const type = typeof event?.type === 'string' && event.type.startsWith('mission.') && /^[a-z_]{1,80}$/.test(event.type.slice(8))
        ? event.type : 'mission.event';
      const allowed = {};
      for (const key of ['missionId', 'projectId', 'planDigest', 'taskId', 'taskIds', 'claimId', 'permitId', 'toolName', 'actionDigest', 'expiresAt', 'status', 'workerProfileId', 'workerProfileVersion', 'workerRunId', 'phase', 'planMaxParallelism', 'effectiveParallelism', 'activeTaskCount', 'source', 'posture', 'postureScore', 'scope', 'error', 'code', 'observedError', 'taskState', 'argumentNames', 'validationCode', 'validationPath']) {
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
      for (const key of ['reason', 'verification', 'resultDigest', 'permitId', 'toolName', 'actionDigest', 'expiresAt', 'status', 'workerProfileId', 'workerProfileVersion', 'workerRunId', 'phase', 'planMaxParallelism', 'effectiveParallelism', 'activeTaskCount', 'source', 'posture', 'postureScore', 'scope', 'error', 'code', 'observedError', 'claimId', 'taskState', 'argumentNames', 'validationCode', 'validationPath']) {
        if (event?.[key] !== undefined) output[key] = event[key];
      }
      const status = type.endsWith('_completed') || type === 'mission.task_reverified' ? 'completed'
        : type.endsWith('_unknown') ? 'unknown'
        : type.endsWith('_blocked') || type.endsWith('_unavailable') ? 'blocked' : 'running';
      const write = sharedJournal.append({
        kind: 'mission', name: type, status, input: allowed, output
      }).then(receipt => {
        if (allowed.correlationId) taskReceiptTips.set(allowed.correlationId, receipt.hash);
      }).catch(error => { journalWriteError ??= error; });
      pendingJournalWrites.push(write);
      await write;
      try { await input.onEvent?.(event); } catch {}
      return write;
    };
    reuseContext.priorReceipts = Array.isArray(input?.priorMissionReceipts) ? input.priorMissionReceipts : [];
    if (projectId) {
      try {
        let reusedSkillIds = [];
        try {
          await cognitiveSkillEngine.hydrate?.();
          const skills = await cognitiveSkillEngine.retrieveSkills({ query: input?.goal ?? '', limit: 3 });
          reusedSkillIds = Array.isArray(skills) ? skills.map(item => item.skillId).filter(Boolean) : [];
        } catch {}
        await recordFlywheelPrediction({
          journal: sharedJournal, projectId, goal: input?.goal ?? '',
          reusedSkillIds, phase: reusedSkillIds.length ? 'reuse' : 'investigation'
        });
      } catch {}
    }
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
        executeMissionWorkerTask: missionWorkerModelExecutor
          ? workerInput => missionWorkerModelExecutor.executeTask({ ...workerInput, onEvent })
          : null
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
    try {
      const observer = input?.investigationObserver ?? investigationObserver;
      const liveFetch = input?.investigationLiveFetch ?? investigationLiveFetch;
      const investigationResult = input?.investigationResult ?? (observer
        ? await deriveOperatorInvestigationResult({
          journal: sharedJournal, goal: input?.goal ?? '', observer, liveFetch
        })
        : null);
      await closeCognitiveFlywheel({
        journal: sharedJournal, skillEngine: cognitiveSkillEngine, projectId,
        goal: input?.goal ?? '', observer, liveFetch, investigationResult
      });
    } catch (error) {
      await sharedJournal.append({
        kind: 'cognition', name: 'cognition.flywheel_closed', status: 'failed',
        input: { projectId, goalDigest: createHash('sha256').update(String(input?.goal ?? '')).digest('hex') },
        output: { reason: String(error?.message ?? error).slice(0, 120), authority: 'observation_only' }
      }).catch(() => null);
    }
    if (projectId && missionId) {
      await runMissionIntelligencePulse({ journal: sharedJournal, missionId, projectId });
    }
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

  const consolidateMissionExperience = async ({ limit = 500 } = {}) => {
    const result = await consolidateExperience({ journal: sharedJournal, limit });
    if (result.status !== 'consolidated' || typeof projectMemoryStore?.remember !== 'function' || !projectId || !missionId) {
      return result;
    }
    const lesson = deriveVerifiedExperienceLesson({ journal: sharedJournal, projectId, consolidation: result });
    if (lesson.status !== 'eligible') {
      return Object.freeze({ ...result, projectMemoryPersistence: { status: 'not_eligible', reason: lesson.reason } });
    }
    try {
      const stored = await projectMemoryStore.remember({
        projectId,
        kind: 'lesson',
        text: lesson.text,
        by: 'agent',
        source: { missionId, runId },
        metadata: lesson.metadata
      });
      return Object.freeze({
        ...result,
        projectMemoryPersistence: { status: 'persisted', recordId: stored?.record?.id ?? null }
      });
    } catch {
      return Object.freeze({
        ...result,
        projectMemoryPersistence: { status: 'not_run', reason: 'VERIFIED_EXPERIENCE_PROJECT_MEMORY_WRITE_FAILED' }
      });
    }
  };

  const getMissionReplaySnapshot = async ({
    missionId: requestedMissionId = missionId, limit = 600, goal = null, executionStatus = null
  } = {}) =>
    createMissionReplaySnapshot({
      journal: sharedJournal, missionId: requestedMissionId, limit, goal, executionStatus
    });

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

  // Bridge journal-backed attention into the shared scoped readiness field.
  // Only signals with observed journal receipts can raise protective posture.
  const evaluateMissionReadiness = async ({ scope = missionId ? 'mission:' + missionId : 'run:' + runId,
    currentFocusId = null, maxFocus = 5, limit = 48, nowMs = Date.now(), additionalSignals = [], record = true } = {}) => {
    if (!Array.isArray(additionalSignals) || additionalSignals.length > 32) {
      throw new Error('RUNTIME_READINESS_SENSOR_INPUT_INVALID');
    }
    const signals = deriveAttentionSignalsFromJournal(sharedJournal.entries, { limit: Math.min(limit, 64 - additionalSignals.length) });
    const attention = record ? await evaluateCognitiveAttention({ signals, currentFocusId, maxFocus })
      : rankCognitiveAttention({ signals, currentFocusId, maxFocus });
    const sourceById = new Map(signals.map(signal => [signal.id, signal]));
    const postureSignals = [...attention.ranked, ...attention.deferred].map(item => {
      const source = sourceById.get(item.id);
      const observed = source?.evidence?.some(evidence => evidence.kind === 'observed');
      return {
        id: 'attention:' + item.id,
        score: item.score,
        evidence: observed ? 'observed' : 'inferred',
        ttlMs: item.kind === 'blocker' ? 45_000 : 30_000
      };
    });
    postureSignals.push(...additionalSignals.map(signal => ({
      id: 'sensor:' + signal.id,
      score: signal.score,
      evidence: signal.evidence ?? 'observed',
      ttlMs: signal.ttlMs
    })));
    const posture = missionPosture.observe({ scope, signals: postureSignals, replaceAttention: true, nowMs });
    // PHANTOM-style journal reconciliation and bounded Shadow preparation share
    // this run's canonical journal and current readiness projection.
    const predictiveReality = await buildPredictiveRealitySnapshot({
      journal: sharedJournal, scope, attention, posture, nowMs
    });
    const preparation = posture.level === 'protective'
      ? ['pause_new_dispatch', 'preserve_current_checkpoint', 'require_fresh_verification_before_resume']
      : posture.level === 'cautious'
        ? ['reduce_parallelism', 'increase_observation', 'checkpoint_before_mutation', 'prepare_alternative_strategy']
        : posture.level === 'alert'
          ? ['increase_observation', 'prepare_alternative_strategy']
          : ['continue_normal_observation'];
    const receipt = record ? await sharedJournal.append({
      kind: 'cognition', name: 'mission.readiness_evaluated', status: 'completed',
      input: { scope, attentionSignalCount: attention.signalCount },
      output: {
        level: posture.level, score: posture.score,
        activeSignalCount: posture.activeSignalCount,
        preparation,
        predictiveReality: {
          status: predictiveReality.status,
          snapshotDigest: predictiveReality.snapshotDigest ?? null,
          journalIntegrity: predictiveReality.phantom.journalIntegrity,
          phantomStatus: predictiveReality.phantom.status,
          shadowStatus: predictiveReality.shadow.status,
          shadowBranchCount: predictiveReality.shadow.branches.length,
          forecastCount: predictiveReality.shadow.forecastCount ?? 0,
          actionTaken: false,
          permissionsChanged: false
        },
        actionTaken: false, permissionsChanged: false
      }
    }) : null;
    return Object.freeze({
      schema: 'nyaninja/mission-readiness/v1', scope, posture, attention,
      preparation: Object.freeze(preparation),
      predictiveReality,
      journalReceipt: receipt ? { id: receipt.id, hash: receipt.hash } : null,
      execution: 'not_performed',
      permissionsChanged: false
    });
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
  const prepareForPredictedOutcomes = input => derivePreparation({ journal: sharedJournal, ...input });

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

  const getCapabilityGraph = ({gameplay = false} = {}) => createCapabilityGraph({
    capabilities: [
      {
        id: 'run-journal', version: '1.0.0', domain: 'perception', title: 'Canonical run journal',
        description: 'Sequence-ordered, hash-chained receipts shared by the runtime.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [], outputs: [{ id: 'entries', type: 'nyaninja.journal.entries.v1' }],
        evidence: [{ kind: 'source', ref: 'src/core/journal.mjs' }, { kind: 'test', ref: 'test/mission-causal-journal.test.mjs' }]
      },
      {
        id: 'cognitive-attention', version: '1.0.0', domain: 'cognition', title: 'Cognitive attention',
        description: 'Ranks observed and inferred signals; only observed evidence can qualify for interruption.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'journal', type: 'nyaninja.journal.entries.v1' }],
        outputs: [{ id: 'ranked', type: 'nyaninja.attention.ranked.v1' }],
        evidence: [{ kind: 'source', ref: 'src/core/cognitive-attention.mjs' }, { kind: 'test', ref: 'test/cognitive-attention.test.mjs' }]
      },
      {
        id: 'mission-posture', version: '1.0.0', domain: 'readiness', title: 'Scoped readiness posture',
        description: 'Turns scoped signals into bounded readiness and a concurrency ceiling; it does not authorize actions.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'attention', type: 'nyaninja.attention.ranked.v1' }],
        outputs: [
          { id: 'posture', type: 'nyaninja.mission.posture.v1' },
          { id: 'concurrency', type: 'nyaninja.mission.concurrency-budget.v1' }
        ],
        evidence: [{ kind: 'source', ref: 'src/core/mission-posture-controller.mjs' }, { kind: 'test', ref: 'test/mission-posture-controller.test.mjs' }]
      },
      {
        id: 'predictive-reality', version: '1.0.0', domain: 'reality', title: 'PHANTOM and Shadow reconciliation',
        description: 'Reconciles journal state and prepares bounded contingencies from attention and posture.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [
          { id: 'journal', type: 'nyaninja.journal.entries.v1' },
          { id: 'attention', type: 'nyaninja.attention.ranked.v1' },
          { id: 'posture', type: 'nyaninja.mission.posture.v1' }
        ],
        outputs: [{ id: 'projection', type: 'nyaninja.reality.projection.v1' }],
        evidence: [{ kind: 'source', ref: 'src/reality/predictive-reality-loop.mjs' }, { kind: 'test', ref: 'test/predictive-reality-loop.test.mjs' }, { kind: 'test', ref: 'test/runtime-predictive-reality.test.mjs' }]
      },
      {
        id: 'mission-task-scheduler', version: '1.0.0', domain: 'execution', title: 'Mission task scheduler',
        description: 'Consumes a runtime concurrency ceiling without exceeding the committed plan ceiling.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'readiness-budget', type: 'nyaninja.mission.concurrency-budget.v1' }],
        outputs: [{ id: 'task-outcomes', type: 'nyaninja.mission.task-outcomes.v1' }],
        evidence: [{ kind: 'source', ref: 'src/core/mission-task-scheduler.mjs' }, { kind: 'test', ref: 'test/runtime-mission-posture.test.mjs' }]
      },
      {
        id: 'agent-loop', version: '1.0.0', domain: 'execution', title: 'Adaptive agent loop',
        description: 'Runs tool steps, consumes strategy feedback and records bounded checkpoint state.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'strategy-decisions', type: 'nyaninja.agent.strategy-decisions.v1' },
          { id: 'readiness', type: 'nyaninja.reality.projection.v1' },
          { id: 'skills', type: 'nyaninja.cognitive.skills.v1', required: false },
          { id: 'composed-strategy', type: 'nyaninja.cognitive.skill-composition.v1', required: false },
          ...(gameplay ? [{id:'quality', type:'nyaninja.game.quality-decision.v1'}] : [])],
        outputs: [{ id: 'tool-receipts', type: 'nyaninja.agent.tool-receipts.v1' },
          ...(gameplay ? [
            {id:'playtest', type:'nyaninja.game.claim-ledger.v1'},
            {id:'requirements', type:'nyaninja.game.contract.v1'},
            {id:'objectives', type:'nyaninja.game.claim-bindings.v1'}
          ] : [])],
        evidence: [{ kind: 'source', ref: 'src/core/agent-loop.mjs' }, { kind: 'test', ref: 'test/agent-loop.test.mjs' }]
      },
      {
        id: 'progress-ledger', version: '1.0.0', domain: 'learning', title: 'Progress ledger',
        description: 'Distinguishes new evidence and resolved failures from repeated activity or regression.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'receipts', type: 'nyaninja.agent.tool-receipts.v1' }],
        outputs: [{ id: 'transitions', type: 'nyaninja.progress.transitions.v1' }],
        evidence: [{ kind: 'source', ref: 'src/core/progress-ledger.mjs' }, { kind: 'test', ref: 'test/progress-ledger.test.mjs' }]
      },
      {
        id: 'mission-inertia', version: '1.0.0', domain: 'adaptation', title: 'Mission inertia controller',
        description: 'Turns deterministic progress transitions into bounded probe, freeze and resume guidance.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'transitions', type: 'nyaninja.progress.transitions.v1' }],
        outputs: [{ id: 'decisions', type: 'nyaninja.agent.strategy-decisions.v1' }],
        evidence: [{ kind: 'source', ref: 'src/core/mission-inertia-controller.mjs' }, { kind: 'test', ref: 'test/mission-inertia-controller.test.mjs' }]
      },
      {
        id: 'cognitive-skill-engine', version: '1.0.0', domain: 'cognition', title: 'Cognitive skill engine',
        description: 'Turns verified investigation experience into typed Pattern Engine skills; retrieval is reference-only.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'journal', type: 'nyaninja.journal.entries.v1' }],
        outputs: [{ id: 'skills', type: 'nyaninja.cognitive.skills.v1' }],
        evidence: [{ kind: 'source', ref: 'src/reality/cognitive-skill-engine.mjs' }, { kind: 'test', ref: 'test/cognitive-skill-engine.test.mjs' }]
      },
      {
        id: 'cognitive-skill-composition', version: '1.0.0', domain: 'cognition', title: 'Verified skill composition',
        description: 'Combines only proven in-scope skills into a bounded reference strategy. The graph does not execute the strategy.',
        maturity: { implementation: 'present', integration: 'connected', verification: 'passed', deployment: 'unverified' },
        inputs: [{ id: 'skills', type: 'nyaninja.cognitive.skills.v1' }],
        outputs: [{ id: 'strategy', type: 'nyaninja.cognitive.skill-composition.v1' }],
        evidence: [{ kind: 'source', ref: 'src/reality/cognitive-skill-engine.mjs' }, { kind: 'test', ref: 'test/cognitive-skill-engine.test.mjs' }]
      },
      {
        id: 'gameplay-reality-feedback', version: '1.0.0', domain: 'reality', title: 'Gameplay reality feedback adapter',
        description: 'Maps artifact-bound playtest claims into quality decisions when a game Worker supplies the authenticated build adapter.',
        maturity: { implementation: 'present', integration: gameplay ? 'connected' : 'not_connected', verification: 'passed', deployment: 'unverified' },
        inputs: [
          { id: 'claim-ledger', type: 'nyaninja.game.claim-ledger.v1' },
          { id: 'contract', type: 'nyaninja.game.contract.v1' },
          { id: 'bindings', type: 'nyaninja.game.claim-bindings.v1' }
        ],
        outputs: [{ id: 'quality-decision', type: 'nyaninja.game.quality-decision.v1' }],
        evidence: [{ kind: 'source', ref: 'src/reality/gameplay-reality-feedback.mjs' }, { kind: 'test', ref: 'test/gameplay-reality-feedback.test.mjs' }]
      }
    ],
    connections: [
      ...(gameplay ? [
        ...[['playtest','claim-ledger'],['requirements','contract'],['objectives','bindings']].map(([from,to]) => ({
          from:{capability:'agent-loop',port:from}, to:{capability:'gameplay-reality-feedback',port:to},
          evidence:'project_build supplies a signed playtest and exact project objective bindings'
        })),
        {from:{capability:'gameplay-reality-feedback',port:'quality-decision'}, to:{capability:'agent-loop',port:'quality'},
          evidence:'Worker passes journal-derived gameFeedback to the model and finish guard'}
      ] : []),
      { from: { capability: 'run-journal', port: 'entries' }, to: { capability: 'cognitive-attention', port: 'journal' }, evidence: 'evaluateMissionReadiness derives signals from sharedJournal.entries' },
      { from: { capability: 'cognitive-attention', port: 'ranked' }, to: { capability: 'mission-posture', port: 'attention' }, evidence: 'evaluateMissionReadiness maps ranked attention into scoped posture signals' },
      { from: { capability: 'run-journal', port: 'entries' }, to: { capability: 'predictive-reality', port: 'journal' }, evidence: 'buildPredictiveRealitySnapshot reconciles the shared RunJournal' },
      { from: { capability: 'cognitive-attention', port: 'ranked' }, to: { capability: 'predictive-reality', port: 'attention' }, evidence: 'Shadow projection consumes ranked and deferred attention' },
      { from: { capability: 'mission-posture', port: 'posture' }, to: { capability: 'predictive-reality', port: 'posture' }, evidence: 'Shadow preparation is posture-aware' },
      { from: { capability: 'mission-posture', port: 'concurrency' }, to: { capability: 'mission-task-scheduler', port: 'readiness-budget' }, evidence: 'runMissionGraph applies the posture concurrency budget' },
      { from: { capability: 'predictive-reality', port: 'projection' }, to: { capability: 'agent-loop', port: 'readiness' }, evidence: 'runtime.runAgent refreshes journal integrity and shadow preparation before planning and dispatch' },
      { from: { capability: 'agent-loop', port: 'tool-receipts' }, to: { capability: 'progress-ledger', port: 'receipts' }, evidence: 'agent-loop observes receipts produced during the current step' },
      { from: { capability: 'progress-ledger', port: 'transitions' }, to: { capability: 'mission-inertia', port: 'transitions' }, evidence: 'agent-loop passes deterministic progress transitions to inertiaController.observe' },
      { from: { capability: 'mission-inertia', port: 'decisions' }, to: { capability: 'agent-loop', port: 'strategy-decisions' }, evidence: 'agent-loop records and applies bounded probe, freeze and resume directives' },
      { from: { capability: 'run-journal', port: 'entries' }, to: { capability: 'cognitive-skill-engine', port: 'journal' }, evidence: 'Cognitive skills hydrate from the shared RunJournal and Pattern Engine' },
      { from: { capability: 'cognitive-skill-engine', port: 'skills' }, to: { capability: 'agent-loop', port: 'skills' }, evidence: 'Operator retrieves proven investigation skills as untrusted reference data' },
      { from: { capability: 'cognitive-skill-engine', port: 'skills' }, to: { capability: 'cognitive-skill-composition', port: 'skills' }, evidence: 'composeSkills accepts only proven in-scope skills' },
      { from: { capability: 'cognitive-skill-composition', port: 'strategy' }, to: { capability: 'agent-loop', port: 'composed-strategy' }, evidence: 'Composed strategies stay reference-only and cannot grant permission or skip verification' }
    ]
  });

  return Object.freeze({
    runId,
    journal: sharedJournal,
    recordCausalExperiment,
    findCausalLessons,
    recordPrediction,
    resolvePrediction,
    summarizePredictionCalibration,
    prepareForPredictedOutcomes,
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
    cognitiveSkillEngine,
    subNinja,
    runMissionTaskGraph: runMissionGraph,
    evaluateMissionReadiness,
    getCapabilityGraph,
    analyzeCapabilityPrerequisites: ({ gameplay = false, ...query } = {}) =>
      analyzeCapabilityPrerequisites(getCapabilityGraph({ gameplay }), query),
    getMissionPosture: (scope, nowMs) => missionPosture.getPosture(scope, nowMs),
    getMissionPostureSnapshot: () => missionPosture.snapshot(),
    createMissionTaskWorkspace: createTaskWorkspaceForRun,
    integrateMissionTaskWorkspaceResult: integrateTaskWorkspaceForRun,
    runAgent: async input => {
      const observeReadiness = async () => {
        const identity = missionId ? 'mission:' + missionId : 'run:' + runId;
        const scope = /^[a-zA-Z0-9._:-]{1,120}$/.test(identity) ? identity
          : 'operator:' + createHash('sha256').update(identity).digest('hex');
        const additionalSignals = getMissionPostureSignals
          ? await getMissionPostureSignals({ missionId, runId, projectId, telemetry: null }) : [];
        const view = await evaluateMissionReadiness({ scope, additionalSignals, record: false });
        const { phantom, shadow, snapshotDigest } = view.predictiveReality;
        if (phantom.journalIntegrity !== 'valid') throw new Error('JOURNAL_INTEGRITY_INVALID');
        return {
          level: view.posture.level, focus: view.attention.focus?.id ?? null,
          snapshotDigest, journalStatus: phantom.status, unresolved: phantom.summary.unresolvedCount,
          preparation: view.preparation, probe: shadow.branches[0]?.preparation ?? []
        };
      };
      if (!await sharedJournal.verify()) return { status: 'blocked', reason: 'JOURNAL_INTEGRITY_INVALID', dispatchPaused: true, receipts: [], journal: sharedJournal };
      reuseContext.priorReceipts = Array.isArray(input?.priorMissionReceipts) ? input.priorMissionReceipts : [];
      if (projectId) {
        try {
          let reusedSkillIds = [];
          try {
            await cognitiveSkillEngine.hydrate?.();
            const skills = await cognitiveSkillEngine.retrieveSkills({ query: input?.goal ?? '', limit: 3 });
            reusedSkillIds = Array.isArray(skills) ? skills.map(item => item.skillId).filter(Boolean) : [];
          } catch {}
          await recordFlywheelPrediction({
            journal: sharedJournal, projectId, goal: input?.goal ?? '',
            reusedSkillIds, phase: reusedSkillIds.length ? 'reuse' : 'investigation'
          });
        } catch {}
      }
      const result = await runAgent({
        ...input,
        runId: input?.runId ?? runId,
        journal: sharedJournal,
        idempotency: input?.idempotency ?? idempotency ?? undefined,
        checkpointStore: input?.checkpointStore ?? agentCheckpointStore ?? undefined,
        checkpointKey: input?.checkpointKey ?? input?.runId ?? runId,
        findCausalLessons, observeReadiness,
        patternEngine,
        cognitiveSkillEngine,
        repository: input?.repository ?? repository,
        sourceCommitSha: input?.sourceCommitSha ?? sourceCommitSha,
        workspaceRevision: input?.workspaceRevision ?? workspaceRevision,
        specialistRoster: specialists.map(specialist => ({ id: specialist.id, role: specialist.role, focus: specialist.focus, mode: specialist.mode })),
        workerProfiles: trustedBotProfiles,
        capabilityGraph: input?.capabilityGraph ?? getCapabilityGraph(),
        systemContextFocusCapabilityIds: input?.systemContextFocusCapabilityIds ?? []
      });
      if (result.reason !== 'JOURNAL_INTEGRITY_INVALID') {
        await evaluateJournalAttention();
        await consolidateMissionExperience();
        try {
          const observer = input?.investigationObserver ?? investigationObserver;
          const liveFetch = input?.investigationLiveFetch ?? investigationLiveFetch;
          const investigationResult = input?.investigationResult ?? result?.investigationResult ?? (observer
            ? await deriveOperatorInvestigationResult({
              journal: sharedJournal, goal: input?.goal ?? '', observer, liveFetch
            })
            : null);
          await closeCognitiveFlywheel({
            journal: sharedJournal, skillEngine: cognitiveSkillEngine, projectId,
            goal: input?.goal ?? '', observer, liveFetch, investigationResult
          });
        } catch (error) {
          await sharedJournal.append({
            kind: 'cognition', name: 'cognition.flywheel_closed', status: 'failed',
            input: { projectId, goalDigest: createHash('sha256').update(String(input?.goal ?? '')).digest('hex') },
            output: { reason: String(error?.message ?? error).slice(0, 120), authority: 'observation_only' }
          }).catch(() => null);
        }
        if (projectId && missionId) {
          await runMissionIntelligencePulse({ journal: sharedJournal, missionId, projectId });
        }
      }
      const dispatchPaused = ['MISSION_PROTECTIVE_HOLD', 'MISSION_READINESS_UNAVAILABLE', 'JOURNAL_INTEGRITY_INVALID',
        'AGENT_CHECKPOINT_WORKSPACE_REVISION_UNAVAILABLE'].includes(result.reason) ||
        currentJournalActions(sharedJournal.entries).some(row => row.pendingEffect);
      return dispatchPaused ? { ...result, dispatchPaused } : result;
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
