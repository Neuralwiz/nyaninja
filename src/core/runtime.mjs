import { createHash, randomBytes } from 'node:crypto';
import { canonicalJson, memoryJournalStore, RunJournal } from './journal.mjs';
import { createMissionReplaySnapshot } from './mission-replay-projection.mjs';
import { createMissionDnaSnapshot, compareMissionDna, buildMissionCausalGraph } from './mission-dna.mjs';
import { projectMissionSignals, backtraceMissionFailure } from './echo-field.mjs';
import { analyzeEchoTomography } from './echo-tomography.mjs';
import { runAgent } from './agent-loop.mjs';
import { runMissionTaskGraph as executeMissionTaskGraph } from './mission-task-scheduler.mjs';
import { createMissionTaskDispatcher } from './mission-task-dispatcher.mjs';
import { deriveMissionConcurrencyBudget } from './mission-concurrency-budget.mjs';
import { evaluateMissionTwin as evaluateMissionTwinEvidence } from './mission-twin.mjs';
import { verifyWorldEvidence } from './world-evidence.mjs';
import { createToolImmuneController } from './tool-immune-engine.mjs';
import { createAdversarialExperimentPlan, runAdversarialExperiment } from './adversarial-experiment-engine.mjs';
import { createCapabilityExperiment as buildCapabilityExperiment, evaluateCapabilityExperiment as evaluateCapabilityEvidence } from './capability-discovery-lab.mjs';
import { evaluatePairedCapabilityRuns } from './capability-paired-evaluation.mjs';
import { createWorldModel as buildWorldModel } from '../worldforge/world-model.mjs';
import { createWorldHoldoutRequest, verifyWorldHoldoutAttestation as verifyWorldHoldoutShape } from '../worldforge/world-holdout-vault.mjs';
import { simulateWorld as simulateWorldModel } from '../worldforge/world-engine.mjs';
import { createWorldBreakPlan as buildWorldBreakPlan, verifyWorldBreakPlan } from '../worldforge/world-breaker.mjs';
import { compareWorlds as compareWorldModels, createWorldTransferHypothesis as buildWorldTransferHypothesis } from '../worldforge/world-comparison.mjs';
import { createWorldPolicySet as buildWorldPolicySet, evaluateWorldPolicies as evaluateWorldPolicyProposals, verifyWorldPolicyEvaluation, verifyWorldPolicySet } from '../worldforge/world-policy-engine.mjs';
import { replicateWorldComparison as replicateWorldModels, verifyWorldReplication } from '../worldforge/world-replication.mjs';
import { createWorldPlayerActionScenario } from '../worldforge/world-player-action.mjs';
import { createWorldGameBrief as buildWorldGameBrief, verifyWorldGameBrief, validateWorldGameRealityObservation, createWorldGameRealityObservationFromBuildReceipt, verifyWorldGameRealityObservation } from '../worldforge/world-game-bridge.mjs';
import { createCapabilityGap as buildCapabilityGap, verifyCapabilityGap, createCapabilityHypotheses as buildCapabilityHypotheses, createCapabilityResearchBrief, verifyCapabilityResearchBrief, assessCapabilityPromotion as assessCapabilityPromotionEvidence } from './capability-development-cycle.mjs';
import { buildToolGenomeSnapshot, proposeToolCompositionFromRegistry, verifyRegistryCompositionProposal, assessToolRetirementFromJournal } from './tool-genome.mjs';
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

/**
 * Compose one NyaNinja runtime around one authoritative run journal.
 * Providers, proof verification and specialist workers remain explicit adapters.
 */
