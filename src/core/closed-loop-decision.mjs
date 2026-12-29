import { currentJournalActions } from './cognitive-attention.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { composeObservationWorkingSet, formatObservationWorkingSet } from './investigation-target.mjs';
import { composeCausalHypothesisSet, formatCausalHypothesisSet } from './causal-hypothesis.mjs';
import { progressActionFingerprint } from './progress-ledger.mjs';
import { receiptWorkspaceRevision, receiptCommitSha, receiptRepository, receiptAppliesToCurrentContext } from './receipt-applicability.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { composeObservationBatch, composeTypedObservations, formatObservationBatch, formatTypedObservations, observationBatchRemainsIncomplete } from './observation-batch.mjs';
import { composeObservationEfficiency, composeObservationFeedback, formatObservationFeedback } from './adaptive-observation.mjs';
import { projectNegativeKnowledge, formatNegativeKnowledge, strategyEnvironmentFromReceipts } from './negative-knowledge.mjs';
import { analyzeMissionTrajectory, formatMissionTrajectory } from './mission-trajectory.mjs';
import { composeCognitiveDeltaFromReceipts, formatCognitiveDelta, applyCognitiveDeltaToWorkingSet, applyCognitiveDeltaToObservationBatch, applyCognitiveDeltaToHypotheses } from './cognitive-delta.mjs';
import { projectCapabilityExperience } from './capability-experience.mjs';
import { constructionProductUnderstanding, formatConstructionProductUnderstanding, isCreativeRevisionRequest, isModelDeliveryRequest } from './construction-finish-guard.mjs';
import { composeChatCapabilityView, formatChatCapabilityView } from './mission-capability-compile.mjs';
import { projectFailedCandidateEvidence, formatFailedCandidateEvidence } from './failed-candidate-evidence.mjs';

export const CLOSED_LOOP_DECISION_SCHEMA = 'nyaninja/closed-loop-decision/v1';

const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const text = (value, max = 120) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const INTELLIGENCE_CACHE_LIMIT = 48;
const intelligenceCache = new Map();
let intelligenceCacheHits = 0;
let intelligenceCacheMisses = 0;

function receiptCacheIdentity(row) {
  return [
    row?.id ?? null,
    row?.kind ?? null,
    row?.name ?? null,
    row?.status ?? null,
    receiptWorkspaceRevision(row),
    receiptRepository(row),
    receiptCommitSha(row),
    row?.environmentDigest ?? row?.output?.environmentDigest ?? row?.input?.environmentDigest ?? null,
    row?.capabilityVersion ?? row?.output?.capabilityVersion ?? row?.input?.capabilityVersion ?? null,
    row?.output?.sceneDigest ?? row?.sceneDigest ?? null,
    row?.output?.verification ?? null,
    row?.output?.resultDigest ?? null,
    row?.hash ?? null,
    row?.input ?? null,
    row?.output?.sha256 ?? row?.output?.contentSha256 ?? row?.output?.rangeSha256 ?? null,
    row?.output?.status ?? null,
    row?.output?.reason ?? row?.output?.error ?? null,
    row?.output?.idempotencyKey ?? null,
    row?.output?.effectState ?? null,
    row?.output?.reconciled === true,
    row?.output?.effectRisk ?? null,
    row?.output?.path ?? null,
    row?.output?.nextQuestionId ?? null,
    row?.verifiedExperience === true,
    row?.historical === true,
    row?.priorRunId ?? null
  ];
}

function intelligenceCacheKey(input) {
  return hash({
    receipts: (Array.isArray(input.receipts) ? input.receipts : []).map(receiptCacheIdentity),
    priorReceipts: (Array.isArray(input.priorReceipts) ? input.priorReceipts : []).map(receiptCacheIdentity),
    openPlanSteps: Array.isArray(input.openPlanSteps) ? input.openPlanSteps.map(step => [step?.id ?? null, step?.title ?? null, step?.status ?? null]) : [],
    stalledSteps: input.stalledSteps ?? 0,
    workspaceRevision: input.workspaceRevision ?? null,
    engineeringNext: input.engineering?.next ?? null,
    continuation: input.continuation && typeof input.continuation === 'object'
      ? [input.continuation.status ?? null, input.continuation.reason ?? null]
      : null,
    remainingUsd: input.remainingUsd ?? null,
    capability: input.capability && typeof input.capability === 'object'
      ? [
          input.capability.nextAction ?? null,
          input.capability.cheapestDiagnostic ?? null,
          Array.isArray(input.capability.blockers) ? input.capability.blockers.length : 0
        ]
      : null,
    declaredDependencies: Array.isArray(input.declaredDependencies)
      ? input.declaredDependencies.map(edge => [edge?.from ?? null, edge?.to ?? null])
      : [],
    repository: input.repository ?? null,
    sourceCommitSha: input.sourceCommitSha ?? null,
    lessons: (Array.isArray(input.priorVerifiedLessons) ? input.priorVerifiedLessons : []).map(lesson => lesson?.resultDigest ?? lesson?.metadata?.resultDigest ?? lesson?.conclusion ?? null),
    goal: input.goal ?? '',
    projectId: input.projectId ?? null,
    missionId: input.missionId ?? null,
    runId: input.runId ?? null
  });
}

export function resetMissionIntelligenceCache() {
  intelligenceCache.clear();
  intelligenceCacheHits = 0;
  intelligenceCacheMisses = 0;
}

export function missionIntelligenceCacheStats() {
  return Object.freeze({
    size: intelligenceCache.size,
    hits: intelligenceCacheHits,
    misses: intelligenceCacheMisses
  });
}

function twinStatus(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const twin = [...rows].reverse().find(row => row?.name === 'mission.twin_evaluated');
  const selected = [...rows].reverse().find(row =>
    row?.kind === 'tool' && row.name === 'mission_active_experiment_select' && row.status === 'ok');
  const selectedExperimentId = text(
    selected?.output?.selection?.selectedExperimentId ?? selected?.output?.selectedExperimentId, 48);
  if (!twin && !selectedExperimentId) return { status: 'not_run', eligible: false };
  if (twin) {
    const supported = twin.output?.status === 'candidate_supported_on_holdout' && twin.status === 'completed';
    return {
      status: supported ? 'candidate_supported_on_holdout' : 'inconclusive',
      eligible: false,
      receiptId: twin.id ?? null,
      selectedExperimentId: selectedExperimentId ?? null
    };
  }
  return {
    status: 'selected_not_executed',
    eligible: false,
    receiptId: selected.id ?? null,
    selectedExperimentId
  };
}

const RESULT_DIGEST = /^[a-f0-9]{64}$/;

function independentVerification(row) {
  if (row?.kind === 'verification') {
    const statuses = [row.status, row.output?.status].filter(value => value != null);
    const status = statuses.includes('failed') ? 'failed'
      : statuses.length && statuses.every(value => value === 'passed') ? 'passed'
      : 'not_run';
    if (!status) return null;
    return { key: 'verification:' + (row.id ?? row.hash ?? status), status, receiptId: row.id ?? null };
  }
  if (row?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(row.name)) return null;
  const taskId = typeof row.input?.taskId === 'string' ? row.input.taskId.trim() : '';
  const status = row.output?.verification;
  if (!taskId || !RESULT_DIGEST.test(row.output?.resultDigest || '') || !['passed', 'failed', 'not_run'].includes(status)) return null;
  return { key: 'task:' + taskId, status, receiptId: row.id ?? null };
}

function verifierStatus(receipts, context = {}) {
  const latest = new Map();
  for (const row of Array.isArray(receipts) ? receipts : []) {
    const item = independentVerification(row);
    if (item) {
      // A stale task remains unverified until the same task is reverified.
      // Standalone verification receipts are not task identities; discard
      // stale ones so a fresh check can establish a new revision's status.
      if (row.historical === true) continue;
      const applicable = receiptAppliesToCurrentContext(row, context);
      if (applicable) latest.set(item.key, item);
      else if (item.key.startsWith('task:')) latest.set(item.key, { ...item, status: 'not_run', receiptId: null });
    }
  }
  const rows = [...latest.values()];
  const failed = rows.find(row => row.status === 'failed');
  if (failed) return { status: 'failed', receiptId: failed.receiptId };
  if (rows.length && rows.every(row => row.status === 'passed')) {
    return { status: 'passed', receiptId: rows.at(-1).receiptId };
  }
  return { status: 'not_run', receiptId: null };
}

/**
 * Compose one fail-closed next action from the existing recovery, strategy and
 * evidence modules. This decision never authorizes a tool, retries an unknown
 * mutation, promotes a candidate or treats model prose as proof.
 */