export function createNyaNinjaRuntime({
  runId, journal = null, store = memoryJournalStore(), idempotency = null, verifyPatternProof = null,
  specialists = [], botProfiles = [], projectId = null, missionId = null, attemptId = null, repository = null,
  sourceCommitSha = null, workspaceRevision = null, now = () => new Date(),
  missionTaskStore = null, agentCheckpointStore = null, executeMissionTask = null, verifyMissionTask = null, authorizeMissionTask = null, projectWorkspaceStore = null, executeWorkspaceTask = null, projectMemoryStore = null, verifyMissionTwinTrial = null, getMissionConcurrencyTelemetry = null, missionRunnerExecutor = null, missionRunnerCapabilityBindings = [], authorizeToolQuarantine = null, verifyPredictionEvidence = null, executeAdversarialCase = null, verifyCapabilityAttestation = null, verifyCapabilityOwnerApproval = null, buildCapabilityCandidateAdapter = null, verifyCapabilityBuildAttestation = null, capabilitySandbox = null, worldHoldoutProvider = null, verifyWorldHoldoutProviderAttestation = null
} = {}) {
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('RUNTIME_RUN_ID_REQUIRED');
  if (getMissionConcurrencyTelemetry !== null && typeof getMissionConcurrencyTelemetry !== 'function') throw new Error('RUNTIME_CONCURRENCY_TELEMETRY_PROVIDER_INVALID');
  if (verifyCapabilityAttestation !== null && typeof verifyCapabilityAttestation !== 'function') throw new Error('RUNTIME_CAPABILITY_ATTESTATION_VERIFIER_INVALID');
  if (verifyCapabilityOwnerApproval !== null && typeof verifyCapabilityOwnerApproval !== 'function') throw new Error('RUNTIME_CAPABILITY_OWNER_APPROVAL_VERIFIER_INVALID');
  if (buildCapabilityCandidateAdapter !== null && typeof buildCapabilityCandidateAdapter !== 'function') throw new Error('RUNTIME_CAPABILITY_BUILDER_INVALID');
  if (verifyCapabilityBuildAttestation !== null && typeof verifyCapabilityBuildAttestation !== 'function') throw new Error('RUNTIME_CAPABILITY_BUILD_VERIFIER_INVALID');
  if (capabilitySandbox !== null && (!['probeIsolation', 'probeCandidateExecution', 'evaluateCandidate'].every(method => typeof capabilitySandbox?.[method] === 'function'))) throw new Error('RUNTIME_CAPABILITY_SANDBOX_INVALID');
  if (worldHoldoutProvider !== null && typeof worldHoldoutProvider?.evaluateSealedHoldout !== 'function') throw new Error('RUNTIME_WORLD_HOLDOUT_PROVIDER_INVALID');
  if (verifyWorldHoldoutProviderAttestation !== null && typeof verifyWorldHoldoutProviderAttestation !== 'function') throw new Error('RUNTIME_WORLD_HOLDOUT_VERIFIER_INVALID');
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
        runnerCapabilityBindings: missionRunnerCapabilityBindings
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

  const recordWorldEvidence = async ({ compiledPlan, cohort, evidence } = {}) => {
    if (!verifyWorldEvidence(evidence, { compiledPlan, cohort })) {
      throw new Error('RUNTIME_WORLD_EVIDENCE_INVALID');
    }
    if ((missionId && evidence.missionId !== missionId) ||
        (projectId && evidence.projectId !== projectId)) {
      throw new Error('RUNTIME_WORLD_EVIDENCE_RUNTIME_IDENTITY_MISMATCH');
    }
    const receipt = await sharedJournal.append({
      kind: 'mission',
      name: 'mission.world_evidence_recorded',
      status: 'completed',
      input: {
        missionId: evidence.missionId,
        projectId: evidence.projectId,
        planDigest: evidence.planDigest,
        cohortDigest: evidence.cohortDigest,
        worldId: evidence.worldId,
        strategyDigest: evidence.strategyDigest,
        runId: evidence.run.runId,
        attemptId: evidence.run.attemptId,
        generation: evidence.run.generation
      },
      output: {
        evidenceDigest: evidence.digest,
        resultDigest: evidence.resultDigest,
        taskCount: evidence.receipts.length,
        envelopeIntegrity: 'valid',
        verifierAuthenticity: 'trusted_adapter_attestation_required',
        promotionPerformed: false,
        sharedWorkspaceChanged: false
      }
    });
    return Object.freeze({
      status: 'recorded',
      evidenceDigest: evidence.digest,
      journalReceipt: { id: receipt.id, hash: receipt.hash },
      promotionPerformed: false
    });
  };

  const createWorldPolicySet = async input => {
    const policySet = buildWorldPolicySet(input);
    const prior = sharedJournal.entries.find(entry =>
      entry.name === 'cognition.worldforge_policy_set_created' && entry.input?.policySetId === policySet.id);
    if (prior && prior.output?.policySetDigest !== policySet.digest) {
      throw new Error('WORLDFORGE_POLICY_SET_ID_ALREADY_BOUND');
    }
    if (prior) return Object.freeze({ ...policySet,
      journalReceipt: { id: prior.id, hash: prior.hash } });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_policy_set_created', status: 'completed',
      input: { missionId, projectId, policySetId: policySet.id, agentCount: policySet.agents.length,
        ruleCount: policySet.agents.reduce((sum, agent) => sum + agent.rules.length, 0) },
      output: { policySetDigest: policySet.digest, declarativeOnly: true,
        arbitraryCode: false, permissionsGranted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...policySet, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const evaluateWorldPolicies = async ({ policySet, observations, generation = 0 } = {}) => {
    if (!verifyWorldPolicySet(policySet) || !sharedJournal.entries.some(entry =>
      entry.name === 'cognition.worldforge_policy_set_created' &&
      entry.output?.policySetDigest === policySet.digest)) {
      throw new Error('WORLDFORGE_POLICY_SET_NOT_BOUND_TO_MISSION');
    }
    const evaluation = evaluateWorldPolicyProposals({ policySet, observations, generation });
    if (!verifyWorldPolicyEvaluation(evaluation, policySet)) {
      throw new Error('WORLDFORGE_POLICY_EVALUATION_INVALID');
    }
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_policy_evaluated', status: 'completed',
      input: { missionId, projectId, policySetDigest: policySet.digest,
        generation, observationDigest: evaluation.observationDigest },
      output: { evaluationDigest: evaluation.digest, summary: evaluation.summary,
        actionsExecuted: false, worldMutated: false, permissionsGranted: false,
        simulationOnly: true, realWorldValidated: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...evaluation, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const createWorldModel = async input => {
    const model = buildWorldModel(input);
    const priorIdentity = sharedJournal.entries.find(entry =>
      entry.name === 'cognition.worldforge_model_created' && entry.input?.worldId === model.id);
    if (priorIdentity && priorIdentity.output?.modelDigest !== model.digest) {
      throw new Error('WORLDFORGE_WORLD_ID_ALREADY_BOUND');
    }
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_model_created', status: 'completed',
      input: { missionId, projectId, worldId: model.id, seed: model.seed, horizon: model.horizon },
      output: { modelDigest: model.digest, nodeCount: model.nodes.length,
        flowCount: model.flows.length, resourceCount: model.resources.length,
        seededVariabilityConfigured: model.nodes.some(node =>
          Object.entries(node.productionVolatility ?? {}).some(([id, value]) => value > 0 && (node.production?.[id] ?? 0) > 0) ||
          Object.entries(node.demandVolatility ?? {}).some(([id, value]) => value > 0 && (node.demand?.[id] ?? 0) > 0)),
        arbitraryCode: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...model, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const hasWorldModelReceipt = model => sharedJournal.entries.some(entry =>
    entry.name === 'cognition.worldforge_model_created' && entry.output?.modelDigest === model?.digest);

  const simulateWorld = async ({ model, scenario = null, maxTicks = 10000 } = {}) => {
    if (!hasWorldModelReceipt(model)) throw new Error('WORLDFORGE_MODEL_NOT_BOUND_TO_MISSION');
    const run = simulateWorldModel({ model, scenario, maxTicks });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_simulation', status: 'completed',
      input: { missionId, projectId, modelDigest: model.digest, scenarioDigest: run.scenarioDigest,
        seed: run.seed, requestedHorizon: model.horizon, ticksCompleted: run.ticksCompleted },
      output: { runDigest: run.digest, metrics: run.metrics,
        conservationChecked: run.evidence.perResourceConservationChecked,
        seededVariabilityConfigured: run.evidence.seededVariabilityConfigured,
        simulationOnly: true, realWorldValidated: false,
        productionMutation: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...run, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const applyWorldPlayerAction = async ({ model, controlId, value, tick = 0, actionId } = {}) => {
    if (!hasWorldModelReceipt(model)) throw new Error('WORLDFORGE_MODEL_NOT_BOUND_TO_MISSION');
    const action = createWorldPlayerActionScenario({ model, controlId, value, tick, actionId });
    const run = await simulateWorld({ model, scenario: action.scenario });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_player_action_applied', status: 'completed',
      input: { missionId, projectId, worldId: model.id, modelDigest: model.digest,
        actionId: action.actionId, controlId, eventKind: action.event.kind,
        targetId: action.event.targetId, tick: action.event.tick, value: action.event.value },
      output: { actionDigest: action.digest, scenarioDigest: run.scenarioDigest,
        simulationDigest: run.digest, metrics: run.metrics,
        resourceConservationChecked: run.evidence.perResourceConservationChecked,
        simulationOnly: true, worldModelMutated: false, externalEffects: false,
        executionAuthority: 'none' }
    });
    return Object.freeze({ ...action, run,
      journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const createWorldGameBrief = async ({ model, simulation, comparison = null } = {}) => {
    if (!hasWorldModelReceipt(model) || !sharedJournal.entries.some(entry =>
      entry.name === 'cognition.worldforge_simulation' &&
      entry.output?.runDigest === simulation?.digest &&
      entry.input?.modelDigest === model?.digest)) {
      throw new Error('WORLDFORGE_GAME_BRIEF_SOURCES_NOT_BOUND_TO_MISSION');
    }
    if (comparison && !sharedJournal.entries.some(entry =>
      entry.name === 'cognition.worldforge_comparison' &&
      entry.output?.comparisonDigest === comparison.digest)) {
      throw new Error('WORLDFORGE_GAME_BRIEF_COMPARISON_NOT_BOUND_TO_MISSION');
    }
    const brief = buildWorldGameBrief({ model, simulation, comparison });
    if (!verifyWorldGameBrief(brief)) throw new Error('WORLDFORGE_GAME_BRIEF_INVALID');
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_game_brief_created', status: 'completed',
      input: { missionId, projectId, worldDigest: model.digest,
        simulationDigest: simulation.digest, comparisonDigest: comparison?.digest ?? null },
      output: { briefDigest: brief.digest, assetRequestCount: brief.assetRequests.length,
        objectiveCount: brief.gameDesign.gameplayObjectives.length,
        gameGenerated: false, assetsGenerated: false, buildExecuted: false,
        browserExecuted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...brief, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const recordWorldGameRealityObservation = async ({ brief, observation } = {}) => {
    if (!verifyWorldGameBrief(brief) || !sharedJournal.entries.some(entry =>
      entry.name === 'cognition.worldforge_game_brief_created' &&
      entry.output?.briefDigest === brief.digest)) {
      throw new Error('WORLDFORGE_GAME_REALITY_BRIEF_NOT_BOUND_TO_MISSION');
    }
    const evidence = validateWorldGameRealityObservation({
      ...observation, briefDigest: brief.digest
    });
    const receipt = await sharedJournal.append({
      kind: 'mission', name: 'mission.worldforge_game_reality_observed',
      status: evidence.status === 'observed' ? 'completed' :
        evidence.status === 'failed' ? 'failed' : evidence.status,
      input: { missionId, projectId, briefDigest: brief.digest,
        buildArtifactDigest: evidence.buildArtifactDigest,
        assetManifestDigest: evidence.assetManifestDigest },
      output: { observationDigest: evidence.digest, status: evidence.status,
        checks: evidence.checks, callerReported: true, independentlyVerified: false,
        simulationEvidenceCountedAsRuntime: false, productionPromotion: false,
        executionAuthority: 'none' }
    });
    return Object.freeze({ ...evidence, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const recordWorldGameRealityFromMission = async ({ briefDigest } = {}) => {
    let briefIndex = -1;
    for (let index = 0; index < sharedJournal.entries.length; index++) {
      const entry = sharedJournal.entries[index];
      if (entry.name === 'cognition.worldforge_game_brief_created' &&
          entry.output?.briefDigest === briefDigest) briefIndex = index;
    }
    if (briefIndex < 0) throw new Error('WORLDFORGE_GAME_REALITY_BRIEF_NOT_BOUND_TO_MISSION');
    const buildRows = sharedJournal.entries.map((entry, index) => ({ entry, index }))
      .filter(row => row.index > briefIndex && row.entry.kind === 'tool' &&
        row.entry.name === 'project_build');
    const latest = buildRows.at(-1)?.entry ?? null;
    const priorObservation = sharedJournal.entries.find(entry =>
      entry.name === 'mission.worldforge_game_reality_observed' &&
      entry.input?.briefDigest === briefDigest &&
      entry.input?.buildReceiptId === (latest?.id ?? null));
    if (priorObservation) {
      return Object.freeze({
        ...(priorObservation.output?.observation ?? {}),
        status: priorObservation.output?.status ?? priorObservation.status,
        reason: priorObservation.output?.reason ?? null,
        journalReceipt: { id: priorObservation.id, hash: priorObservation.hash },
        reused: true
      });
    }
    if (!latest || latest.status !== 'ok') {
      const status = latest ? 'unknown' : 'not_run';
      const reason = latest ? 'LATEST_PROJECT_BUILD_RECEIPT_NOT_SUCCESSFUL' : 'PROJECT_BUILD_NOT_RUN_AFTER_WORLD_BRIEF';
      const receipt = await sharedJournal.append({
        kind: 'mission', name: 'mission.worldforge_game_reality_observed', status,
        input: { missionId, projectId, briefDigest, buildReceiptId: latest?.id ?? null },
        output: { status, reason, runtimeEvidence: false, simulationEvidenceCountedAsRuntime: false,
          candidatePromoted: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status, reason,
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
    let evidence;
    try {
      const briefEntry = sharedJournal.entries[briefIndex];
      const binding = latest.output?.worldforgeBinding;
      if (binding?.status !== 'verified' || binding.briefDigest !== briefDigest ||
          binding.worldDigest !== briefEntry.input?.worldDigest ||
          binding.simulationDigest !== briefEntry.input?.simulationDigest ||
          (binding.comparisonDigest ?? null) !== (briefEntry.input?.comparisonDigest ?? null)) {
        throw new Error('WORLDFORGE_PROJECT_BINDING_LINEAGE_MISMATCH');
      }
      evidence = createWorldGameRealityObservationFromBuildReceipt({
        briefDigest, buildReceipt: latest
      });
      if (!verifyWorldGameRealityObservation(evidence)) throw new Error('WORLDFORGE_GAME_REALITY_OBSERVATION_INVALID');
    } catch (error) {
      const receipt = await sharedJournal.append({
        kind: 'mission', name: 'mission.worldforge_game_reality_observed', status: 'unknown',
        input: { missionId, projectId, briefDigest, buildReceiptId: latest.id, buildReceiptHash: latest.hash },
        output: { status: 'unknown',
          reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'BUILD_EVIDENCE_INVALID',
          runtimeEvidence: false, simulationEvidenceCountedAsRuntime: false,
          candidatePromoted: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'unknown', reason: 'BUILD_EVIDENCE_NOT_VERIFIED',
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
    const receipt = await sharedJournal.append({
      kind: 'mission', name: 'mission.worldforge_game_reality_observed',
      status: evidence.status === 'observed' ? 'completed' :
        evidence.status === 'failed' ? 'failed' : evidence.status,
      input: { missionId, projectId, briefDigest,
        buildReceiptId: latest.id, buildReceiptHash: latest.hash,
        buildArtifactDigest: evidence.buildArtifactDigest,
        assetManifestDigest: evidence.assetManifestDigest },
      output: { observationDigest: evidence.digest, status: evidence.status,
        observation: evidence, checks: evidence.checks, callerReported: false, missionJournalDerived: true,
        independentlyVerified: false, simulationEvidenceCountedAsRuntime: false,
        candidatePromoted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...evidence, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const createWorldBreakPlan = async ({ model, maxScenarios = 12 } = {}) => {
    if (!hasWorldModelReceipt(model)) throw new Error('WORLDFORGE_MODEL_NOT_BOUND_TO_MISSION');
    const plan = buildWorldBreakPlan({ model, maxScenarios });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_break_plan', status: 'completed',
      input: { missionId, projectId, modelDigest: model.digest, maxScenarios },
      output: { planDigest: plan.digest, scenarioCount: plan.generatedCount,
        exhaustiveCoverage: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...plan, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const compareWorlds = async ({ baseline, candidate, breakPlan } = {}) => {
    if (!hasWorldModelReceipt(baseline) || !hasWorldModelReceipt(candidate) ||
        !verifyWorldBreakPlan(breakPlan) || !sharedJournal.entries.some(entry =>
      entry.name === 'cognition.worldforge_break_plan' &&
      entry.output?.planDigest === breakPlan.digest &&
      entry.input?.modelDigest === baseline?.digest)) {
      throw new Error('WORLDFORGE_BREAK_PLAN_NOT_BOUND_TO_MISSION');
    }
    const comparison = compareWorldModels({ baseline, candidate, breakPlan });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_comparison', status: 'completed',
      input: { missionId, projectId, baselineDigest: baseline.digest,
        candidateDigest: candidate.digest, breakPlanDigest: breakPlan.digest },
      output: { comparisonDigest: comparison.digest, summary: comparison.summary,
        simulationOnly: true, realWorldValidated: false,
        candidateAccepted: false, candidatePromoted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...comparison, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const replicateWorlds = async ({ baseline, candidate, breakPlan, seeds = null,
    replicationCount = 5, maxRuns = 1000 } = {}) => {
    if (!hasWorldModelReceipt(baseline) || !hasWorldModelReceipt(candidate) ||
        !verifyWorldBreakPlan(breakPlan) || !sharedJournal.entries.some(entry =>
          entry.name === 'cognition.worldforge_break_plan' &&
          entry.output?.planDigest === breakPlan.digest &&
          entry.input?.modelDigest === baseline?.digest)) {
      throw new Error('WORLDFORGE_REPLICATION_INPUT_NOT_BOUND_TO_MISSION');
    }
    const result = replicateWorldModels({ baseline, candidate, breakPlan, seeds, replicationCount, maxRuns });
    if (!verifyWorldReplication(result)) throw new Error('WORLDFORGE_REPLICATION_RESULT_INVALID');
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_replication', status: 'completed',
      input: { missionId, projectId, baselineDigest: baseline.digest,
        candidateDigest: candidate.digest, breakPlanDigest: breakPlan.digest,
        seeds: result.seeds, runCount: result.runCount },
      output: { replicationDigest: result.digest, scenarioCount: result.scenarioRows.length,
        sameSeedsPairedAcrossWorlds: true, descriptiveRangesOnly: true,
        confidenceIntervalsClaimed: false, simulationOnly: true, realWorldValidated: false,
        candidateAccepted: false, candidatePromoted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...result, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const evaluateWorldHoldout = async ({
    baseline, candidate, experimentId, evaluatorDigest,
    minimumScenarios = 3, maximumScenarios = 64
  } = {}) => {
    if (!hasWorldModelReceipt(baseline) || !hasWorldModelReceipt(candidate)) {
      throw new Error('WORLDFORGE_HOLDOUT_MODELS_NOT_BOUND_TO_MISSION');
    }
    const compatible = baseline.horizon === candidate.horizon &&
      baseline.resources.map(item => item.id + ':' + item.unit).join('|') ===
        candidate.resources.map(item => item.id + ':' + item.unit).join('|') &&
      baseline.nodes.map(item => item.id).sort().join('|') === candidate.nodes.map(item => item.id).sort().join('|') &&
      baseline.flows.map(item => item.id).sort().join('|') === candidate.flows.map(item => item.id).sort().join('|');
    if (!compatible) throw new Error('WORLDFORGE_HOLDOUT_WORLD_TOPOLOGY_MISMATCH');
    const nonce = createHash('sha256').update(randomBytes(32)).digest('hex');
    const request = createWorldHoldoutRequest({
      missionId, projectId, experimentId: experimentId ?? ('worldforge-' + nonce.slice(0, 20)),
      baselineDigest: baseline.digest, candidateDigest: candidate.digest,
      evaluatorDigest, nonce, minimumScenarios, maximumScenarios
    });
    if (sharedJournal.entries.some(entry => entry.name === 'cognition.worldforge_holdout_request' &&
        entry.input?.nonce === nonce)) throw new Error('WORLDFORGE_HOLDOUT_NONCE_REPLAY');
    const requestReceipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_holdout_request',
      status: worldHoldoutProvider ? 'running' : 'not_run',
      input: { missionId, projectId, requestDigest: request.digest, experimentId: request.experimentId,
        baselineDigest: baseline.digest, candidateDigest: candidate.digest,
        evaluatorDigest, nonce, minimumScenarios, maximumScenarios },
      output: { providerConnected: Boolean(worldHoldoutProvider), scenarioDefinitionsExposed: false,
        candidateAccepted: false, productionMutation: false, executionAuthority: 'none',
        reason: worldHoldoutProvider ? null : 'SEALED_HOLDOUT_PROVIDER_NOT_CONNECTED' }
    });
    if (!worldHoldoutProvider) return Object.freeze({ status: 'not_run', request,
      reason: 'SEALED_HOLDOUT_PROVIDER_NOT_CONNECTED',
      journalReceipt: { id: requestReceipt.id, hash: requestReceipt.hash } });
    try {
      // The provider receives models and the opaque request, never caller-selected holdout scenarios.
      const attestation = await worldHoldoutProvider.evaluateSealedHoldout({ request, baseline, candidate });
      const shapeValid = verifyWorldHoldoutShape(attestation, request);
      const signatureValid = shapeValid && typeof verifyWorldHoldoutProviderAttestation === 'function' &&
        await verifyWorldHoldoutProviderAttestation(attestation, request) === true;
      if (!signatureValid) throw new Error('WORLDFORGE_HOLDOUT_ATTESTATION_UNVERIFIED');
      const receipt = await sharedJournal.append({
        kind: 'cognition', name: 'cognition.worldforge_holdout_evaluated', status: 'completed',
        input: { missionId, projectId, requestDigest: request.digest, experimentId: request.experimentId,
          baselineDigest: baseline.digest, candidateDigest: candidate.digest,
          evaluatorDigest, scenarioSetCommitment: attestation.scenarioSetCommitment },
        output: { attestationDigest: createHash('sha256').update(JSON.stringify(attestation)).digest('hex'),
          providerId: attestation.providerId, scenarioCount: attestation.scenarioCount,
          baselineRunDigest: attestation.baselineRunDigest, candidateRunDigest: attestation.candidateRunDigest,
          resultDigest: attestation.resultDigest, sealedBeforeCandidateEvaluation: true,
          scenarioDefinitionsExposed: false, independentlyAttested: true,
          simulationOnly: true, realWorldValidated: false,
          candidateAccepted: false, candidatePromoted: false, productionMutation: false,
          executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'completed', attestation, candidateAccepted: false,
        candidatePromoted: false, journalReceipt: { id: receipt.id, hash: receipt.hash } });
    } catch (error) {
      const receipt = await sharedJournal.append({
        kind: 'cognition', name: 'cognition.worldforge_holdout_evaluated', status: 'unknown',
        input: { missionId, projectId, requestDigest: request.digest, experimentId: request.experimentId,
          baselineDigest: baseline.digest, candidateDigest: candidate.digest, evaluatorDigest },
        output: { reason: 'SEALED_HOLDOUT_EVIDENCE_NOT_VERIFIED',
          errorCode: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'WORLDFORGE_HOLDOUT_FAILED',
          scenarioDefinitionsExposed: false, candidateAccepted: false,
          productionMutation: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'unknown', candidateAccepted: false,
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
  };

  const proposeWorldTransfer = async ({ sourceComparison, sourceWorldDigest,
    targetWorldDigest, principle, expectedEffect } = {}) => {
    if (!sharedJournal.entries.some(entry => entry.name === 'cognition.worldforge_comparison' &&
      entry.output?.comparisonDigest === sourceComparison?.digest) ||
        !hasWorldModelReceipt({ digest: targetWorldDigest })) {
      throw new Error('WORLDFORGE_SOURCE_COMPARISON_NOT_BOUND_TO_MISSION');
    }
    const hypothesis = buildWorldTransferHypothesis({ sourceComparison, sourceWorldDigest,
      targetWorldDigest, principle, expectedEffect });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.worldforge_transfer_hypothesis', status: 'completed',
      input: { missionId, projectId, sourceComparisonDigest: sourceComparison.digest,
        sourceWorldDigest, targetWorldDigest },
      output: { hypothesisDigest: hypothesis.digest, status: hypothesis.status,
        targetWorldChanged: false, permissionsTransferred: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...hypothesis, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const proposeToolComposition = async ({ registry: targetRegistry, ...proposalInput } = {}) => {
    const result = proposeToolCompositionFromRegistry({ registry: targetRegistry, ...proposalInput });
    const receipt = await sharedJournal.append({
      kind: 'cognition',
      name: 'tool.composition_proposed',
      status: 'completed',
      input: { missionId, projectId, genomeDigest: result.genomeDigest,
        proposedToolName: result.proposal.proposedTool.name,
        sourceToolNames: result.proposal.composition.map(tool => tool.name) },
      output: { proposalDigest: result.proposal.digest, envelopeDigest: result.digest,
        executable: false, registered: false, inheritedPermissions: false,
        policyApprovalRequired: true, executionAuthority: 'none' }
    });
    return Object.freeze({ ...result, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const assessToolRetirement = async ({ toolName } = {}) => {
    const assessment = assessToolRetirementFromJournal({ journal: sharedJournal, toolName });
    const receipt = await sharedJournal.append({
      kind: 'security',
      name: 'tool.retirement_assessed',
      status: 'completed',
      input: { missionId, projectId, toolName },
      output: { assessmentDigest: assessment.digest,
        recommendation: assessment.recommendation,
        evidenceCount: assessment.evidence.length,
        registryChanged: false, executionBlocked: false, executionAuthority: 'none' }
    });
    return Object.freeze({ assessment, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const quarantineTool = async ({ registry: targetRegistry, toolName } = {}) => {
    const { assessment } = await assessToolRetirement({ toolName });
    const controller = createToolImmuneController({
      registry: targetRegistry,
      authorize: authorizeToolQuarantine,
      journal: sharedJournal,
      missionId,
      projectId
    });
    return controller.quarantine({ toolName, assessment });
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
  const createAdversarialPlan = async input => {
    const plan = createAdversarialExperimentPlan(input);
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.adversarial_plan_created', status: 'completed',
      input: { missionId, projectId, experimentId: plan.experimentId, planDigest: plan.digest },
      output: { caseCount: plan.cases.length, hypothesis: plan.hypothesis,
        counterHypothesis: plan.counterHypothesis, productionMutation: false, executionAuthority: 'none' }
    });
    return Object.freeze({ plan, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };
  const runAdversarialPlan = async ({ plan, budget } = {}) => {
    if (typeof executeAdversarialCase !== 'function') throw new Error('RUNTIME_ADVERSARIAL_SANDBOX_NOT_CONNECTED');
    const result = await runAdversarialExperiment({
      plan, budget,
      // The adapter is injected at runtime construction; callers cannot replace it.
      runCase: executeAdversarialCase
    });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.adversarial_experiment_completed',
      status: result.counts.failed > 0 ? 'blocked' : result.complete ? 'completed' : 'unknown',
      input: { missionId, projectId, experimentId: result.experimentId,
        planDigest: result.planDigest, resultDigest: result.digest },
      output: { counts: result.counts, complete: result.complete,
        productionChanged: false, candidatePromoted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...result, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const createCapabilityExperiment = async input => {
    const experiment = buildCapabilityExperiment(input);
    const gapDigest = input?.gapDigest ?? null;
    const hypothesesDigest = input?.hypothesesDigest ?? null;
    const researchDigest = input?.researchDigest ?? null;
    if ((gapDigest !== null || hypothesesDigest !== null || researchDigest !== null) &&
        (!gapDigest || !hypothesesDigest || !researchDigest ||
          !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_gap_recorded' && entry.output?.gapDigest === gapDigest) ||
          !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_hypotheses_recorded' &&
            entry.input?.gapDigest === gapDigest && entry.input?.hypothesesDigest === hypothesesDigest &&
            entry.input?.researchDigest === researchDigest && entry.output?.candidates?.some(candidate => candidate.candidateDigest === experiment.candidateDigest)) ||
          !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_research_recorded' &&
            entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest) ||
          !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_candidate_build' &&
            entry.status === 'completed' && entry.input?.gapDigest === gapDigest &&
            entry.input?.researchDigest === researchDigest && entry.input?.hypothesesDigest === hypothesesDigest &&
            entry.input?.hypothesisId && entry.output?.candidateDigest === experiment.candidateDigest &&
            entry.output?.independentlyVerified === true &&
            sharedJournal.entries.some(hypothesisEntry => hypothesisEntry.name === 'cognition.capability_hypotheses_recorded' &&
              hypothesisEntry.input?.hypothesesDigest === hypothesesDigest &&
              hypothesisEntry.output?.candidates?.some(candidate => candidate.id === entry.input.hypothesisId &&
                candidate.candidateDigest === experiment.candidateDigest))))) {
      throw new Error('CAPABILITY_EXPERIMENT_NOT_BOUND_TO_RESEARCHED_HYPOTHESES');
    }
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_experiment_created', status: 'completed',
      input: { missionId, projectId, experimentId: experiment.experimentId,
        experimentDigest: experiment.digest, capability: experiment.capability,
        taskClass: experiment.taskClass, gapDigest, hypothesesDigest, researchDigest,
        baselineDigest: experiment.baselineDigest,
        candidateDigest: experiment.candidateDigest, evaluatorDigest: experiment.evaluatorDigest },
      output: { requiredArms: experiment.protocol.requiredArms,
        heldOutTasksRequired: true, productionMutation: false, executionAuthority: 'none' }
    });
    return Object.freeze({ experiment, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };
  const evaluateCapabilityExperiment = async ({ experiment, measurements } = {}) => {
    const evaluation = evaluateCapabilityEvidence({ experiment, measurements });
    const status = evaluation.verdict === 'capability_gain_supported' ? 'completed'
      : evaluation.verdict === 'regression_detected' ? 'blocked' : 'unknown';
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_experiment_evaluated', status,
      input: { missionId, projectId, experimentId: evaluation.experimentId,
        experimentDigest: evaluation.experimentDigest, evaluationDigest: evaluation.digest },
      output: { verdict: evaluation.verdict, comparison: evaluation.comparison,
        evidence: evaluation.evidence, candidatePromoted: false,
        productionChanged: false, permissionsChanged: false, executionAuthority: 'none' }
    });
    const learningReceipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_learning_recorded',
      status: evaluation.verdict === 'capability_gain_supported' ? 'completed' : 'unknown',
      input: { missionId, projectId, capability: evaluation.capability,
        taskClass: evaluation.taskClass, experimentDigest: evaluation.experimentDigest,
        evaluationDigest: evaluation.digest },
      output: { outcome: evaluation.verdict,
        holdoutGain: evaluation.comparison.holdoutGain,
        developmentGain: evaluation.comparison.developmentGain,
        controlDrift: evaluation.comparison.controlDrift,
        regressions: evaluation.comparison.candidate.regressions,
        costUnits: evaluation.comparison.candidate.costUnits,
        meanLatencyMs: evaluation.comparison.candidate.meanLatencyMs,
        retainedAsObservation: true, promotedToActiveLesson: false,
        productionChanged: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...evaluation,
      journalReceipt: { id: receipt.id, hash: receipt.hash },
      learningReceipt: { id: learningReceipt.id, hash: learningReceipt.hash },
      learningStatus: 'observed_not_promoted' });
  };

  const inspectCapabilitySurface = async ({ registry } = {}) => {
    const snapshot = buildToolGenomeSnapshot({ registry });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_surface_observed', status: 'completed',
      input: { missionId, projectId, genomeDigest: snapshot.digest },
      output: { coverage: snapshot.coverage,
        capabilities: [...new Set(snapshot.activeTools.flatMap(tool => tool.capabilities))].sort(),
        activeToolNames: snapshot.activeTools.map(tool => tool.name),
        inactiveToolNames: snapshot.inactiveTools.map(tool => tool.name),
        executableFunctionsIncluded: false, registryChanged: false, executionAuthority: 'none' }
    });
    return Object.freeze({ snapshot, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const findCapabilityLearning = async ({ capability, taskClass = null, limit = 20 } = {}) => {
    if (typeof capability !== 'string' || !capability.trim() || capability.length > 120 ||
        (taskClass !== null && (typeof taskClass !== 'string' || !taskClass.trim() || taskClass.length > 160)) ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('CAPABILITY_LEARNING_QUERY_INVALID');
    return sharedJournal.entries.filter(entry =>
      entry.name === 'cognition.capability_learning_recorded' &&
      entry.input?.capability === capability.trim() &&
      (taskClass === null || entry.input?.taskClass === taskClass.trim()))
      .slice(-limit).map(entry => Object.freeze({
        capability: entry.input.capability, taskClass: entry.input.taskClass,
        experimentDigest: entry.input.experimentDigest, evaluationDigest: entry.input.evaluationDigest,
        outcome: entry.output.outcome, holdoutGain: entry.output.holdoutGain,
        developmentGain: entry.output.developmentGain, controlDrift: entry.output.controlDrift,
        regressions: entry.output.regressions, costUnits: entry.output.costUnits,
        meanLatencyMs: entry.output.meanLatencyMs, receiptHash: entry.hash
      }));
  };

  const recordCapabilityGap = async input => {
    const gap = buildCapabilityGap(input);
    for (const reference of gap.evidence) {
      const receipt = sharedJournal.entries.find(entry => entry.id === reference.receiptId);
      if (!receipt || receipt.hash !== reference.receiptHash) throw new Error('CAPABILITY_GAP_EVIDENCE_NOT_IN_MISSION_JOURNAL');
    }
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_gap_recorded', status: 'completed',
      input: { missionId, projectId, gapId: gap.gapId, capability: gap.capability,
        taskClass: gap.taskClass, evidenceReceiptIds: gap.evidence.map(item => item.receiptId) },
      output: { gapDigest: gap.digest, observation: gap.observation,
        currentCoverage: gap.currentCoverage, executionAuthority: 'none' }
    });
    return Object.freeze({ gap, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const recordCapabilityResearch = async ({ gap, sources } = {}) => {
    if (!verifyCapabilityGap(gap) || !sharedJournal.entries.some(entry =>
      entry.name === 'cognition.capability_gap_recorded' && entry.output?.gapDigest === gap.digest)) {
      throw new Error('CAPABILITY_GAP_NOT_RECORDED_IN_MISSION');
    }
    const brief = createCapabilityResearchBrief({ gap, sources });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_research_recorded', status: 'completed',
      input: { missionId, projectId, gapDigest: gap.digest, researchDigest: brief.digest,
        sourceDigests: brief.sources.map(source => source.sourceDigest) },
      output: { sourceCount: brief.sources.length,
        supportsGapCount: brief.sources.filter(source => source.supportsGap).length,
        contradictsGapCount: brief.sources.filter(source => !source.supportsGap).length,
        claimsRemainUnverified: true, externalAuthorityGranted: false, executionAuthority: 'none' }
    });
    return Object.freeze({ research: brief, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const recordCapabilityHypotheses = async ({ gap, research, hypotheses } = {}) => {
    if (!verifyCapabilityGap(gap) || !verifyCapabilityResearchBrief(research) || research.gapDigest !== gap.digest ||
      !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_gap_recorded' && entry.output?.gapDigest === gap.digest) ||
      !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_research_recorded' && entry.input?.researchDigest === research.digest)) {
      throw new Error('CAPABILITY_GAP_NOT_RECORDED_IN_MISSION');
    }
    const result = buildCapabilityHypotheses({ gap, hypotheses });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_hypotheses_recorded', status: 'completed',
      input: { missionId, projectId, gapDigest: gap.digest, researchDigest: research.digest, hypothesesDigest: result.digest },
      output: { hypothesisCount: result.hypotheses.length,
        candidateDigests: result.hypotheses.map(item => item.candidateDigest),
        candidates: result.hypotheses.map(item => ({ id: item.id, strategy: item.strategy, candidateDigest: item.candidateDigest })),
        strategies: result.hypotheses.map(item => item.strategy),
        noChangeControlRequired: true, candidateExecution: false, executionAuthority: 'none' }
    });
    return Object.freeze({ hypotheses: result, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const proposeCapabilityComposition = async ({ gap, research, hypotheses, hypothesisId, registry, ...proposalInput } = {}) => {
    if (!verifyCapabilityGap(gap) || !verifyCapabilityResearchBrief(research) ||
        research.gapDigest !== gap.digest ||
        !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_gap_recorded' && entry.output?.gapDigest === gap.digest) ||
        !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_research_recorded' && entry.input?.researchDigest === research.digest) ||
        !sharedJournal.entries.some(entry => entry.name === 'cognition.capability_hypotheses_recorded' &&
          entry.input?.gapDigest === gap.digest && entry.input?.researchDigest === research.digest &&
          entry.input?.hypothesesDigest === hypotheses?.digest)) {
      throw new Error('CAPABILITY_COMPOSITION_NOT_BOUND_TO_RESEARCH');
    }
    const hypothesis = hypotheses.hypotheses.find(item => item.id === hypothesisId && item.strategy === 'compose_existing');
    if (!hypothesis) throw new Error('CAPABILITY_COMPOSITION_HYPOTHESIS_NOT_FOUND');
    const result = proposeToolCompositionFromRegistry({ registry, ...proposalInput });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_composition_proposed', status: 'completed',
      input: { missionId, projectId, gapDigest: gap.digest, researchDigest: research.digest,
        hypothesesDigest: hypotheses.digest, hypothesisId, genomeDigest: result.genomeDigest },
      output: { proposalDigest: result.proposal.digest, envelopeDigest: result.digest,
        proposedToolName: result.proposal.proposedTool.name,
        sourceToolNames: result.proposal.composition.map(tool => tool.name),
        executable: false, registered: false, inheritedPermissions: false, executionAuthority: 'none' }
    });
    return Object.freeze({ ...result, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const probeCapabilitySandbox = async () => {
    if (!capabilitySandbox) {
      const receipt = await sharedJournal.append({
        kind: 'cognition', name: 'cognition.capability_sandbox_probe', status: 'not_run',
        input: { missionId, projectId },
        output: { reason: 'CAPABILITY_SANDBOX_NOT_CONNECTED', candidateExecution: false,
          productionAccess: false, productionMutation: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'not_run', reason: 'CAPABILITY_SANDBOX_NOT_CONNECTED',
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
    let infrastructure = null;
    let candidate = null;
    try {
      infrastructure = await capabilitySandbox.probeIsolation();
      if (infrastructure?.status === 'verified') candidate = await capabilitySandbox.probeCandidateExecution();
    } catch {
      infrastructure = infrastructure ?? { status: 'unknown', errorCode: 'CAPABILITY_SANDBOX_PROBE_FAILED' };
    }
    const boundary = candidate?.boundaryProbe ?? infrastructure?.boundaryProbe ?? null;
    const verified = infrastructure?.status === 'verified' &&
      candidate?.status === 'verified' && candidate?.candidateExecution === true &&
      boundary?.hostHidden === true && boundary?.workspaceReadOnly === true &&
      boundary?.networkBlocked === true;
    const status = verified ? 'completed'
      : infrastructure?.status === 'failed' || candidate?.status === 'failed' ? 'blocked' : 'unknown';
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_sandbox_probe', status,
      input: { missionId, projectId },
      output: {
        infrastructureStatus: infrastructure?.status ?? 'unknown',
        candidateStatus: candidate?.status ?? 'not_run',
        candidateExecution: candidate?.candidateExecution === true,
        boundaryProbe: boundary,
        artifactDigest: candidate?.artifactDigest ?? null,
        logsDigest: candidate?.logsDigest ?? null,
        errorCode: candidate?.errorCode ?? infrastructure?.errorCode ?? null,
        productionAccess: false, productionMutation: false, executionAuthority: 'none'
      }
    });
    return Object.freeze({ status, infrastructureStatus: infrastructure?.status ?? 'unknown',
      candidateExecution: candidate?.candidateExecution === true, boundaryProbe: boundary,
      artifactDigest: candidate?.artifactDigest ?? null, logsDigest: candidate?.logsDigest ?? null,
      journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const buildCapabilityCandidate = async ({ proposal, gapDigest, researchDigest, hypothesesDigest, hypothesisId, resourceBudget = {} } = {}) => {
    const proposalDigest = proposal?.proposal?.digest;
    if (!verifyRegistryCompositionProposal(proposal)) throw new Error('CAPABILITY_BUILD_PROPOSAL_INVALID');
    const proposalReceipt = sharedJournal.entries.find(entry =>
      entry.name === 'cognition.capability_composition_proposed' &&
      entry.output?.proposalDigest === proposalDigest &&
      entry.input?.gapDigest === gapDigest &&
      entry.input?.researchDigest === researchDigest &&
      entry.input?.hypothesesDigest === hypothesesDigest &&
      entry.input?.hypothesisId === hypothesisId);
    const hypothesisReceipt = sharedJournal.entries.find(entry =>
      entry.name === 'cognition.capability_hypotheses_recorded' &&
      entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest &&
      entry.input?.hypothesesDigest === hypothesesDigest &&
      entry.output?.candidates?.some(candidate => candidate.id === hypothesisId &&
        candidate.strategy === 'compose_existing'));
    const researchReceipt = sharedJournal.entries.find(entry =>
      entry.name === 'cognition.capability_research_recorded' &&
      entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest);
    if (!proposalReceipt || !hypothesisReceipt || !researchReceipt) {
      throw new Error('CAPABILITY_BUILD_PROPOSAL_NOT_IN_MISSION_JOURNAL');
    }
    const budget = {
      maxDurationMs: Number.isInteger(resourceBudget.maxDurationMs) ? Math.min(120000, Math.max(1000, resourceBudget.maxDurationMs)) : 30000,
      maxMemoryMb: Number.isInteger(resourceBudget.maxMemoryMb) ? Math.min(1024, Math.max(64, resourceBudget.maxMemoryMb)) : 256
    };
    if (typeof buildCapabilityCandidateAdapter !== 'function') {
      const receipt = await sharedJournal.append({
        kind: 'cognition', name: 'cognition.capability_candidate_build', status: 'not_run',
        input: { missionId, projectId, proposalDigest, gapDigest, researchDigest, hypothesesDigest, hypothesisId, budget },
        output: { reason: 'CAPABILITY_BUILD_SANDBOX_NOT_CONNECTED',
          productionAccess: false, productionMutation: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'not_run', reason: 'CAPABILITY_BUILD_SANDBOX_NOT_CONNECTED',
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
    let result;
    try {
      result = await buildCapabilityCandidateAdapter(Object.freeze({
        proposalDigest, proposal: proposal.proposal, gapDigest, researchDigest, hypothesesDigest, hypothesisId,
        mode: 'isolated_candidate_build', productionAccess: false,
        networkAccess: 'denied_by_contract', budget
      }));
    } catch {
      result = null;
    }
    const hashPattern = /^[a-f0-9]{64}$/;
    const shapeValid = result?.status === 'completed' &&
      hashPattern.test(result.candidateDigest ?? '') &&
      hashPattern.test(result.environmentDigest ?? '') &&
      hashPattern.test(result.buildEvidenceDigest ?? '') &&
      hashPattern.test(result.isolationAttestationDigest ?? '');
    let independentlyVerified = false;
    if (shapeValid && typeof verifyCapabilityBuildAttestation === 'function') {
      try {
        independentlyVerified = await verifyCapabilityBuildAttestation(Object.freeze({
          proposalDigest, gapDigest, researchDigest, hypothesesDigest, hypothesisId,
          candidateDigest: result.candidateDigest, environmentDigest: result.environmentDigest,
          buildEvidenceDigest: result.buildEvidenceDigest,
          isolationAttestationDigest: result.isolationAttestationDigest,
          productionAccess: false, budget
        })) === true;
      } catch {}
    }
    const status = independentlyVerified ? 'completed' : 'unknown';
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_candidate_build', status,
      input: { missionId, projectId, proposalDigest, gapDigest, researchDigest, hypothesesDigest, hypothesisId, budget },
      output: { candidateDigest: shapeValid ? result.candidateDigest : null,
        environmentDigest: shapeValid ? result.environmentDigest : null,
        buildEvidenceDigest: shapeValid ? result.buildEvidenceDigest : null,
        isolationAttestationDigest: shapeValid ? result.isolationAttestationDigest : null,
        independentlyVerified: independentlyVerified,
        productionAccess: false, productionMutation: false, executionAuthority: 'none',
        reason: !shapeValid ? 'BUILD_RESULT_INVALID' : !independentlyVerified ? 'INDEPENDENT_ISOLATION_VERIFICATION_UNAVAILABLE_OR_FAILED' : null }
    });
    return Object.freeze({ status, candidateDigest: independentlyVerified ? result.candidateDigest : null,
      independentlyVerified, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const evaluateCapabilityCandidate = async ({
    proposal, gapDigest, researchDigest, hypothesesDigest, hypothesisId,
    baseline, candidate, contract, cases, timeoutMs = 30_000
  } = {}) => {
    if (!capabilitySandbox) throw new Error('CAPABILITY_SANDBOX_NOT_CONNECTED');
    if (!verifyRegistryCompositionProposal(proposal)) throw new Error('CAPABILITY_CANDIDATE_PROPOSAL_INVALID');
    const proposalDigest = proposal.proposal.digest;
    const lineage = sharedJournal.entries;
    const gapReceipt = lineage.find(entry => entry.name === 'cognition.capability_gap_recorded' &&
      entry.output?.gapDigest === gapDigest);
    const proposalReceipt = lineage.find(entry => entry.name === 'cognition.capability_composition_proposed' &&
      entry.output?.proposalDigest === proposalDigest && entry.input?.gapDigest === gapDigest &&
      entry.input?.researchDigest === researchDigest && entry.input?.hypothesesDigest === hypothesesDigest &&
      entry.input?.hypothesisId === hypothesisId);
    const hypothesisReceipt = lineage.find(entry => entry.name === 'cognition.capability_hypotheses_recorded' &&
      entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest &&
      entry.input?.hypothesesDigest === hypothesesDigest &&
      entry.output?.candidates?.some(item => item.id === hypothesisId && item.strategy === 'compose_existing'));
    const researchReceipt = lineage.find(entry => entry.name === 'cognition.capability_research_recorded' &&
      entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest);
    if (!gapReceipt || !proposalReceipt || !hypothesisReceipt || !researchReceipt) {
      throw new Error('CAPABILITY_CANDIDATE_NOT_BOUND_TO_MISSION_RESEARCH');
    }
    if (!baseline || !Array.isArray(baseline.files) || !candidate || !Array.isArray(candidate.files) ||
        candidate.files.length < 1 || !Array.isArray(cases) || cases.length < 1 ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
      throw new Error('CAPABILITY_CANDIDATE_PACKAGE_INVALID');
    }
    const candidateDigest = createHash('sha256').update(JSON.stringify(candidate.files.map(file => ({
      path: file.path, content: file.content, sha256: file.sha256
    })))).digest('hex');
    const selectedHypothesis = hypothesisReceipt.output.candidates.find(item => item.id === hypothesisId);
    if (selectedHypothesis.candidateDigest !== candidateDigest) {
      throw new Error('CAPABILITY_CANDIDATE_DIGEST_DOES_NOT_MATCH_HYPOTHESIS');
    }
    let result;
    try {
      result = await capabilitySandbox.evaluateCandidate({
        candidateId: hypothesisId, baseline, candidate, contract, cases, timeoutMs
      });
    } catch (error) {
      const receipt = await sharedJournal.append({
        kind: 'cognition', name: 'cognition.capability_candidate_sandbox_evaluated', status: 'unknown',
        input: { missionId, projectId, proposalDigest, gapDigest, researchDigest, hypothesesDigest, hypothesisId, candidateDigest },
        output: { reason: 'SANDBOX_EVALUATION_FAILED',
          errorCode: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'SANDBOX_EVALUATION_FAILED',
          productionAccess: false, productionMutation: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'unknown', candidateDigest,
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
    const boundary = result?.sandbox?.boundaryProbe;
    const boundaryVerified = boundary?.hostHidden === true &&
      boundary?.workspaceReadOnly === true && boundary?.networkBlocked === true &&
      result?.sandbox?.networkPolicy === 'deny-public-egress-v1';
    const artifactBound = /^[a-f0-9]{64}$/.test(result?.artifactDigest ?? '') &&
      result.artifactDigest === candidateDigest;
    const executionCompleted = result?.status === 'completed' && result.exitCode === 0 &&
      Array.isArray(result.results) && result.results.length === cases.length;
    const caseResults = executionCompleted ? result.results : [];
    const candidateCasesPassed = executionCompleted && caseResults.every(item => item?.ok === true);
    const testSuitePassed = result?.sandbox?.testSuite == null || result.sandbox.testSuite.passed === true;
    const status = boundaryVerified && artifactBound && executionCompleted ? 'completed'
      : result?.status === 'failed' || !boundaryVerified ? 'blocked' : 'unknown';
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_candidate_sandbox_evaluated', status,
      input: { missionId, projectId, proposalDigest, gapDigest, researchDigest, hypothesesDigest, hypothesisId,
        candidateDigest, baselineDigest: baseline.digest, timeoutMs },
      output: {
        artifactDigest: result?.artifactDigest ?? null, logsDigest: result?.logsDigest ?? null,
        boundaryVerified, boundaryProbe: boundary ?? null, executionCompleted,
        candidateCasesPassed, testSuitePassed,
        results: caseResults.map(item => ({ ok: item?.ok === true,
          resultDigest: createHash('sha256').update(JSON.stringify(item ?? null)).digest('hex') })),
        candidateAccepted: false, independentlyVerified: false,
        productionAccess: false, productionMutation: false, executionAuthority: 'none'
      }
    });
    return Object.freeze({
      status, candidateDigest, boundaryVerified, executionCompleted,
      candidateCasesPassed, testSuitePassed, candidateAccepted: false,
      artifactDigest: result?.artifactDigest ?? null, logsDigest: result?.logsDigest ?? null,
      journalReceipt: { id: receipt.id, hash: receipt.hash }
    });
  };

  const evaluateCapabilityCandidateComparatively = async ({
    proposal, gapDigest, researchDigest, hypothesesDigest, hypothesisId,
    baseline, candidate, contract, developmentTasks, holdoutTasks, holdoutCommitment,
    timeoutMs = 30_000
  } = {}) => {
    if (!capabilitySandbox) throw new Error('CAPABILITY_SANDBOX_NOT_CONNECTED');
    if (!verifyRegistryCompositionProposal(proposal)) throw new Error('CAPABILITY_CANDIDATE_PROPOSAL_INVALID');
    const proposalDigest = proposal.proposal.digest;
    const lineage = sharedJournal.entries;
    const gapReceipt = lineage.find(entry => entry.name === 'cognition.capability_gap_recorded' && entry.output?.gapDigest === gapDigest);
    const proposalReceipt = lineage.find(entry => entry.name === 'cognition.capability_composition_proposed' &&
      entry.output?.proposalDigest === proposalDigest && entry.input?.gapDigest === gapDigest &&
      entry.input?.researchDigest === researchDigest && entry.input?.hypothesesDigest === hypothesesDigest &&
      entry.input?.hypothesisId === hypothesisId);
    const hypothesisReceipt = lineage.find(entry => entry.name === 'cognition.capability_hypotheses_recorded' &&
      entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest &&
      entry.input?.hypothesesDigest === hypothesesDigest &&
      entry.output?.candidates?.some(item => item.id === hypothesisId && item.strategy === 'compose_existing'));
    const researchReceipt = lineage.find(entry => entry.name === 'cognition.capability_research_recorded' &&
      entry.input?.gapDigest === gapDigest && entry.input?.researchDigest === researchDigest);
    if (!gapReceipt || !proposalReceipt || !hypothesisReceipt || !researchReceipt) {
      throw new Error('CAPABILITY_CANDIDATE_NOT_BOUND_TO_MISSION_RESEARCH');
    }
    const validTasks = tasks => Array.isArray(tasks) && tasks.length > 0 && tasks.length <= 500 &&
      tasks.every(task => task && typeof task.id === 'string' && task.id.length <= 120 &&
        Array.isArray(task.args) && task.args.length <= 64);
    if (!baseline || !Array.isArray(baseline.files) || !candidate || !Array.isArray(candidate.files) ||
        candidate.files.length < 1 || !validTasks(developmentTasks) || !validTasks(holdoutTasks) ||
        new Set(developmentTasks.map(task => task.id)).size !== developmentTasks.length ||
        new Set(holdoutTasks.map(task => task.id)).size !== holdoutTasks.length ||
        developmentTasks.some(task => holdoutTasks.some(held => held.id === task.id)) ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
      throw new Error('CAPABILITY_PAIRED_TASK_PACKAGE_INVALID');
    }
    const digestFiles = files => createHash('sha256').update(JSON.stringify(files.map(file => ({
      path: file.path, content: file.content, sha256: file.sha256
    })))).digest('hex');
    const manifestDigest = files => createHash('sha256').update(JSON.stringify(files.map(file => ({
      path: file.path, sha256: file.sha256
    })))).digest('hex');
    const candidateDigest = digestFiles(candidate.files);
    const baselineManifestDigest = manifestDigest(baseline.files);
    if (baseline.digest !== baselineManifestDigest) throw new Error('CAPABILITY_BASELINE_MANIFEST_DIGEST_MISMATCH');
    const baselineDigest = digestFiles(baseline.files);
    const selected = hypothesisReceipt.output.candidates.find(item => item.id === hypothesisId);
    if (selected.candidateDigest !== candidateDigest) throw new Error('CAPABILITY_CANDIDATE_DIGEST_DOES_NOT_MATCH_HYPOTHESIS');
    const taskSet = tasks => createHash('sha256').update(JSON.stringify(tasks.map(task => ({
      id: task.id, caseDigest: createHash('sha256').update(JSON.stringify(task.args)).digest('hex')
    })).sort((a, b) => a.id.localeCompare(b.id)))).digest('hex');
    const evaluatorDigest = createHash('sha256').update(JSON.stringify({
      schema: 'nyaninja/repair-sandbox-evaluator/v1', contract
    })).digest('hex');
    const developmentDigest = taskSet(developmentTasks);
    const computedHoldoutCommitment = taskSet(holdoutTasks);
    if (computedHoldoutCommitment !== holdoutCommitment) throw new Error('CAPABILITY_HOLDOUT_COMMITMENT_MISMATCH');
    const boundaryIsVerified = result => result?.sandbox?.networkPolicy === 'deny-public-egress-v1' &&
      result?.sandbox?.boundaryProbe?.hostHidden === true &&
      result?.sandbox?.boundaryProbe?.workspaceReadOnly === true &&
      result?.sandbox?.boundaryProbe?.networkBlocked === true;
    const executeArm = async (arm, partition, tasks) => {
      const isBaseline = arm === 'baseline';
      const runCandidate = isBaseline ? baseline : candidate;
      const runDigest = isBaseline ? digestFiles(baseline.files) : candidateDigest;
      const result = await capabilitySandbox.evaluateCandidate({
        candidateId: 'paired-' + arm + '-' + partition,
        baseline, candidate: runCandidate,
        contract, cases: tasks.map(task => ({ args: task.args })), timeoutMs
      });
      if (result?.status !== 'completed' || result.exitCode !== 0 ||
          result.artifactDigest !== runDigest || !boundaryIsVerified(result) ||
          (result?.sandbox?.testSuite != null && result.sandbox.testSuite.passed !== true) ||
          !Array.isArray(result.results) || result.results.length !== tasks.length ||
          result.results.some(item => typeof item?.ok !== 'boolean')) {
        throw new Error('CAPABILITY_PAIRED_SANDBOX_EVIDENCE_INCOMPLETE');
      }
      return {
        arm, partition, environmentDigest: runDigest,
        taskSetDigest: partition === 'holdout' ? computedHoldoutCommitment : developmentDigest,
        outcomes: tasks.map((task, index) => ({
          taskId: task.id,
          caseDigest: createHash('sha256').update(JSON.stringify(task.args)).digest('hex'),
          ok: result.results[index].ok,
          evidenceDigest: createHash('sha256').update(JSON.stringify(result.results[index])).digest('hex'),
          costUnits: null, latencyMs: null, regressions: result.results[index].ok ? 0 : 1
        }))
      };
    };
    let runs;
    try {
      runs = [];
      for (const [partition, tasks] of [['development', developmentTasks], ['holdout', holdoutTasks]]) {
        runs.push(await executeArm('baseline', partition, tasks));
        runs.push(await executeArm('candidate', partition, tasks));
      }
    } catch (error) {
      const receipt = await sharedJournal.append({
        kind: 'cognition', name: 'cognition.capability_paired_evaluation', status: 'unknown',
        input: { missionId, projectId, proposalDigest, gapDigest, researchDigest, hypothesesDigest,
          hypothesisId, baselineDigest, candidateDigest, evaluatorDigest, holdoutCommitment },
        output: { reason: 'PAIRED_SANDBOX_EVIDENCE_INCOMPLETE',
          errorCode: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? String(error.message) : 'PAIRED_SANDBOX_EVIDENCE_INCOMPLETE',
          candidateAccepted: false, productionMutation: false, executionAuthority: 'none' }
      });
      return Object.freeze({ status: 'unknown', verdict: 'inconclusive',
        journalReceipt: { id: receipt.id, hash: receipt.hash } });
    }
    const evaluation = evaluatePairedCapabilityRuns({
      experimentId: 'paired-' + hypothesisId, baselineDigest, candidateDigest,
      evaluatorDigest, holdoutCommitment, runs
    });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_paired_evaluation',
      status: 'completed', input: { missionId, projectId, proposalDigest, gapDigest, researchDigest,
        hypothesesDigest, hypothesisId, baselineDigest, candidateDigest, evaluatorDigest, holdoutCommitment },
      output: { evaluationDigest: evaluation.digest, verdict: evaluation.verdict,
        comparisons: evaluation.comparisons, candidateAccepted: false, independentlyVerified: false,
        productionAccess: false, productionMutation: false, executionAuthority: 'none' }
    });
    return Object.freeze({ status: 'completed', evaluation,
      candidateAccepted: false, independentlyVerified: false,
      journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const assessCapabilityPromotion = async ({ evaluation, candidateDigest, independentAttestation, ownerApproval } = {}) => {
    const evaluationRecorded = sharedJournal.entries.some(entry =>
      entry.name === 'cognition.capability_experiment_evaluated' &&
      entry.input?.evaluationDigest === evaluation?.digest &&
      entry.output?.verdict === evaluation?.verdict);
    const experimentBound = sharedJournal.entries.some(entry =>
      entry.name === 'cognition.capability_experiment_created' &&
      entry.input?.experimentDigest === evaluation?.experimentDigest &&
      entry.input?.candidateDigest === candidateDigest);
    const candidateProposed = sharedJournal.entries.some(entry =>
      entry.name === 'cognition.capability_hypotheses_recorded' &&
      entry.input?.hypothesesDigest === sharedJournal.entries.find(experimentEntry =>
        experimentEntry.name === 'cognition.capability_experiment_created' &&
        experimentEntry.input?.experimentDigest === evaluation?.experimentDigest)?.input?.hypothesesDigest &&
      entry.output?.candidateDigests?.includes(candidateDigest));
    if (!evaluationRecorded || !experimentBound || !candidateProposed) throw new Error('CAPABILITY_PROMOTION_NOT_BOUND_TO_MISSION_EVIDENCE');
    const assessment = assessCapabilityPromotionEvidence({
      evaluation, candidateDigest, independentAttestation, ownerApproval,
      verifyAttestation: verifyCapabilityAttestation,
      verifyOwnerApproval: verifyCapabilityOwnerApproval
    });
    const receipt = await sharedJournal.append({
      kind: 'cognition', name: 'cognition.capability_promotion_assessed',
      status: assessment.recommendation === 'approved_for_separate_registration_review' ? 'completed' : 'unknown',
      input: { missionId, projectId, evaluationDigest: evaluation.digest, candidateDigest },
      output: { assessmentDigest: assessment.digest, recommendation: assessment.recommendation,
        registryChanged: false, candidateRegistered: false, permissionsChanged: false,
        executionAuthority: 'none' }
    });
    return Object.freeze({ ...assessment, journalReceipt: { id: receipt.id, hash: receipt.hash } });
  };

  const recordPrediction = async prediction => recordPredictionInJournal({ journal: sharedJournal, prediction });
  const resolvePrediction = async input => resolvePredictionInJournal({
    ...input, journal: sharedJournal, verifyEvidence: verifyPredictionEvidence
  });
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
    createAdversarialPlan,
    runAdversarialPlan,
    createCapabilityExperiment,
    evaluateCapabilityExperiment,
    inspectCapabilitySurface,
    findCapabilityLearning,
    recordCapabilityGap,
    recordCapabilityResearch,
    recordCapabilityHypotheses,
    proposeCapabilityComposition,
    buildCapabilityCandidate,
    probeCapabilitySandbox,
    evaluateCapabilityCandidate,
    evaluateCapabilityCandidateComparatively,
    assessCapabilityPromotion,
    summarizePredictionCalibration,
    evaluateMissionTwin,
    recordWorldEvidence,
    createWorldModel,
    createWorldPolicySet,
    evaluateWorldPolicies,
    simulateWorld,
    applyWorldPlayerAction,
    createWorldGameBrief,
    recordWorldGameRealityObservation,
    recordWorldGameRealityFromMission,
    createWorldBreakPlan,
    compareWorlds,
    replicateWorlds,
    evaluateWorldHoldout,
    proposeWorldTransfer,
    proposeToolComposition,
    assessToolRetirement,
    quarantineTool,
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