export function decideClosedLoopAction({
  toolName = null,
  diagnosis = null,
  failedStatus = null,
  adaptive = null,
  receipts = [],
  continuation = null
} = {}) {
  const category = text(diagnosis?.category, 64) ?? 'unclassified_failure';
  const unknownMutation = failedStatus === 'unknown' || category === 'outcome_unknown';
  const selected = adaptive?.selected?.toolName && adaptive.selected.toolName !== toolName
    ? text(adaptive.selected.toolName, 64) : null;
  const verification = verifierStatus(receipts);
  const experiment = twinStatus(receipts);
  const learned = adaptive?.learningStatus === 'exact_scope_lessons_loaded';

  let nextAction = 'inspect';
  let retryAllowed = false;
  if (unknownMutation) nextAction = 'reconcile';
  else if (diagnosis?.stopCurrentPath) nextAction = 'handoff';
  else if (category === 'invalid_arguments') {
    nextAction = 'correct_arguments';
    retryAllowed = diagnosis?.safeToRetry === true;
  } else if (selected) nextAction = 'try_alternative';
  else if ((category === 'transient_failure' || category === 'blocked_before_side_effect') && diagnosis?.safeToRetry === true) {
    nextAction = 'bounded_retry';
    retryAllowed = true;
  }

  const body = {
    schema: CLOSED_LOOP_DECISION_SCHEMA,
    observe: {
      toolName: text(toolName, 64),
      failedStatus: text(failedStatus, 32),
      failureCategory: category
    },
    understand: {
      action: text(diagnosis?.action, 64),
      safeToRetry: diagnosis?.safeToRetry === true,
      stopCurrentPath: diagnosis?.stopCurrentPath === true
    },
    plan: {
      selectedTool: selected,
      reason: text(adaptive?.reason, 80),
      permissionGranted: false
    },
    experiment,
    execute: {
      nextAction,
      retryAllowed: unknownMutation ? false : retryAllowed,
      equivalentMutationAllowed: false,
      modelChoosesTool: true
    },
    verify: verification,
    learn: {
      status: learned && verification.status === 'passed' ? 'eligible_after_verification' : 'not_eligible',
      reason: learned ? 'exact_scope_lesson_present' : (adaptive?.learningStatus ?? 'not_evaluated')
    },
    continue: continuation && typeof continuation.status === 'string'
      ? { status: text(continuation.status, 40), reason: text(continuation.reason, 80) }
      : { status: 'not_evaluated', reason: null },
    authority: {
      authorizesTools: false,
      promotesChanges: false,
      claimsSuccess: false
    }
  };
  return Object.freeze({ ...body, decisionDigest: hash(body) });
}

export function formatClosedLoopInstruction(decision) {
  if (!decision || decision.schema !== CLOSED_LOOP_DECISION_SCHEMA) throw new Error('CLOSED_LOOP_DECISION_INVALID');
  const lines = [
    'CLOSED LOOP DECISION (runtime-derived next step; not permission and not proof):',
    'Next action: ' + decision.execute.nextAction + '.',
    'The model chooses the next authorized tool. This record is evidence, not a dispatch order.',
    decision.execute.retryAllowed
      ? 'A bounded retry is allowed only after the stated recovery condition.'
      : 'Do not retry the failed operation from this decision.',
    decision.execute.nextAction === 'reconcile'
      ? 'The prior effect is unknown. Reconcile that exact operation with read-only evidence before any new mutation.'
      : decision.plan.selectedTool
        ? 'Registered alternative available: ' + decision.plan.selectedTool + '. Normal authorization still applies.'
        : 'No equivalent registered alternative was selected.',
    'Experiment: ' + decision.experiment.status + '. Verification: ' + decision.verify.status + '. Learning: ' + decision.learn.status + '.',
    'A tool receipt is not goal success. Missing verification stays not_run.'
  ];
  return lines.join('\n');
}

export const MISSION_INTELLIGENCE_SCHEMA = 'nyaninja/mission-intelligence/v1';

function lastToolReceipt(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    if (rows[index]?.kind === 'tool') return rows[index];
  }
  return null;
}

function pendingUnknownWrite(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const pending = currentJournalActions(rows).filter(row => row.pendingEffect);
  // Legacy or incomplete receipts cannot be safely matched to a recovery.
  // Keep them unresolved rather than silently dropping an ambiguous effect.
  for (const [index, entry] of rows.entries()) {
    if (entry?.kind === 'tool' && ['unknown', 'in_progress'].includes(entry.status) &&
        entry.output?.effectRisk && entry.output.effectRisk !== 'read' &&
        (typeof entry.output.idempotencyKey !== 'string' || typeof entry.id !== 'string' ||
         typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.hash))) {
      pending.push({entry, index});
    }
  }
  return pending.sort((a, b) => b.index - a.index)[0]?.entry ?? null;
}

/**
 * Non-authorizing reality snapshot for the existing Operator loop.
 * Recomputed from the current journal, plan and engineering evidence.
 * It never grants permission, retries an unknown write, or treats a tool
 * receipt as independent verification.
 */
export function composeMissionIntelligence({
  receipts = [],
  openPlanSteps = [],
  stalledSteps = 0,
  workspaceRevision = null,
  engineering = null,
  continuation = null,
  remainingUsd = null,
  capability = null,
  repository = null,
  sourceCommitSha = null,
  priorVerifiedLessons = [],
  priorReceipts = [],
  goal = '',
  projectId = null,
  missionId = null,
  runId = null,
  declaredDependencies = []
} = {}) {
  const cacheKey = intelligenceCacheKey({
    receipts, openPlanSteps, stalledSteps, workspaceRevision, engineering, continuation,
    remainingUsd, capability, repository, sourceCommitSha, priorVerifiedLessons, priorReceipts,
    goal, projectId, missionId, runId, declaredDependencies
  });
  const cached = intelligenceCache.get(cacheKey);
  if (cached) {
    intelligenceCacheHits += 1;
    return cached;
  }
  intelligenceCacheMisses += 1;
  const prior = Array.isArray(priorReceipts) ? priorReceipts : [];
  const historical = prior.filter(row => row?.historical === true && typeof row.priorRunId === 'string' && row.kind === 'tool').slice(-80);
  const historicalVerification = prior.filter(row => row?.historical === true && typeof row.priorRunId === 'string' &&
    (row.kind === 'verification' || (row.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(row.name)))).slice(-20);
  const lastPulse = prior.findLast(row => row?.historical === true && typeof row.priorRunId === 'string' &&
    row.kind === 'cognition' && row.name === 'intelligence.pulse') ?? null;
  const priorPulseNextQuestionId = typeof lastPulse?.output?.nextQuestionId === 'string' && lastPulse.output.nextQuestionId
    ? lastPulse.output.nextQuestionId.slice(0, 80) : null;
  const priorPulseNextQuestion = priorPulseNextQuestionId && typeof lastPulse.output.nextQuestion === 'string'
    ? lastPulse.output.nextQuestion.slice(0, 240) : null;
  const evidence = [...historical, ...receipts];
  // Historical verification is continuity evidence only. It cannot mark the current revision passed.
  const verification = verifierStatus(receipts, { workspaceRevision, repository, commitSha: sourceCommitSha });
  const experiment = twinStatus([...historical, ...receipts]);
  const lastTool = lastToolReceipt(receipts);
  // Unknown writes survive a new run ID. Historical knowledge never authorizes a
  // repeated mutation; an unresolved prior effect still forces reconciliation.
  const unknownWrite = pendingUnknownWrite(evidence);
  const open = Array.isArray(openPlanSteps) ? openPlanSteps.slice(0, 12).map(step => ({
    id: step?.id ?? null,
    title: text(step?.title, 80),
    status: text(step?.status, 24)
  })) : [];
  const engineeringNext = text(engineering?.next, 40);
  const stalled = Number.isSafeInteger(stalledSteps) ? Math.max(0, stalledSteps) : 0;
  const cognitiveDelta = composeCognitiveDeltaFromReceipts({ receipts: evidence, declaredDependencies });
  const observations = applyCognitiveDeltaToWorkingSet(composeObservationWorkingSet({
    receipts: evidence, workspaceRevision, repository, sourceCommitSha
  }), cognitiveDelta);
  const hypotheses = applyCognitiveDeltaToHypotheses(composeCausalHypothesisSet({
    receipts: evidence, workspaceRevision, repository, sourceCommitSha
  }), cognitiveDelta);
  const capabilityExperience = projectCapabilityExperience({
    receipts: evidence, workspaceRevision, repository, sourceCommitSha
  });
  const toolRows = evidence.filter(row => row?.kind === 'tool' && typeof row.name === 'string');
  const lastToolFailure = toolRows.at(-1);
  const previousToolFailure = toolRows.at(-2);
  const repeatedToolFailure = Boolean(
    lastToolFailure && previousToolFailure &&
    progressActionFingerprint(lastToolFailure.name, lastToolFailure.input) ===
      progressActionFingerprint(previousToolFailure.name, previousToolFailure.input) &&
    receiptWorkspaceRevision(lastToolFailure) === receiptWorkspaceRevision(previousToolFailure) &&
    receiptCommitSha(lastToolFailure) === receiptCommitSha(previousToolFailure) &&
    receiptRepository(lastToolFailure) === receiptRepository(previousToolFailure) &&
    classifyToolOutcome(lastToolFailure) === 'failure' &&
    classifyToolOutcome(previousToolFailure) === 'failure'
  );
  const observationBatch = applyCognitiveDeltaToObservationBatch(composeObservationBatch({
    receipts: evidence, projectId, missionId, runId, repository, commitSha: sourceCommitSha
  }), cognitiveDelta);
  const typedObservations = composeTypedObservations({ receipts: evidence });
  const observationFeedback = composeObservationFeedback({
    goal, receipts: evidence, repository, sourceCommitSha, workspaceRevision, projectId, missionId, runId
  });
  const observationEfficiency = composeObservationEfficiency({
    receipts: evidence.filter(entry => entry?.kind === 'tool' || entry?.kind === 'model')
  });
  const trajectory = analyzeMissionTrajectory({
    receipts, verificationStatus: verification.status, claimedComplete: false,
    workspaceRevision, currentSubgoal: Array.isArray(openPlanSteps) ? openPlanSteps.find(step => step?.status === 'in_progress')?.title ?? null : null
  });
  const lastReadRepeated = trajectory.nextAction === 'reuse_observations';
  const priorLessons = (Array.isArray(priorVerifiedLessons) ? priorVerifiedLessons : [])
    .filter(lesson => lesson && (lesson.schema === 'nyaninja/verified-experience-memory/v1' ||
      lesson.metadata?.schema === 'nyaninja/verified-experience-memory/v1') &&
      (lesson.verificationStatus === 'passed' || lesson.metadata?.verificationStatus === 'passed'))
    .slice(0, 3)
    .map(lesson => ({
      conclusion: text(lesson.conclusion ?? lesson.metadata?.conclusion ?? lesson.text, 160),
      resultDigest: text(lesson.resultDigest ?? lesson.metadata?.resultDigest, 64)
    }));

  // This projection was previously recomputed again below, during every
  // model-context build (and sometimes multiple builds under budget pressure).
  const capabilityView = composeChatCapabilityView({
    receipts: evidence, projectId, missionId, goal
  });
  const failedCandidate = projectFailedCandidateEvidence(evidence, { workspaceRevision });
  let nextAction = 'observe';
  if (unknownWrite) nextAction = 'reconcile';
  else if (engineeringNext === 'reconcile') nextAction = 'reconcile';
  else if (failedCandidate && ['rollback_failed', 'rollback_unverified', 'infrastructure', 'failed_unrestored'].includes(failedCandidate.status)) nextAction = 'reconcile';
  else if (engineeringNext === 'diagnose') nextAction = 'diagnose';
  else if (failedCandidate && ['awaiting_correction', 'correction_untested'].includes(failedCandidate.status)) nextAction = 'diagnose';
  else if (failedCandidate && failedCandidate.status === 'awaiting_verification') nextAction = 'verify';
  else if (engineeringNext === 'verify' || engineeringNext === 'review_check_inputs') nextAction = 'verify';
  else if (repeatedToolFailure) nextAction = 'change_strategy';
  else if (lastReadRepeated && !open.length) nextAction = 'reuse_observations';
  else if (capability?.nextAction === 'report_known_blocker') nextAction = 'report_known_blocker';
  else if (capability?.nextAction === 'use_authorized_identity') nextAction = 'use_authorized_identity';
  else if (capability?.nextAction === 'diagnose' && !lastTool) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('source_not_read') && !lastTool) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('source_contradicted') || observations.knowledgeGaps.includes('source_hash_conflict')) nextAction = 'diagnose';
  else if (observationBatch && (observationBatch.status !== 'complete' || observationBatchRemainsIncomplete(observationBatch))) nextAction = 'observe';
  else if (observationFeedback.changeStrategy) nextAction = 'change_strategy';
  else if (observations.knowledgeGaps.includes('check_failed')) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('terminal_command_failed')) nextAction = 'diagnose';
  else if (failedCandidate && ['awaiting_correction', 'correction_untested', 'failed_unrestored'].includes(failedCandidate.status)) nextAction = 'diagnose';
  else if (failedCandidate && ['rollback_failed', 'rollback_unverified', 'infrastructure'].includes(failedCandidate.status)) nextAction = 'reconcile';
  else if (failedCandidate && failedCandidate.status === 'awaiting_verification') nextAction = 'verify';
  else if (observations.knowledgeGaps.includes('browser_handoff_declined')) nextAction = 'report_known_blocker';
  else if (observations.knowledgeGaps.includes('browser_auth_loop')) nextAction = 'change_strategy';
  else if (observations.knowledgeGaps.includes('browser_tab_lost')) nextAction = 'observe';
  else if (observations.knowledgeGaps.includes('browser_handoff_still_blocked') || observations.knowledgeGaps.includes('browser_auth_blocked')) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('browser_action_loop')) nextAction = 'change_strategy';
  else if (observations.knowledgeGaps.includes('browser_prediction_mismatch') || observations.knowledgeGaps.includes('browser_action_failed')) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('browser_observation_stale_after_act') || observations.knowledgeGaps.includes('browser_page_changed') || observations.knowledgeGaps.includes('browser_handoff_waiting')) nextAction = 'observe';
  else if (observations.knowledgeGaps.includes('ops_http_status_mismatch')) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('ops_mutation_unverified')) nextAction = 'verify';
  else if (observations.knowledgeGaps.includes('check_missing_after_write')) nextAction = 'verify';
  else if (observations.knowledgeGaps.includes('stale_observations_need_reread')) nextAction = 'observe';
  else if (observations.knowledgeGaps.includes('linux_observation_stale') || observations.knowledgeGaps.includes('linux_job_lost')) nextAction = 'observe';
  else if (capabilityView.environment.status === 'stale') nextAction = 'observe';
  else if (observations.knowledgeGaps.includes('product_structure_failed')) nextAction = 'diagnose';
  else if (observations.knowledgeGaps.includes('product_candidate_uninspected') ||
      observations.knowledgeGaps.includes('product_raster_missing') ||
      observations.knowledgeGaps.includes('product_visual_inputs_missing')) nextAction = 'observe';
  else if ((isModelDeliveryRequest(goal) || isCreativeRevisionRequest(goal)) && observations.computer?.latestLinux &&
      observations.computer.latestLinux.blender !== true) nextAction = 'report_known_blocker';
  else if (experiment.status === 'selected_not_executed') nextAction = 'observe';
  else if (hypotheses.nextProbe === 'change_strategy') nextAction = 'change_strategy';
  else if (hypotheses.refutedIds.includes('last_change_fixes_failure') ||
      hypotheses.hypotheses.some(item => item.status === 'refuted' && item.id.startsWith('cause_at:'))) {
    nextAction = 'diagnose';
  }
  else if (verification.status === 'failed') nextAction = 'diagnose';
  else if (open.length) nextAction = 'advance_plan';
  else if (verification.status !== 'passed' && lastTool) nextAction = 'verify';
  else if (verification.status === 'passed' && !open.length) nextAction = 'review';

  const strategyEnvironment = strategyEnvironmentFromReceipts(evidence);
  const negativeKnowledge = projectNegativeKnowledge({
    receipts: evidence, workspaceRevision, repository, commitSha: sourceCommitSha,
    environmentDigest: strategyEnvironment.environmentDigest, browserDigest: strategyEnvironment.browserDigest
  });
  const product = constructionProductUnderstanding(evidence);
  if (!unknownWrite && nextAction !== 'reconcile' &&
      (trajectory.nextAction === 'change_strategy' || trajectory.nextAction === 'reuse_observations' || trajectory.nextAction === 'diagnose') &&
      ['observe', 'advance_plan', 'review'].includes(nextAction)) {
    nextAction = trajectory.nextAction;
  }
  if (!unknownWrite && nextAction !== 'reconcile' && cognitiveDelta.status === 'computed' &&
      Array.isArray(cognitiveDelta.invalidated) && cognitiveDelta.invalidated.length &&
      ['reuse_observations', 'advance_plan', 'review'].includes(nextAction)) {
    nextAction = 'observe';
  }
  if (!unknownWrite && nextAction !== 'reconcile' &&
      ([...capabilityExperience.unknownSideEffects.values()].some(count => count > 0) ||
        [...capabilityExperience.authorizationFailures.values()].some(count => count > 0)) &&
      ['observe', 'advance_plan', 'reuse_observations', 'review'].includes(nextAction)) {
    nextAction = 'reconcile';
  }

  const body = {
    schema: MISSION_INTELLIGENCE_SCHEMA,
    observe: {
      lastTool: text(lastTool?.name, 64),
      lastToolStatus: text(lastTool?.status, 32),
      lastToolFailureCode: text(
        lastTool?.output?.failureCode ?? lastTool?.output?.publicError ?? lastTool?.output?.error ?? lastTool?.output?.reason,
        120
      ),
      workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
      stalledSteps: stalled,
      engineeringNext,
      remainingUsd: Number.isFinite(remainingUsd) ? remainingUsd : null,
      capabilityNextAction: text(capability?.nextAction, 40),
      cheapestDiagnostic: text(capability?.cheapestDiagnostic, 64),
      knownBlockerCount: Array.isArray(capability?.blockers) ? capability.blockers.length : 0,
      repository: observations.identity.repository,
      commitSha: observations.identity.commitSha,
      retainedObservationCount: observations.radar.retainedCount,
      invalidatedObservationCount: observations.radar.invalidatedCount,
      repeatedIdenticalReads: observations.radar.repeatedIdenticalReads,
      knowledgeGaps: observations.knowledgeGaps,
      priorVerifiedLessonCount: priorLessons.length,
      priorVerificationCount: historicalVerification.length,
      priorPulseNextQuestionId,
      priorPulseNextQuestion
    },
    observations,
    observationBatch,
    typedObservations,
    observationFeedback,
    observationEfficiency,
    hypotheses,
    negativeKnowledge,
    failedCandidate,
    capabilityExperience,
    cognitiveDelta,
    product,
    capabilityView: Object.freeze({
      schema: capabilityView.schema,
      environment: capabilityView.environment,
      actionReuse: capabilityView.actionReuse,
      product: capabilityView.product,
      skills: capabilityView.skills,
      requiredTools: capabilityView.requiredTools,
      digest: capabilityView.digest,
      authority: capabilityView.authority
    }),
    trajectory,
    understand: {
      unknownWrite: Boolean(unknownWrite),
      unknownReceiptId: unknownWrite?.id ?? null,
      verificationFailed: verification.status === 'failed'
    },
    plan: {
      openSteps: open,
      openCount: open.length,
      nextAction
    },
    experiment,
    execute: {
      nextAction,
      retryAllowed: false,
      equivalentMutationAllowed: false,
      modelChoosesTool: true
    },
    verify: verification,
    learn: {
      status: verification.status === 'passed' ? 'eligible_after_verification'
        : priorLessons.length ? 'prior_verified_lesson_available' : 'not_eligible',
      priorVerifiedLessonCount: priorLessons.length,
      priorVerifiedLessons: priorLessons,
      priorVerificationCount: historicalVerification.length,
      priorVerification: historicalVerification.map(row => ({
        receiptId: text(row.id, 80),
        status: row.kind === 'verification'
          ? (row.status === 'passed' || row.output?.status === 'passed' ? 'passed'
            : row.status === 'failed' || row.output?.status === 'failed' ? 'failed' : 'not_run')
          : (['passed', 'failed', 'not_run'].includes(row.output?.verification) ? row.output.verification : 'not_run'),
        historical: true
      }))
    },
    continue: continuation && typeof continuation.status === 'string'
      ? { status: text(continuation.status, 40), reason: text(continuation.reason, 80) }
      : { status: 'not_evaluated', reason: null },
    authority: {
      authorizesTools: false,
      promotesChanges: false,
      claimsSuccess: false
    }
  };
  const snapshot = Object.freeze({ ...body, decisionDigest: hash(body) });
  intelligenceCache.set(cacheKey, snapshot);
  if (intelligenceCache.size > INTELLIGENCE_CACHE_LIMIT) {
    intelligenceCache.delete(intelligenceCache.keys().next().value);
  }
  return snapshot;
}

export function formatMissionIntelligence(snapshot) {
  if (!snapshot || snapshot.schema !== MISSION_INTELLIGENCE_SCHEMA) throw new Error('MISSION_INTELLIGENCE_INVALID');
  const open = snapshot.plan.openSteps.length
    ? snapshot.plan.openSteps.map(step => (step.id ?? '?') + '. ' + (step.title ?? 'untitled') + ' (' + (step.status ?? 'open') + ')').join('; ')
    : 'none';
  return [
    'MISSION INTELLIGENCE (runtime-derived; not permission and not proof):',
    'Next action: ' + snapshot.execute.nextAction + '.',
    'The model chooses the next authorized tool from current evidence. This snapshot does not dispatch a tool.',
    snapshot.execute.nextAction === 'reconcile'
      ? 'An unknown write is still open. Reconcile that exact operation with read-only evidence before any new mutation.'
      : snapshot.execute.nextAction === 'change_strategy'
        ? 'Progress has stalled. Change the method: a different registered tool, a smaller probe, or independent evidence. Do not repeat the same action.'
        : snapshot.execute.nextAction === 'advance_plan'
          ? 'Open plan steps remain. Continue the next unfinished step from current receipts; do not answer as if the mission were done.'
          : snapshot.execute.nextAction === 'verify'
            ? 'A change or tool result is not goal success until the original check or independent verifier passes on the current revision.'
            : snapshot.execute.nextAction === 'diagnose'
              ? 'The current check or verifier failed. Inspect the failing evidence, form a different hypothesis, then retest.'
          : snapshot.execute.nextAction === 'report_known_blocker'
              ? 'A known capability blocker is already evidenced. Do not spend more model calls repeating the same failed path. Report the exact blocker unless a materially different authorized route exists.'
          : snapshot.execute.nextAction === 'use_authorized_identity'
              ? 'Unauthenticated GitHub reads are rate-limited. Use the authorized project installation identity for the same public read. Do not bypass the rate limit.'
          : snapshot.execute.nextAction === 'reuse_observations'
              ? 'The last source read repeated an observation that is still valid. Reuse the retained receipt and continue the next unmet information need. Do not re-read the same unchanged file.'
              : snapshot.experiment.status === 'selected_not_executed'
                ? 'An experiment was selected and has not been executed. Measure that selected experiment before treating the selection as evidence.'
              : 'Re-observe the current project state before claiming completion.',
    'Open plan: ' + open + '.',
    'Last tool: ' + (snapshot.observe.lastTool ?? 'none') + ' (' + (snapshot.observe.lastToolStatus ?? 'none') + ')' +
      (snapshot.observe.lastToolFailureCode ? ' failureCode ' + snapshot.observe.lastToolFailureCode : '') + '.',
    snapshot.observe.cheapestDiagnostic
      ? 'Cheapest diagnostic: ' + snapshot.observe.cheapestDiagnostic + '. Known blockers: ' + (snapshot.observe.knownBlockerCount ?? 0) + '.'
      : null,
    formatObservationWorkingSet(snapshot.observations),
    formatObservationBatch(snapshot.observationBatch),
    formatTypedObservations(snapshot.typedObservations),
    formatObservationFeedback(snapshot.observationFeedback),
    formatCausalHypothesisSet(snapshot.hypotheses),
    formatNegativeKnowledge(snapshot.negativeKnowledge),
    formatFailedCandidateEvidence(snapshot.failedCandidate),
    formatCognitiveDelta(snapshot.cognitiveDelta),
    formatConstructionProductUnderstanding(snapshot.product),
    formatChatCapabilityView(snapshot.capabilityView),
    formatMissionTrajectory(snapshot.trajectory),
    'Verification: ' + snapshot.verify.status + '. Learning: ' + snapshot.learn.status + '. Experiment: ' + snapshot.experiment.status +
      (snapshot.experiment.selectedExperimentId ? ' (' + snapshot.experiment.selectedExperimentId + ')' : '') + '.',
    snapshot.learn.priorVerifiedLessonCount
      ? 'Prior verified lessons: ' + snapshot.learn.priorVerifiedLessons.map(lesson => lesson.conclusion || lesson.resultDigest || 'verified lesson').join(' | ') + '. Treat them as historical evidence and re-check the current revision.'
      : null,
    snapshot.learn.priorVerificationCount
      ? 'Prior independent verification: ' + snapshot.learn.priorVerification.map(item => item.status).join(', ') + '. Historical verification cannot prove the current revision.'
      : null,
    snapshot.observe.priorPulseNextQuestionId
      ? 'Prior intelligence pulse left question ' + snapshot.observe.priorPulseNextQuestionId + ' unanswered' +
        (snapshot.observe.priorPulseNextQuestion ? ': ' + snapshot.observe.priorPulseNextQuestion : '.') +
        ' Treat it as a remaining information need, not as proof or permission.'
      : null,
    ...(Number.isFinite(snapshot.observe.remainingUsd)
      ? ['Remaining model budget: $' + snapshot.observe.remainingUsd.toFixed(4) + '. Reduce context, output or tool scope before stopping; never raise the owner ceiling.']
      : []),
    'A tool receipt is not goal success. Missing verification stays not_run. This snapshot grants no authority.'
  ].filter(Boolean).join('\n');
}
