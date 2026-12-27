import { createHash } from 'node:crypto';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { canonicalJson } from './journal.mjs';
import { validateGameDesignContract } from './game-requirement-contract.mjs';

const TERMINAL = new Set(['completed', 'cancelled', 'failed']);
const ACTIVE = new Set(['accepted', 'understanding', 'planned', 'executing', 'verifying']);
const RESUMABLE = new Set([...ACTIVE, 'waiting_for_input', 'waiting_for_approval']);
const RECONCILABLE = new Set(['executing', 'verifying', 'cancelling']);
const EVIDENCE_ONLY_MISSION_EVENTS = new Set(['mission.runner_activity', 'mission.reality_evidence_recorded', 'mission.task_activity', 'mission.repair_candidate_applied', 'mission.repair_verification_required', 'mission.repair_verification_started', 'mission.repair_check_recorded', 'mission.repair_verification_completed', 'mission.experiment_proposed']);
const TERMINAL_DELIVERY_EVENTS = new Set(['mission.agent_activity', 'mission.agent_run_completed', 'mission.assistant_response']);
const REPAIR_VERIFICATION_CHECKS = Object.freeze(['project_build', 'compiled_artifact_browser_run', 'independent_verifier']);
export const MISSION_ACTIVITY_DETAIL_KEYS = new Set([
  'step', 'attempt', 'maxAttempts', 'maxRetries', 'nextAttempt', 'index', 'total', 'hypothesisCount',
  'fileCount', 'revision', 'exitCode', 'elapsedMs', 'stepCount', 'actionsExecuted', 'inputsExecuted',
  'observedChanges', 'generationNumber', 'generationLimit', 'frameIndex', 'missingReferenceCount',
  'passedMechanics', 'failedMechanics', 'notRunMechanics',
  'sourceMutationCount', 'errorCount', 'canvasCount', 'missionCount', 'messageCount', 'memoryBackfillComplete', 'toolName', 'toolNames', 'toolPurpose',
  'provider', 'model', 'status', 'stage', 'reason', 'stdoutBytes', 'stderrBytes',
  'command', 'stdout', 'stderr',
  'outputTruncated', 'artifactDigest', 'browserStatus', 'planDigest', 'artifactEvidenceDigest', 'artifactStatus', 'path',
  'action', 'reviewStatus', 'visualFrameChanged', 'verification', 'mechanicResults', 'assetAudit', 'gameQualityDecision', 'requirementContract', 'transition', 'progressed', 'repeated', 'candidateCount', 'selectedCandidateId',
  'budgetUsd', 'spentUsd', 'reservedUsd', 'remainingUsd', 'costUsd', 'budgetReservationUsd', 'costSource',
  'subject', 'assetId', 'gameObjectId', 'animationState', 'sequenceId',
  'hypothesisId', 'diagnosticKind', 'outcome', 'evidenceSha256', 'experimentSha256', 'targetDigest',
  'evaluatorSha256', 'evidenceGraphFingerprint', 'rootCause'
]);
const MISSION_ACTIVITY_USD_KEYS = new Set(['budgetUsd', 'spentUsd', 'reservedUsd', 'remainingUsd', 'costUsd', 'budgetReservationUsd']);
const MISSION_ACTIVITY_DIGEST_KEYS = new Set(['artifactDigest', 'planDigest', 'artifactEvidenceDigest', 'evidenceSha256', 'experimentSha256', 'targetDigest', 'evaluatorSha256', 'evidenceGraphFingerprint']);
const MISSION_ACTIVITY_TERMINAL_TEXT_LIMITS = Object.freeze({ command: 2000, stdout: 8000, stderr: 4000 });

export const MISSION_STATES = Object.freeze([
  'accepted', 'understanding', 'planned', 'executing', 'verifying',
  'waiting_for_input', 'waiting_for_approval', 'paused', 'cancelling',
  'needs_reconciliation', 'completed', 'cancelled', 'failed'
]);
export const MISSION_TERMINAL_STATES = Object.freeze([...TERMINAL]);
export const MISSION_EVENT_TYPES = Object.freeze([
  'mission.accepted', 'mission.understanding_started', 'mission.plan_committed',
  'mission.plan_extended', 'mission.plan_requirement_mapping_attached',
  'mission.requirement_contract_registered',
  'mission.execution_started', 'mission.verification_started', 'mission.completed',
  'mission.input_required', 'mission.input_satisfied', 'mission.approval_required', 'mission.approval_granted',
  'mission.approval_denied', 'mission.pause_requested', 'mission.resume_requested',
  'mission.cancel_requested', 'mission.cancelled', 'mission.failed',
  'mission.reconciliation_required', 'mission.reconciled',
  'mission.message_received', 'mission.assistant_response', 'mission.agent_message_posted', 'mission.agent_run_started', 'mission.agent_run_completed', 'mission.agent_activity', 'mission.runner_activity', 'mission.reality_evidence_recorded', 'mission.task_activity', 'mission.repair_capsule_recorded', 'mission.repair_candidate_applied', 'mission.repair_verification_required', 'mission.repair_verification_started', 'mission.repair_check_recorded', 'mission.repair_verification_completed', 'mission.experiment_proposed', 'mission.checkpoint_saved'
]);

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function validGameQualityDecision(value) {
  const validId = item => typeof item === 'string' && /^[a-z][a-z0-9._-]{1,63}$/.test(item);
  const validPriority = item => typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= 100;
  const validEvidenceRefs = refs => Array.isArray(refs) && refs.length <= 8 &&
    refs.every(ref => typeof ref === 'string' && ref.length > 0 && ref.length <= 240);
  if (!isRecord(value) || value.schema !== 'nyaninja/game-quality-decision/v1' ||
      !['action_selected', 'evidence_required', 'no_open_evidence_gaps', 'no_action_available'].includes(value.status) ||
      !Array.isArray(value.missingEvidence) || value.missingEvidence.length > 32 ||
      !value.missingEvidence.every(validId) ||
      !Array.isArray(value.objectiveStates) || value.objectiveStates.length > 32 ||
      !Array.isArray(value.rankedActions) || value.rankedActions.length > 8) return false;
  if (value.selected !== null && (!isRecord(value.selected) ||
      !validId(value.selected.id) || !validId(value.selected.objectiveId) ||
      !['inspect', 'verify', 'repair', 'create', 'integrate', 'improve'].includes(value.selected.type) ||
      typeof value.selected.tool !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(value.selected.tool) ||
      !validPriority(value.selected.relativePriority) || !validEvidenceRefs(value.selected.evidenceRefs))) return false;
  if (value.objectiveStates.some(row => !isRecord(row) || !validId(row.id) ||
      !['verified', 'failed', 'not_run', 'inconclusive'].includes(row.status) ||
      typeof row.importance !== 'number' || !Number.isFinite(row.importance) || row.importance < 0 || row.importance > 1 ||
      !Number.isSafeInteger(row.evidenceCount) || row.evidenceCount < 0 || !validEvidenceRefs(row.evidenceRefs))) return false;
  if (value.rankedActions.some(row => !isRecord(row) || !validId(row.id) || !validId(row.objectiveId) ||
      !['inspect', 'verify', 'repair', 'create', 'integrate', 'improve'].includes(row.type) ||
      typeof row.tool !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(row.tool) ||
      !validPriority(row.relativePriority) || typeof row.blocked !== 'boolean')) return false;
  try { return canonicalJson(value).length <= 24000; } catch { return false; }
}

function freezeRequirementContract(value, failCode) {
  const validId = item => typeof item === 'string' && /^[a-z][a-z0-9._-]{1,63}$/.test(item);
  if (!isRecord(value) || !['nyaninja/game-requirement-contract/v1', 'nyaninja/requirement-contract/v1'].includes(value.schema) ||
      Object.keys(value).some(field => !['schema', 'digest', 'sourceDigest', 'intent', 'objectives', 'gameDesign'].includes(field)) ||
      typeof value.intent !== 'string' || !value.intent.trim() || value.intent.length > 12000 ||
      !/^[a-f0-9]{64}$/.test(value.digest ?? '') || !/^[a-f0-9]{64}$/.test(value.sourceDigest ?? '') ||
      createHash('sha256').update(value.intent).digest('hex') !== value.sourceDigest ||
      !Array.isArray(value.objectives) || value.objectives.length < 1 || value.objectives.length > 24) {
    fail(failCode);
  }
  const ids = new Set(), sources = new Set();
  for (const objective of value.objectives) {
    if (!isRecord(objective) || Object.keys(objective).some(field => !['id', 'sourceText', 'outcome', 'importance'].includes(field)) ||
        !validId(objective.id) || typeof objective.sourceText !== 'string' || objective.sourceText.length < 4 ||
        objective.sourceText.length > 500 || !value.intent.includes(objective.sourceText) ||
        typeof objective.outcome !== 'string' || !objective.outcome.trim() || objective.outcome.length > 600 ||
        typeof objective.importance !== 'number' || !Number.isFinite(objective.importance) ||
        objective.importance < 0 || objective.importance > 1 || ids.has(objective.id) || sources.has(objective.sourceText)) {
      fail(failCode);
    }
    ids.add(objective.id); sources.add(objective.sourceText);
  }
  let gameDesign = null;
  if (value.gameDesign !== undefined) {
    if (value.schema !== 'nyaninja/game-requirement-contract/v1') fail(failCode);
    try { gameDesign = validateGameDesignContract(value.gameDesign, value.intent); }
    catch { fail(failCode); }
  }
  const body = {
    schema: value.schema,
    ...(gameDesign ? { gameDesign } : {}),
    intent: value.intent, objectives: value.objectives, sourceDigest: value.sourceDigest
  };
  if (createHash('sha256').update(JSON.stringify(body)).digest('hex') !== value.digest) {
    fail(failCode);
  }
  const frozenGameDesign = gameDesign ? Object.freeze({
    ...gameDesign,
    constraints: Object.freeze([...gameDesign.constraints]),
    forbiddenPatterns: Object.freeze([...gameDesign.forbiddenPatterns])
  }) : null;
  return Object.freeze({
    schema: value.schema, intent: value.intent, digest: value.digest, sourceDigest: value.sourceDigest,
    ...(frozenGameDesign ? { gameDesign: frozenGameDesign } : {}),
    objectives: Object.freeze(value.objectives.map(objective => Object.freeze({ ...objective })))
  });
}

function compiledTaskIdentityWithoutRequirements(task) {
  if (!isRecord(task)) return null;
  const { requirementIds, ...identity } = task;
  return identity;
}

const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

function assertEvent(event) {
  if (!isRecord(event) || event.schema !== 'nyaninja/mission-event/v1' || !MISSION_EVENT_TYPES.includes(event.type)) fail('MISSION_EVENT_INVALID');
  if (typeof event.eventId !== 'string' || !event.eventId.trim() || event.eventId.length > 160) fail('MISSION_EVENT_ID_INVALID');
  if (!isRecord(event.actor) || !['owner', 'operator', 'capability', 'system'].includes(event.actor.kind) || typeof event.actor.id !== 'string' || !event.actor.id.trim()) fail('MISSION_ACTOR_INVALID');
  if (typeof event.correlationId !== 'string' || !event.correlationId.trim()) fail('MISSION_CORRELATION_REQUIRED');
  if (event.causationId != null && typeof event.causationId !== 'string') fail('MISSION_CAUSATION_INVALID');
  if (event.idempotencyKey != null && typeof event.idempotencyKey !== 'string') fail('MISSION_IDEMPOTENCY_INVALID');
  if (typeof event.missionId !== 'string' || !event.missionId.trim()) fail('MISSION_ID_REQUIRED');
  if (typeof event.projectId !== 'string' || !event.projectId.trim()) fail('PROJECT_ID_REQUIRED');
  if (!Number.isSafeInteger(event.seq) || event.seq < 1) fail('MISSION_SEQUENCE_INVALID');
  if (!Number.isSafeInteger(event.expectedVersion) || event.expectedVersion < 0) fail('MISSION_VERSION_INVALID');
  if (!validTime(event.occurredAt)) fail('MISSION_TIMESTAMP_INVALID');
  if (!isRecord(event.payload ?? {})) fail('MISSION_PAYLOAD_INVALID');
}

function requirePayloadString(payload, key, max = 8000) {
  const value = payload?.[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail('MISSION_PAYLOAD_' + key.toUpperCase() + '_INVALID');
  return value;
}

/**
 * Pure event reducer for the single Operator's mission projection.
 * Persistence, atomic append, sequence allocation and authorization belong to the store/executor.
 * Every accepted event increments version, including non-state-changing chat/checkpoint events.
 */
export function reduceMission(current, event) {
  assertEvent(event);
  const payload = event.payload ?? {};

  if (!current) {
    if (event.type !== 'mission.accepted' || event.seq !== 1 || event.expectedVersion !== 0) {
      fail('MISSION_MUST_START_WITH_ACCEPTED');
    }
    const goal = requirePayloadString(payload, 'goal', 12000);
    return Object.freeze({
      missionId: event.missionId,
      projectId: event.projectId,
      goal,
      state: 'accepted',
      version: 1,
      lastSeq: 1,
      createdAt: event.occurredAt,
      updatedAt: event.occurredAt,
      messageCount: 0,
      agentMessageCount: 0,
      lastAgentMessage: null,
      responseCount: 0,
      agentRunCount: 0,
      lastAgentRun: null,
      lastRepairApplication: null,
      repairVerification: null,
      checkpointId: null,
      pendingApproval: null,
      compiledPlan: null,
      planDigest: null,
      capabilityProfileDigest: null,
      botProfileDigest: null,
      missionExecutionBindingDigest: null,
      requirementContract: null,
      resumeState: null,
      waitingReason: null,
      lastEventType: event.type
    });
  }

  if (current.missionId !== event.missionId || current.projectId !== event.projectId) fail('MISSION_IDENTITY_MISMATCH');
  if (event.expectedVersion !== current.version) fail('MISSION_VERSION_CONFLICT');
  if (event.seq !== current.lastSeq + 1) fail('MISSION_SEQUENCE_CONFLICT');
  if (TERMINAL.has(current.state) &&
      !EVIDENCE_ONLY_MISSION_EVENTS.has(event.type) &&
      !(current.state === 'completed' && TERMINAL_DELIVERY_EVENTS.has(event.type))) {
    fail('MISSION_TERMINAL');
  }

  let state = current.state;
  let resumeState = current.resumeState;
  let waitingReason = current.waitingReason;
  let messageCount = current.messageCount;
  let agentMessageCount = current.agentMessageCount ?? 0;
  let lastAgentMessage = current.lastAgentMessage ?? null;
  let responseCount = current.responseCount ?? 0;
  let agentRunCount = current.agentRunCount ?? 0;
  let lastAgentRun = current.lastAgentRun ?? null;
  let lastRepairApplication = current.lastRepairApplication ?? null;
  let repairVerification = current.repairVerification ?? null;
  let checkpointId = current.checkpointId;
  let pendingApproval = current.pendingApproval ?? null;
  let compiledPlan = current.compiledPlan ?? null;
  let planDigest = current.planDigest ?? null;
  let capabilityProfileDigest = current.capabilityProfileDigest ?? null;
  let botProfileDigest = current.botProfileDigest ?? null;
  let missionExecutionBindingDigest = current.missionExecutionBindingDigest ?? null;
  let requirementContract = current.requirementContract ?? null;

  switch (event.type) {
    case 'mission.understanding_started':
      if (state !== 'accepted') fail('MISSION_TRANSITION_DENIED');
      state = 'understanding';
      break;
    case 'mission.plan_committed': {
      if (state !== 'understanding') fail('MISSION_TRANSITION_DENIED');
      if (!verifyCompiledMissionPlan(payload.compiledPlan, {
        missionId: event.missionId,
        projectId: event.projectId
      })) fail('MISSION_COMPILED_PLAN_INVALID');
      const mappedRequirements = payload.compiledPlan.tasks.flatMap(task => task.requirementIds ?? []);
      if (requirementContract) {
        const registeredIds = new Set(requirementContract.objectives.map(objective => objective.id));
        if (mappedRequirements.some(id => !registeredIds.has(id))) fail('MISSION_PLAN_REQUIREMENT_MAPPING_INVALID');
        const mappedIds = new Set(mappedRequirements);
        if ([...registeredIds].some(id => !mappedIds.has(id))) {
          fail('MISSION_PLAN_REQUIREMENT_MAPPING_INCOMPLETE');
        }
      } else if (mappedRequirements.length > 0) {
        fail('MISSION_PLAN_REQUIREMENT_MAPPING_INVALID');
      }
      if (payload.planDigest !== payload.compiledPlan.planDigest) fail('MISSION_PLAN_DIGEST_MISMATCH');
      if (typeof payload.capabilityProfileDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(payload.capabilityProfileDigest)) {
        fail('MISSION_CAPABILITY_PROFILE_DIGEST_INVALID');
      }
      compiledPlan = payload.compiledPlan;
      planDigest = payload.planDigest;
      capabilityProfileDigest = payload.capabilityProfileDigest;
      const hasBotAssignments = payload.compiledPlan.tasks.some(task => task.worker);
      if (payload.botProfileDigest !== undefined && payload.botProfileDigest !== null &&
          (typeof payload.botProfileDigest !== 'string' || !/^[a-f0-9]{64}$/.test(payload.botProfileDigest))) {
        fail('MISSION_BOT_PROFILE_DIGEST_INVALID');
      }
      if (hasBotAssignments && !/^[a-f0-9]{64}$/.test(payload.botProfileDigest ?? '')) {
        fail('MISSION_BOT_PROFILE_DIGEST_REQUIRED');
      }
      if (payload.missionExecutionBindingDigest !== undefined && payload.missionExecutionBindingDigest !== null &&
          (typeof payload.missionExecutionBindingDigest !== 'string' || !/^[a-f0-9]{64}$/.test(payload.missionExecutionBindingDigest))) {
        fail('MISSION_EXECUTION_BINDING_DIGEST_INVALID');
      }
      if (hasBotAssignments && !/^[a-f0-9]{64}$/.test(payload.missionExecutionBindingDigest ?? '')) {
        fail('MISSION_EXECUTION_BINDING_DIGEST_REQUIRED');
      }
      botProfileDigest = payload.botProfileDigest ?? null;
      missionExecutionBindingDigest = payload.missionExecutionBindingDigest ?? null;
      state = 'planned';
      break;
    }
    case 'mission.plan_extended': {
      if (!['planned', 'executing'].includes(state)) fail('MISSION_TRANSITION_DENIED');
      if (typeof payload.previousPlanDigest !== 'string' || payload.previousPlanDigest !== planDigest) {
        fail('MISSION_PLAN_DIGEST_MISMATCH');
      }
      if (!verifyCompiledMissionPlan(payload.compiledPlan, {
        missionId: event.missionId,
        projectId: event.projectId
      })) fail('MISSION_COMPILED_PLAN_INVALID');
      if (!compiledPlan || !Array.isArray(compiledPlan.tasks) ||
          payload.compiledPlan.tasks.length <= compiledPlan.tasks.length) {
        fail('MISSION_PLAN_EXTEND_INVALID');
      }
      const nextById = new Map(payload.compiledPlan.tasks.map(task => [task.id, task]));
      for (const task of compiledPlan.tasks) {
        const next = nextById.get(task.id);
        if (!next || canonicalJson(next) !== canonicalJson(task)) fail('MISSION_PLAN_EXTEND_INVALID');
      }
      const mappedRequirements = payload.compiledPlan.tasks.flatMap(task => task.requirementIds ?? []);
      if (requirementContract) {
        const registeredIds = new Set(requirementContract.objectives.map(objective => objective.id));
        if (mappedRequirements.some(id => !registeredIds.has(id))) fail('MISSION_PLAN_REQUIREMENT_MAPPING_INVALID');
        // Existing tasks are immutable on extend. Unmapped objectives stay uncovered
        // rather than being attached to a newly added unrelated task.
      } else if (mappedRequirements.length > 0) {
        fail('MISSION_PLAN_REQUIREMENT_MAPPING_INVALID');
      }
      if (payload.planDigest !== payload.compiledPlan.planDigest) fail('MISSION_PLAN_DIGEST_MISMATCH');
      compiledPlan = payload.compiledPlan;
      planDigest = payload.planDigest;
      if (typeof payload.capabilityProfileDigest === 'string') capabilityProfileDigest = payload.capabilityProfileDigest;
      if (payload.botProfileDigest !== undefined) botProfileDigest = payload.botProfileDigest ?? null;
      if (payload.missionExecutionBindingDigest !== undefined) {
        missionExecutionBindingDigest = payload.missionExecutionBindingDigest ?? null;
      }
      break;
    }
    case 'mission.requirement_contract_registered': {
      if (!['understanding', 'planned', 'executing', 'waiting_for_input', 'waiting_for_approval', 'paused'].includes(state)) {
        fail('MISSION_TRANSITION_DENIED');
      }
      requirementContract = freezeRequirementContract(payload.requirementContract, 'MISSION_REQUIREMENT_CONTRACT_INVALID');
      break;
    }
    case 'mission.plan_requirement_mapping_attached': {
      if (state !== 'planned') fail('MISSION_TRANSITION_DENIED');
      if (!requirementContract) fail('MISSION_REQUIREMENT_CONTRACT_NOT_REGISTERED');
      if (typeof payload.previousPlanDigest !== 'string' || payload.previousPlanDigest !== planDigest) {
        fail('MISSION_PLAN_DIGEST_MISMATCH');
      }
      if (!verifyCompiledMissionPlan(payload.compiledPlan, {
        missionId: event.missionId,
        projectId: event.projectId
      })) fail('MISSION_COMPILED_PLAN_INVALID');
      if (!compiledPlan || !Array.isArray(compiledPlan.tasks) ||
          payload.compiledPlan.tasks.length !== compiledPlan.tasks.length) {
        fail('MISSION_PLAN_REQUIREMENT_MAPPING_REPAIR_DENIED');
      }
      const currentMapped = compiledPlan.tasks.flatMap(task => task.requirementIds ?? []);
      const fallbackOnly = currentMapped.length > 0 && currentMapped.every(id => id === 'owner-request');
      const contractHasFallback = requirementContract.objectives.some(objective => objective.id === 'owner-request');
      if (currentMapped.length > 0 && !(fallbackOnly && !contractHasFallback)) {
        fail('MISSION_PLAN_REQUIREMENT_MAPPING_REPAIR_DENIED');
      }
      const nextById = new Map(payload.compiledPlan.tasks.map(task => [task.id, task]));
      for (const task of compiledPlan.tasks) {
        const next = nextById.get(task.id);
        if (!next || canonicalJson(compiledTaskIdentityWithoutRequirements(next)) !==
            canonicalJson(compiledTaskIdentityWithoutRequirements(task))) {
          fail('MISSION_PLAN_REQUIREMENT_MAPPING_REPAIR_DENIED');
        }
      }
      const mappedRequirements = payload.compiledPlan.tasks.flatMap(task => task.requirementIds ?? []);
      const registeredIds = new Set(requirementContract.objectives.map(objective => objective.id));
      if (mappedRequirements.some(id => !registeredIds.has(id))) fail('MISSION_PLAN_REQUIREMENT_MAPPING_INVALID');
      const mappedIds = new Set(mappedRequirements);
      if ([...registeredIds].some(id => !mappedIds.has(id))) {
        fail('MISSION_PLAN_REQUIREMENT_MAPPING_INCOMPLETE');
      }
      if (payload.planDigest !== payload.compiledPlan.planDigest) fail('MISSION_PLAN_DIGEST_MISMATCH');
      compiledPlan = payload.compiledPlan;
      planDigest = payload.planDigest;
      if (typeof payload.capabilityProfileDigest === 'string') capabilityProfileDigest = payload.capabilityProfileDigest;
      if (payload.botProfileDigest !== undefined) botProfileDigest = payload.botProfileDigest ?? null;
      if (payload.missionExecutionBindingDigest !== undefined) {
        missionExecutionBindingDigest = payload.missionExecutionBindingDigest ?? null;
      }
      break;
    }
    case 'mission.execution_started':
      if (state !== 'planned') fail('MISSION_TRANSITION_DENIED');
      if (!planDigest || payload.planDigest !== planDigest) fail('MISSION_EXECUTION_PLAN_DIGEST_MISMATCH');
      state = 'executing';
      break;
    case 'mission.verification_started':
      if (state !== 'executing') fail('MISSION_TRANSITION_DENIED');
      state = 'verifying';
      break;
    case 'mission.completed':
      if (state !== 'verifying') fail('MISSION_TRANSITION_DENIED');
      state = 'completed';
      resumeState = null;
      waitingReason = null;
      break;
    case 'mission.input_required':
      if (!ACTIVE.has(state)) fail('MISSION_TRANSITION_DENIED');
      waitingReason = requirePayloadString(payload, 'reason', 1000);
      resumeState = state;
      state = 'waiting_for_input';
      break;
    case 'mission.input_satisfied':
      if (state !== 'waiting_for_input' || !resumeState) fail('MISSION_TRANSITION_DENIED');
      requirePayloadString(payload, 'messageId', 256);
      state = resumeState;
      resumeState = null;
      waitingReason = null;
      break;
    case 'mission.approval_required':
      if (!['planned', 'executing', 'verifying'].includes(state)) fail('MISSION_TRANSITION_DENIED');
      waitingReason = requirePayloadString(payload, 'reason', 1000);
      if (payload.permitId != null) {
        const permitId = requirePayloadString(payload, 'permitId', 256);
        const taskId = requirePayloadString(payload, 'taskId', 160);
        const actionDigest = requirePayloadString(payload, 'actionDigest', 64);
        const approvalPlanDigest = requirePayloadString(payload, 'planDigest', 64);
        if (!/^[a-f0-9]{64}$/.test(actionDigest) ||
            !/^[a-f0-9]{64}$/.test(approvalPlanDigest) ||
            approvalPlanDigest !== planDigest ||
            typeof payload.expiresAt !== 'string' || !validTime(payload.expiresAt) ||
            (payload.toolName != null && (typeof payload.toolName !== 'string' ||
              !/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(payload.toolName)))) {
          fail('MISSION_APPROVAL_BINDING_INVALID');
        }
        pendingApproval = Object.freeze({
          permitId, taskId, actionDigest, planDigest: approvalPlanDigest,
          toolName: payload.toolName ?? null, expiresAt: payload.expiresAt
        });
      } else {
        pendingApproval = null;
      }
      resumeState = state;
      state = 'waiting_for_approval';
      break;
    case 'mission.approval_granted': {
      if (state !== 'waiting_for_approval' || !resumeState) fail('MISSION_TRANSITION_DENIED');
      const permitId = requirePayloadString(payload, 'permitId', 256);
      if (pendingApproval && pendingApproval.permitId !== permitId) fail('MISSION_APPROVAL_PERMIT_MISMATCH');
      pendingApproval = null;
      state = resumeState;
      resumeState = null;
      waitingReason = null;
      break;
    }
    case 'mission.approval_denied':
      if (state !== 'waiting_for_approval') fail('MISSION_TRANSITION_DENIED');
      waitingReason = requirePayloadString(payload, 'reason', 1000);
      if (pendingApproval && payload.permitId != null && pendingApproval.permitId !== payload.permitId) {
        fail('MISSION_APPROVAL_PERMIT_MISMATCH');
      }
      pendingApproval = null;
      state = 'paused';
      // Denial never resumes the protected action. The Operator must re-plan or ask the owner.
      resumeState = 'planned';
      break;
    case 'mission.pause_requested':
      if (!RESUMABLE.has(state)) fail('MISSION_TRANSITION_DENIED');
      resumeState = state;
      state = 'paused';
      break;
    case 'mission.resume_requested':
      if (state !== 'paused' || !resumeState || !RESUMABLE.has(resumeState)) fail('MISSION_TRANSITION_DENIED');
      state = resumeState;
      resumeState = null;
      waitingReason = null;
      break;
    case 'mission.cancel_requested':
      if (TERMINAL.has(state) || state === 'cancelling') fail('MISSION_TRANSITION_DENIED');
      resumeState = state;
      state = 'cancelling';
      waitingReason = 'owner_cancel_requested';
      break;
    case 'mission.cancelled':
      if (state !== 'cancelling') fail('MISSION_TRANSITION_DENIED');
      state = 'cancelled';
      resumeState = null;
      waitingReason = null;
      break;
    case 'mission.failed':
      if (TERMINAL.has(state)) fail('MISSION_TRANSITION_DENIED');
      waitingReason = requirePayloadString(payload, 'reason', 1000);
      state = 'failed';
      resumeState = null;
      break;
    case 'mission.reconciliation_required':
      if (!RECONCILABLE.has(state)) fail('MISSION_TRANSITION_DENIED');
      resumeState = state;
      state = 'needs_reconciliation';
      waitingReason = requirePayloadString(payload, 'reason', 1000);
      break;
    case 'mission.reconciled': {
      if (state !== 'needs_reconciliation') fail('MISSION_TRANSITION_DENIED');
      const resolvedState = requirePayloadString(payload, 'resolvedState', 64);
      if (!['paused', 'executing', 'verifying', 'cancelling'].includes(resolvedState)) fail('MISSION_RECONCILIATION_TARGET_INVALID');
      state = resolvedState;
      resumeState = resolvedState === 'paused' ? (current.resumeState || 'planned') : null;
      waitingReason = null;
      break;
    }
    case 'mission.message_received':
      if (TERMINAL.has(state)) fail('MISSION_TERMINAL');
      requirePayloadString(payload, 'message', 8000);
      messageCount += 1;
      break;
    case 'mission.agent_message_posted': {
      const message = payload.message;
      if (!isRecord(message) || message.schema !== 'nyaninja/mission-agent-message/v1' ||
          typeof message.messageId !== 'string' || !/^am_[a-f0-9]{32}$/.test(message.messageId) ||
          typeof message.fromAgentId !== 'string' || !/^[a-z][a-z0-9_-]{1,63}$/.test(message.fromAgentId) ||
          typeof message.toAgentId !== 'string' || !(message.toAgentId === 'team' || /^[a-z][a-z0-9_-]{1,63}$/.test(message.toAgentId)) ||
          typeof message.threadId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(message.threadId) ||
          !['proposal', 'question', 'evidence', 'challenge', 'handoff', 'decision', 'status'].includes(message.kind) ||
          typeof message.content !== 'string' || !message.content.trim() || message.content.length > 6000 ||
          !validTime(message.createdAt) || !Array.isArray(message.evidenceRefs) || message.evidenceRefs.length > 12 ||
          message.evidenceRefs.some(ref => typeof ref !== 'string' || !ref.trim() || ref.length > 240) ||
          (message.taskId != null && (typeof message.taskId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(message.taskId)))) {
        fail('MISSION_AGENT_MESSAGE_EVENT_INVALID');
      }
      if (event.actor.kind !== 'capability' || event.actor.id !== message.fromAgentId) {
        fail('MISSION_AGENT_MESSAGE_ACTOR_MISMATCH');
      }
      if (message.fromAgentId !== 'operator') {
        const senderTask = current.compiledPlan?.tasks?.find(task =>
          task.id === message.taskId && task.worker?.id === message.fromAgentId);
        if (!senderTask) fail('MISSION_AGENT_SENDER_NOT_ASSIGNED');
      }
      if (message.toAgentId !== 'team' && message.toAgentId !== 'operator' &&
          !current.compiledPlan?.tasks?.some(task => task.worker?.id === message.toAgentId)) {
        fail('MISSION_AGENT_RECIPIENT_NOT_ASSIGNED');
      }
      if (message.fromAgentId !== 'operator' && !message.taskId) fail('MISSION_AGENT_TASK_REQUIRED');
      agentMessageCount += 1;
      lastAgentMessage = {
        messageId: message.messageId, fromAgentId: message.fromAgentId,
        toAgentId: message.toAgentId, threadId: message.threadId,
        kind: message.kind, createdAt: message.createdAt
      };
      break;
    }
    case 'mission.assistant_response':
      if (state === 'cancelled' || state === 'failed') fail('MISSION_TERMINAL');
      requirePayloadString(payload, 'message', 12000);
      requirePayloadString(payload, 'runId', 160);
      if (!['completed', 'completed_with_caveat', 'awaiting_approval', 'awaiting_input', 'blocked', 'failed', 'cancelled'].includes(payload.status)) {
        fail('MISSION_RESPONSE_STATUS_INVALID');
      }
      responseCount += 1;
      break;
    case 'mission.agent_run_started': {
      const runId = requirePayloadString(payload, 'runId', 160);
      const attemptId = payload.attemptId == null ? null : requirePayloadString(payload, 'attemptId', 160);
      agentRunCount += 1;
      lastAgentRun = {
        runId, status: 'running', receiptCount: 0, receiptDigest: null,
        ...(attemptId ? { attemptId, activityCount: 0 } : {})
      };
      break;
    }
    case 'mission.reality_evidence_recorded': {
      requirePayloadString(payload, 'runId', 160);
      requirePayloadString(payload, 'evidenceId', 160);
      requirePayloadString(payload, 'experimentId', 120);
      if (!/^[a-f0-9]{64}$/.test(payload.evidenceDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(payload.experimentDigest ?? '') ||
          !/^[a-f0-9]{40,64}$/i.test(payload.sourceCommitSha ?? '') ||
          !/^[a-f0-9]{64}$/.test(payload.sourceDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(payload.evaluatorDigest ?? '') ||
          (payload.artifactDigest != null && !/^[a-f0-9]{64}$/.test(payload.artifactDigest)) ||
          !['passed', 'failed', 'not_run', 'unknown', 'needs_human'].includes(payload.status)) {
        fail('MISSION_REALITY_EVIDENCE_INVALID');
      }
      break;
    }
    case 'mission.runner_activity': {
      requirePayloadString(payload, 'runId', 160);
      requirePayloadString(payload, 'jobId', 64);
      if (!['queued', 'running', 'result_submitted', 'verifying', 'completed', 'failed', 'needs_reconciliation', 'cancelled'].includes(payload.state) ||
          !Number.isSafeInteger(payload.attempt) || payload.attempt < 0 || payload.attempt > 5 ||
          !/^[a-f0-9]{64}$/.test(payload.payloadDigest ?? '') ||
          !/^[a-f0-9]{40,64}$/i.test(payload.sourceCommitSha ?? '') ||
          !/^[a-f0-9]{64}$/.test(payload.evaluatorSha256 ?? '') ||
          (payload.receiptDigest != null && !/^[a-f0-9]{64}$/.test(payload.receiptDigest)) ||
          (payload.runnerId != null && (typeof payload.runnerId !== 'string' || payload.runnerId.length > 120)) ||
          (payload.leaseExpiresAt != null && !validTime(payload.leaseExpiresAt)) ||
          (payload.verification != null && (!isRecord(payload.verification) ||
            !['not_run', 'passed', 'failed', 'needs_human'].includes(payload.verification.status)))) {
        fail('MISSION_RUNNER_EVIDENCE_INVALID');
      }
      break;
    }
    case 'mission.task_activity': {
      const taskId = requirePayloadString(payload, 'taskId', 64);
      const activity = requirePayloadString(payload, 'activity', 48);
      const planDigestValue = requirePayloadString(payload, 'planDigest', 64);
      const allowedActivities = new Set([
        'task_started', 'task_deferred', 'task_completed', 'task_unknown',
        'task_blocked', 'task_approval_required', 'task_authorization_blocked',
        'task_claim_unavailable'
      ]);
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(taskId) ||
          !allowedActivities.has(activity) ||
          !/^[a-f0-9]{64}$/.test(planDigestValue) ||
          planDigestValue !== planDigest) fail('MISSION_TASK_ACTIVITY_IDENTITY_INVALID');
      const allowedKeys = new Set([
        'taskId', 'activity', 'planDigest', 'claimId', 'runnerJobId',
        'resultDigest', 'verificationStatus', 'reason', 'observedError',
        'evidenceSchema', 'evidenceId', 'runId', 'sourceCommitSha', 'payloadDigest',
        'receiptDigest', 'artifactDigest', 'missionRunFence', 'verifierId', 'evaluatorId',
        'evaluatorSha256', 'evidenceDigest', 'attestationRequired', 'verifierProfileDigest',
        'implementationSha256', 'environmentSha256', 'challengeDigest', 'attestationDigest',
        'argumentNames', 'validationCode', 'validationPath', 'taskState'
      ]);
      if (Object.keys(payload).some(key => !allowedKeys.has(key))) fail('MISSION_TASK_ACTIVITY_FIELD_UNSUPPORTED');
      if (payload.claimId != null &&
          (typeof payload.claimId !== 'string' || !payload.claimId.trim() || payload.claimId.length > 160)) {
        fail('MISSION_TASK_ACTIVITY_CLAIM_INVALID');
      }
      if (payload.runnerJobId != null && !/^[a-f0-9]{32}$/.test(payload.runnerJobId)) {
        fail('MISSION_TASK_ACTIVITY_RUNNER_JOB_INVALID');
      }
      if (payload.resultDigest != null && !/^[a-f0-9]{64}$/.test(payload.resultDigest)) {
        fail('MISSION_TASK_ACTIVITY_RESULT_DIGEST_INVALID');
      }
      if (payload.verificationStatus != null &&
          !['passed', 'failed', 'not_run'].includes(payload.verificationStatus)) {
        fail('MISSION_TASK_ACTIVITY_VERIFICATION_INVALID');
      }
      if (payload.reason != null &&
          (typeof payload.reason !== 'string' || !payload.reason.trim() || payload.reason.length > 240)) {
        fail('MISSION_TASK_ACTIVITY_REASON_INVALID');
      }
      if (payload.observedError != null &&
          (typeof payload.observedError !== 'string' || !payload.observedError.trim() || payload.observedError.length > 120)) {
        fail('MISSION_TASK_ACTIVITY_OBSERVED_ERROR_INVALID');
      }
      if (payload.argumentNames != null &&
          (!Array.isArray(payload.argumentNames) || payload.argumentNames.length > 16 ||
            payload.argumentNames.some(name => typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)))) {
        fail('MISSION_TASK_ACTIVITY_ARGUMENT_NAMES_INVALID');
      }
      if (payload.validationCode != null &&
          (typeof payload.validationCode !== 'string' || !payload.validationCode.trim() || payload.validationCode.length > 64)) {
        fail('MISSION_TASK_ACTIVITY_VALIDATION_CODE_INVALID');
      }
      if (payload.validationPath != null &&
          (typeof payload.validationPath !== 'string' || !payload.validationPath.trim() || payload.validationPath.length > 120)) {
        fail('MISSION_TASK_ACTIVITY_VALIDATION_PATH_INVALID');
      }
      if (payload.taskState != null &&
          (typeof payload.taskState !== 'string' || !payload.taskState.trim() || payload.taskState.length > 48)) {
        fail('MISSION_TASK_ACTIVITY_TASK_STATE_INVALID');
      }
      if (activity === 'task_started' && !payload.claimId) fail('MISSION_TASK_ACTIVITY_CLAIM_REQUIRED');
      if (activity === 'task_deferred' && (!payload.claimId || !payload.runnerJobId)) fail('MISSION_TASK_ACTIVITY_DEFERRED_INVALID');
      if (activity === 'task_completed' &&
          (!payload.claimId || !payload.resultDigest || !payload.verificationStatus)) {
        fail('MISSION_TASK_ACTIVITY_COMPLETION_INVALID');
      }
      const runnerEvidenceFields = [
        'evidenceSchema', 'evidenceId', 'runId', 'sourceCommitSha', 'payloadDigest',
        'receiptDigest', 'artifactDigest', 'missionRunFence', 'verifierId', 'evaluatorId',
        'evaluatorSha256', 'evidenceDigest', 'attestationRequired',
        'verifierProfileDigest', 'implementationSha256', 'environmentSha256',
        'challengeDigest', 'attestationDigest'
      ];
      const hasRunnerEvidenceFields = runnerEvidenceFields.some(field =>
        Object.prototype.hasOwnProperty.call(payload, field));
      if (hasRunnerEvidenceFields) {
        if (activity !== 'task_completed' ||
            payload.evidenceSchema !== 'nyaninja/runner-mission-evidence/v1' ||
            typeof payload.evidenceId !== 'string' ||
            !/^runner_ev_[a-f0-9]{64}$/.test(payload.evidenceId) ||
            typeof payload.runId !== 'string' || !payload.runId.trim() || payload.runId.length > 160 ||
            !/^[a-f0-9]{40,64}$/i.test(payload.sourceCommitSha ?? '') ||
            !/^[a-f0-9]{64}$/.test(payload.payloadDigest ?? '') ||
            !/^[a-f0-9]{64}$/.test(payload.receiptDigest ?? '') ||
            !/^[a-f0-9]{64}$/.test(payload.evaluatorSha256 ?? '') ||
            !/^[a-f0-9]{64}$/.test(payload.evidenceDigest ?? '') ||
            typeof payload.verifierId !== 'string' || !payload.verifierId.trim() ||
            payload.verifierId.length > 160 ||
            typeof payload.evaluatorId !== 'string' || !payload.evaluatorId.trim() ||
            payload.evaluatorId.length > 160 ||
            typeof payload.attestationRequired !== 'boolean') {
          fail('MISSION_TASK_EVIDENCE_BINDING_INVALID');
        }
        for (const field of ['artifactDigest', 'verifierProfileDigest', 'implementationSha256',
          'environmentSha256', 'challengeDigest', 'attestationDigest']) {
          if (payload[field] != null && !/^[a-f0-9]{64}$/.test(payload[field])) {
            fail('MISSION_TASK_EVIDENCE_DIGEST_INVALID:' + field);
          }
        }
        const identity = {
          schema: payload.evidenceSchema,
          projectId: current.projectId,
          missionId: current.missionId,
          runId: payload.runId,
          taskId,
          planDigest: planDigestValue,
          claimId: payload.claimId,
          runnerJobId: payload.runnerJobId,
          sourceCommitSha: payload.sourceCommitSha,
          payloadDigest: payload.payloadDigest,
          resultDigest: payload.resultDigest,
          receiptDigest: payload.receiptDigest,
          artifactDigest: payload.artifactDigest ?? null,
          evaluatorId: payload.evaluatorId,
          evaluatorSha256: payload.evaluatorSha256,
          verifierId: payload.verifierId,
          evidenceDigest: payload.evidenceDigest,
          verificationStatus: payload.verificationStatus,
          missionRunFence: payload.missionRunFence ?? null,
          attestationRequired: payload.attestationRequired,
          verifierProfileDigest: payload.verifierProfileDigest ?? null,
          implementationSha256: payload.implementationSha256 ?? null,
          environmentSha256: payload.environmentSha256 ?? null,
          challengeDigest: payload.challengeDigest ?? null,
          attestationDigest: payload.attestationDigest ?? null
        };
        const fence = payload.missionRunFence;
        if (!fence || fence.missionId !== current.missionId || fence.runId !== payload.runId ||
            typeof fence.attemptId !== 'string' || !fence.attemptId.trim() ||
            !Number.isSafeInteger(fence.generation) || fence.generation < 1) {
          fail('MISSION_TASK_EVIDENCE_FENCE_INVALID');
        }
        const expectedEvidenceId = 'runner_ev_' +
          createHash('sha256').update(canonicalJson(identity)).digest('hex');
        if (payload.evidenceId !== expectedEvidenceId) fail('MISSION_TASK_EVIDENCE_ID_MISMATCH');
        if (payload.attestationRequired && [
          payload.verifierProfileDigest, payload.implementationSha256,
          payload.environmentSha256, payload.challengeDigest, payload.attestationDigest
        ].some(value => !/^[a-f0-9]{64}$/.test(value ?? ''))) {
          fail('MISSION_TASK_EVIDENCE_ATTESTATION_INCOMPLETE');
        }
      }
      break;
    }
    case 'mission.agent_activity': {
      const runId = requirePayloadString(payload, 'runId', 160);
      const attemptId = requirePayloadString(payload, 'attemptId', 160);
      if (!lastAgentRun || lastAgentRun.status !== 'running' ||
          lastAgentRun.runId !== runId || lastAgentRun.attemptId !== attemptId) {
        fail('MISSION_ACTIVITY_RUN_MISMATCH');
      }
      if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 4 ||
          !Number.isSafeInteger(payload.firstActivityIndex) || !Number.isSafeInteger(payload.lastActivityIndex)) {
        fail('MISSION_ACTIVITY_BATCH_INVALID');
      }
      const previousIndex = lastAgentRun.activityCount ?? 0;
      if (payload.firstActivityIndex !== previousIndex + 1 ||
          payload.lastActivityIndex !== payload.firstActivityIndex + payload.items.length - 1) {
        fail('MISSION_ACTIVITY_SEQUENCE_INVALID');
      }
      for (let index = 0; index < payload.items.length; index += 1) {
        const item = payload.items[index];
        const details = item?.details ?? {};
        if (!isRecord(item) || item.index !== payload.firstActivityIndex + index ||
            typeof item.activityType !== 'string' ||
            !/^(?:(?:agent|workspace|execution|build|browser|project|gameplay|repair)\.[a-z0-9_.-]{1,72}|game\.saved|slot\.math_(?:started|completed))$/.test(item.activityType) ||
            typeof item.label !== 'string' || !item.label.trim() || item.label.length > 220 ||
            /[\u0000-\u001f\u007f]/.test(item.label) ||
            !['working', 'success', 'warning', 'error'].includes(item.tone) ||
            !isRecord(details)) {
          fail('MISSION_ACTIVITY_ITEM_INVALID');
        }
        for (const [key, value] of Object.entries(details)) {
          if (!MISSION_ACTIVITY_DETAIL_KEYS.has(key)) fail('MISSION_ACTIVITY_DETAIL_UNSUPPORTED');
          if (key === 'toolNames') {
            if (!Array.isArray(value) || value.length > 4 ||
                value.some(name => typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(name))) {
              fail('MISSION_ACTIVITY_DETAIL_INVALID');
            }
          } else if (key === 'mechanicResults') {
            const mechanics = new Set(['movement', 'combat', 'collision', 'progression', 'score', 'restart']);
            if (!Array.isArray(value) || value.length > 6 || value.some(item =>
              !isRecord(item) || Object.keys(item).some(field => !['mechanic', 'status', 'reason'].includes(field)) ||
              !mechanics.has(item.mechanic) || !['passed', 'failed', 'not_run'].includes(item.status) ||
              (item.reason != null && (typeof item.reason !== 'string' || !/^[A-Z0-9_.:-]{1,100}$/.test(item.reason)))
            )) fail('MISSION_ACTIVITY_DETAIL_INVALID');
          } else if (key === 'gameQualityDecision') {
            if (!validGameQualityDecision(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
          } else if (key === 'requirementContract') {
            requirementContract = freezeRequirementContract(value, 'MISSION_ACTIVITY_DETAIL_INVALID');
          } else if (key === 'assetAudit') {
            const counters = ['checked', 'verified', 'failed', 'omittedCount', 'missingReferenceCount',
              'unboundCount', 'gameObjectNotFoundCount', 'unreferencedCount', 'invalidAnimationBindingCount',
              'missingFromBuildCount', 'browserLoadFailureCount', 'animationNotObservedCount', 'animationProvenanceMismatchCount'];
            if (!isRecord(value) || !['verified', 'failed', 'inconclusive', 'not_run', 'not_applicable'].includes(value.status) ||
                Object.keys(value).some(field => field !== 'status' && !counters.includes(field)) ||
                counters.some(field => value[field] != null && (!Number.isSafeInteger(value[field]) || value[field] < 0))) {
              fail('MISSION_ACTIVITY_DETAIL_INVALID');
            }
          } else if (typeof value === 'string') {
            const terminalLimit = MISSION_ACTIVITY_TERMINAL_TEXT_LIMITS[key];
            const maxLength = terminalLimit ?? (key === 'toolPurpose' ? 180 : key === 'path' ? 240 : 120);
            const blocked = terminalLimit
              ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
              : /[\u0000-\u001f\u007f]/;
            if (value.length > maxLength || blocked.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (MISSION_ACTIVITY_DIGEST_KEYS.has(key) && !/^[a-f0-9]{64}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'reason' && !/^[A-Z0-9_.:-]{1,100}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'costSource' && !['provider', 'conservative_estimate'].includes(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'outcome' && !['supports_hypothesis', 'refutes_hypothesis', 'inconclusive'].includes(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'hypothesisId' && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'diagnosticKind' && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'transition' && !['RESOLVED', 'SHIFTED', 'PROGRESSED', 'STAGNATED', 'REGRESSED', 'unknown'].includes(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'selectedCandidateId' && !/^[A-Za-z0-9_.:-]{1,120}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'toolName' && !/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (['action', 'reviewStatus', 'verification'].includes(key) && !/^[A-Za-z][A-Za-z0-9_.:-]{0,47}$/.test(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            if (key === 'path' && (value.startsWith('/') || value.includes('\\') ||
                value.split('/').some(part => !part || part === '.' || part === '..'))) {
              fail('MISSION_ACTIVITY_DETAIL_INVALID');
            }
          } else if (typeof value === 'number') {
            if (MISSION_ACTIVITY_USD_KEYS.has(key)) {
              if (!Number.isFinite(value) || value < 0 || value > 1_000_000) fail('MISSION_ACTIVITY_DETAIL_INVALID');
            } else if (!Number.isSafeInteger(value)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
          } else if (typeof value === 'boolean') {
            if (!['visualFrameChanged', 'memoryBackfillComplete', 'outputTruncated', 'progressed', 'repeated'].includes(key)) fail('MISSION_ACTIVITY_DETAIL_INVALID');
          } else {
            fail('MISSION_ACTIVITY_DETAIL_INVALID');
          }
        }
      }
      lastAgentRun = { ...lastAgentRun, activityCount: payload.lastActivityIndex };
      break;
    }
    case 'mission.agent_run_completed': {
      const runId = requirePayloadString(payload, 'runId', 160);
      const attemptId = payload.attemptId == null ? lastAgentRun?.attemptId ?? null
        : requirePayloadString(payload, 'attemptId', 160);
      const status = requirePayloadString(payload, 'status', 64);
      if (!['completed', 'completed_with_caveat', 'awaiting_approval', 'awaiting_input', 'blocked', 'failed', 'cancelled'].includes(status)) {
        fail('MISSION_AGENT_RUN_STATUS_INVALID');
      }
      if (!Number.isSafeInteger(payload.receiptCount) || payload.receiptCount < 0 || payload.receiptCount > 1000) {
        fail('MISSION_AGENT_RUN_RECEIPT_COUNT_INVALID');
      }
      if (typeof payload.receiptDigest !== 'string' || !/^[a-f0-9]{64}$/.test(payload.receiptDigest)) {
        fail('MISSION_AGENT_RUN_RECEIPT_DIGEST_INVALID');
      }
      if (lastAgentRun && (lastAgentRun.runId !== runId ||
          (lastAgentRun.attemptId && lastAgentRun.attemptId !== attemptId))) {
        fail('MISSION_AGENT_RUN_ATTEMPT_MISMATCH');
      }
      lastAgentRun = {
        runId, status, receiptCount: payload.receiptCount, receiptDigest: payload.receiptDigest,
        ...(attemptId ? { attemptId } : {}),
        ...(Number.isSafeInteger(lastAgentRun?.activityCount) ? { activityCount: lastAgentRun.activityCount } : {})
      };
      break;
    }
    case 'mission.repair_candidate_applied': {
      const permitId = requirePayloadString(payload, 'permitId', 256);
      const actionDigest = requirePayloadString(payload, 'actionDigest', 64);
      const candidateId = requirePayloadString(payload, 'candidateId', 64);
      const capsuleSha256 = requirePayloadString(payload, 'capsuleSha256', 64);
      const baselineSha256 = requirePayloadString(payload, 'baselineSha256', 64);
      if (!/^[a-f0-9]{64}$/.test(actionDigest) || !/^[a-f0-9]{64}$/.test(capsuleSha256) ||
          !/^[a-f0-9]{64}$/.test(baselineSha256) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(candidateId) ||
          !Number.isSafeInteger(payload.previousRevision) || payload.previousRevision < 0 ||
          !Number.isSafeInteger(payload.revision) || payload.revision <= payload.previousRevision ||
          (payload.appliedAt != null && !validTime(payload.appliedAt)) ||
          !Array.isArray(payload.files) || payload.files.length < 1 || payload.files.length > 12) fail('MISSION_REPAIR_APPLICATION_INVALID');
      for (const file of payload.files) {
        if (!isRecord(file) || typeof file.path !== 'string' || !file.path.trim() || file.path.length > 240 ||
            file.path.startsWith('/') || file.path.includes(String.fromCharCode(92)) || file.path.split('/').some(part => !part || part === '.' || part === '..') ||
            (file.previousSha256 != null && !/^[a-f0-9]{64}$/.test(file.previousSha256)) ||
            (file.sha256 != null && !/^[a-f0-9]{64}$/.test(file.sha256)) ||
            (file.version != null && (!Number.isSafeInteger(file.version) || file.version < 1)) ||
            (file.revision != null && (!Number.isSafeInteger(file.revision) || file.revision !== payload.revision))) fail('MISSION_REPAIR_APPLICATION_FILE_INVALID');
      }
      lastRepairApplication = Object.freeze({ permitId, actionDigest, candidateId, capsuleSha256, baselineSha256,
        previousRevision: payload.previousRevision, revision: payload.revision, appliedAt: payload.appliedAt ?? null,
        files: Object.freeze(payload.files.map(file => Object.freeze({ ...file }))) });
      repairVerification = null;
      break;
    }
    case 'mission.repair_verification_required': {
      const actionDigest = requirePayloadString(payload, 'actionDigest', 64);
      const capsuleSha256 = requirePayloadString(payload, 'capsuleSha256', 64);
      const requiredChecks = REPAIR_VERIFICATION_CHECKS;
      if (!/^[a-f0-9]{64}$/.test(actionDigest) || !/^[a-f0-9]{64}$/.test(capsuleSha256) ||
          !lastRepairApplication || lastRepairApplication.actionDigest !== actionDigest ||
          lastRepairApplication.capsuleSha256 !== capsuleSha256 || !Number.isSafeInteger(payload.sourceRevision) ||
          payload.sourceRevision !== lastRepairApplication.revision || !Array.isArray(payload.requiredChecks) ||
          payload.requiredChecks.length !== requiredChecks.length || requiredChecks.some(check => !payload.requiredChecks.includes(check)) ||
          payload.status !== 'awaiting_verification') fail('MISSION_REPAIR_VERIFICATION_BINDING_INVALID');
      repairVerification = Object.freeze({
        actionDigest, capsuleSha256, sourceRevision: payload.sourceRevision,
        requiredChecks: Object.freeze([...requiredChecks]),
        checks: Object.freeze(requiredChecks.map(id => Object.freeze({
          id, status: 'not_run', attempt: 0, evidenceDigest: null, artifactDigest: null, screenshotDigest: null,
          verifierDigest: null, verifierResultDigest: null, reason: null, verifierId: null
        }))),
        attempt: 0, snapshotDigest: null, startedAt: null, completedAt: null,
        finalEvidenceDigest: null, delivery: null, deliveryDigest: null, deliveryStatus: null, status: 'awaiting_verification'
      });
      break;
    }
    case 'mission.repair_verification_started': {
      const actionDigest = requirePayloadString(payload, 'actionDigest', 64);
      const capsuleSha256 = requirePayloadString(payload, 'capsuleSha256', 64);
      if (!repairVerification || ['passed', 'failed'].includes(repairVerification.status) ||
          actionDigest !== repairVerification.actionDigest || capsuleSha256 !== repairVerification.capsuleSha256 ||
          payload.sourceRevision !== repairVerification.sourceRevision ||
          !/^[a-f0-9]{64}$/.test(payload.snapshotDigest ?? '') ||
          !Number.isSafeInteger(payload.attempt) || payload.attempt !== (repairVerification.attempt ?? 0) + 1 ||
          payload.attempt > 5) fail('MISSION_REPAIR_VERIFICATION_START_INVALID');
      repairVerification = Object.freeze({
        ...repairVerification, status: 'running', attempt: payload.attempt,
        snapshotDigest: payload.snapshotDigest, startedAt: event.occurredAt,
        completedAt: null, finalEvidenceDigest: null, delivery: null, deliveryDigest: null, deliveryStatus: null,
        checks: Object.freeze(REPAIR_VERIFICATION_CHECKS.map(id => Object.freeze({
          id, status: 'not_run', attempt: payload.attempt,
          evidenceDigest: null, artifactDigest: null, screenshotDigest: null, verifierDigest: null,
          verifierResultDigest: null, reason: null, verifierId: null
        })))
      });
      break;
    }
    case 'mission.repair_check_recorded': {
      const actionDigest = requirePayloadString(payload, 'actionDigest', 64);
      const capsuleSha256 = requirePayloadString(payload, 'capsuleSha256', 64);
      const checkId = requirePayloadString(payload, 'checkId', 64);
      const allowedStatuses = ['passed', 'failed', 'unknown', 'not_run'];
      if (!repairVerification || repairVerification.status !== 'running' ||
          actionDigest !== repairVerification.actionDigest || capsuleSha256 !== repairVerification.capsuleSha256 ||
          !/^[a-f0-9]{64}$/.test(actionDigest) || !/^[a-f0-9]{64}$/.test(capsuleSha256) ||
          !REPAIR_VERIFICATION_CHECKS.includes(checkId) ||
          payload.attempt !== repairVerification.attempt ||
          payload.workspaceRevision !== repairVerification.sourceRevision ||
          !allowedStatuses.includes(payload.status) ||
          (payload.evidenceDigest != null && !/^[a-f0-9]{64}$/.test(payload.evidenceDigest)) ||
          (['passed', 'failed'].includes(payload.status) && !/^[a-f0-9]{64}$/.test(payload.evidenceDigest ?? '')) ||
          (payload.artifactDigest != null && !/^[a-f0-9]{64}$/.test(payload.artifactDigest)) ||
          (payload.screenshotDigest != null && !/^[a-f0-9]{64}$/.test(payload.screenshotDigest)) ||
          (checkId === 'compiled_artifact_browser_run' && payload.status === 'passed' && !/^[a-f0-9]{64}$/.test(payload.screenshotDigest ?? '')) ||
          (checkId === 'project_build' && payload.status === 'passed' &&
            !/^[a-f0-9]{64}$/.test(payload.artifactDigest ?? '')) ||
          (checkId === 'compiled_artifact_browser_run' && payload.status === 'passed' &&
            (!/^[a-f0-9]{64}$/.test(payload.artifactDigest ?? '') ||
             repairVerification.checks.find(check => check.id === 'project_build')?.status !== 'passed' ||
             repairVerification.checks.find(check => check.id === 'project_build')?.artifactDigest !== payload.artifactDigest)) ||
          (checkId === 'independent_verifier' && payload.status === 'passed' &&
            (!/^[a-f0-9]{64}$/.test(payload.artifactDigest ?? '') ||
             repairVerification.checks.find(check => check.id === 'project_build')?.status !== 'passed' ||
             repairVerification.checks.find(check => check.id === 'compiled_artifact_browser_run')?.status !== 'passed' ||
             repairVerification.checks.find(check => check.id === 'project_build')?.artifactDigest !== payload.artifactDigest ||
             repairVerification.checks.find(check => check.id === 'compiled_artifact_browser_run')?.artifactDigest !== payload.artifactDigest ||
             !/^[a-f0-9]{64}$/.test(payload.verifierDigest ?? '') ||
             !/^[a-f0-9]{64}$/.test(payload.verifierResultDigest ?? '') ||
             typeof payload.verifierId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(payload.verifierId))) ||
          (payload.reason != null && (typeof payload.reason !== 'string' || !/^[A-Z0-9_.:-]{1,120}$/.test(payload.reason)))) {
        fail('MISSION_REPAIR_CHECK_EVIDENCE_INVALID');
      }
      const existing = repairVerification.checks.find(check => check.id === checkId);
      if (!existing || existing.status !== 'not_run') fail('MISSION_REPAIR_CHECK_ALREADY_RECORDED');
      const checks = repairVerification.checks.map(check => check.id === checkId ? Object.freeze({
        id: checkId, status: payload.status, attempt: payload.attempt,
        evidenceDigest: payload.evidenceDigest ?? null, artifactDigest: payload.artifactDigest ?? null,
        screenshotDigest: payload.screenshotDigest ?? null, verifierDigest: payload.verifierDigest ?? null, verifierResultDigest: payload.verifierResultDigest ?? null,
        reason: payload.reason ?? null, verifierId: payload.verifierId ?? null
      }) : check);
      repairVerification = Object.freeze({ ...repairVerification, checks: Object.freeze(checks) });
      break;
    }
    case 'mission.repair_verification_completed': {
      const actionDigest = requirePayloadString(payload, 'actionDigest', 64);
      const capsuleSha256 = requirePayloadString(payload, 'capsuleSha256', 64);
      const evidenceDigest = requirePayloadString(payload, 'evidenceDigest', 64);
      const status = payload.status;
      const checkStatuses = (repairVerification?.checks ?? []).map(check => check.status);
      const hasFailure = checkStatuses.includes('failed');
      const hasNotRun = checkStatuses.includes('not_run');
      const consistent = status === 'passed' ? checkStatuses.length === 3 && checkStatuses.every(value => value === 'passed')
        : status === 'failed' ? hasFailure
        : status === 'unknown' ? !hasFailure && (checkStatuses.includes('unknown') || (hasNotRun && checkStatuses.includes('passed')))
        : status === 'not_run' ? hasNotRun && !hasFailure && !checkStatuses.includes('unknown')
        : false;
      if (!repairVerification || repairVerification.status !== 'running' ||
          actionDigest !== repairVerification.actionDigest || capsuleSha256 !== repairVerification.capsuleSha256 ||
          !/^[a-f0-9]{64}$/.test(actionDigest) || !/^[a-f0-9]{64}$/.test(capsuleSha256) ||
          !/^[a-f0-9]{64}$/.test(evidenceDigest) || !consistent) {
        fail('MISSION_REPAIR_VERIFICATION_COMPLETION_INVALID');
      }
      let delivery = null;
      let deliveryDigest = null;
      let deliveryStatus = null;
      if (payload.delivery !== undefined) {
        const candidate = payload.delivery;
        const expectedChecks = repairVerification.checks.map(check => ({
          id: check.id, status: check.status,
          ...(check.evidenceDigest ? { evidenceDigest: check.evidenceDigest } : {}),
          ...(check.artifactDigest ? { artifactDigest: check.artifactDigest } : {}),
          ...(check.screenshotDigest ? { screenshotDigest: check.screenshotDigest } : {}),
          ...(check.verifierDigest ? { verifierDigest: check.verifierDigest } : {}),
          ...(check.verifierResultDigest ? { verifierResultDigest: check.verifierResultDigest } : {}),
          ...(check.reason ? { reason: check.reason } : {}),
          ...(check.verifierId ? { verifierId: check.verifierId } : {})
        }));
        const runnerStatus = candidate?.runnerEvidenceStatus;
        const runnerEvidence = candidate?.runnerEvidence;
        const hasRunnerPlanBinding = Array.isArray(candidate?.plannedRunnerTaskIds);
        const expectedRunnerTaskIds = [...new Set((current.compiledPlan?.tasks ?? [])
          .filter(task => typeof task?.capability?.id === 'string' && task.capability.id.startsWith('runner.'))
          .map(task => task.id).filter(taskId => typeof taskId === 'string' && taskId.trim()))].sort();
        const evidenceTaskIds = Array.isArray(runnerEvidence) ? runnerEvidence.map(item => item?.taskId) : [];
        const uniqueEvidenceTaskIds = new Set(evidenceTaskIds);
        const evidenceJobIds = Array.isArray(runnerEvidence) ? runnerEvidence.map(item => item?.runnerJobId) : [];
        const uniqueEvidenceJobIds = new Set(evidenceJobIds);
        const activitySequences = Array.isArray(runnerEvidence) ? runnerEvidence.map(item => item?.runnerActivitySeq) : [];
        const settlementSequences = Array.isArray(runnerEvidence) ? runnerEvidence.map(item => item?.taskSettlementSeq) : [];
        const runnerPlanBindingValid = !hasRunnerPlanBinding || (
          candidate.plannedRunnerTaskIds.length <= 64 &&
          candidate.plannedRunnerTaskIds.every(id => typeof id === 'string' && id.trim() && id.length <= 160) &&
          new Set(candidate.plannedRunnerTaskIds).size === candidate.plannedRunnerTaskIds.length &&
          canonicalJson(candidate.plannedRunnerTaskIds) === canonicalJson(expectedRunnerTaskIds) &&
          (!expectedRunnerTaskIds.length ||
            (typeof candidate.runId === 'string' && candidate.runId === current.lastAgentRun?.runId &&
             typeof candidate.attemptId === 'string' && candidate.attemptId === current.lastAgentRun?.attemptId) ||
            (runnerStatus === 'unknown' &&
             (!current.lastAgentRun?.runId || !current.lastAgentRun?.attemptId) &&
             (candidate.runId == null || candidate.runId === current.lastAgentRun?.runId) &&
             (candidate.attemptId == null || candidate.attemptId === current.lastAgentRun?.attemptId))) &&
          (runnerStatus !== 'not_run' || expectedRunnerTaskIds.length === 0) &&
          (runnerStatus !== 'verified' ||
            (Array.isArray(runnerEvidence) && runnerEvidence.length === expectedRunnerTaskIds.length &&
             uniqueEvidenceTaskIds.size === runnerEvidence.length &&
             uniqueEvidenceJobIds.size === runnerEvidence.length &&
             new Set(activitySequences).size === runnerEvidence.length &&
             new Set(settlementSequences).size === runnerEvidence.length &&
             expectedRunnerTaskIds.every(taskId => uniqueEvidenceTaskIds.has(taskId)))));
        const expectedDeliveryStatus = status === 'failed' || runnerStatus === 'failed' ? 'failed'
          : runnerStatus === 'unknown' || (hasRunnerPlanBinding && expectedRunnerTaskIds.length && runnerStatus !== 'verified')
            ? 'unknown' : status;
        const digestMatches = isRecord(candidate) &&
          /^[a-f0-9]{64}$/.test(payload.deliveryDigest ?? '') &&
          createHash('sha256').update(canonicalJson(candidate)).digest('hex') === payload.deliveryDigest;
        const runnerEvidenceValid = ['verified', 'not_run', 'unknown', 'failed'].includes(runnerStatus) &&
          Array.isArray(runnerEvidence) && runnerEvidence.length <= 64 &&
          runnerPlanBindingValid &&
          (runnerStatus !== 'not_run' || runnerEvidence.length === 0) &&
          (runnerStatus !== 'verified' || (runnerEvidence.length > 0 && runnerEvidence.every(item =>
            isRecord(item) && item.evidenceSchema === 'nyaninja/runner-mission-evidence/v1' &&
            /^runner_ev_[a-f0-9]{64}$/.test(item.evidenceId ?? '') &&
            typeof item.taskId === 'string' && item.taskId.trim() &&
            (!hasRunnerPlanBinding || candidate.plannedRunnerTaskIds.includes(item.taskId)) &&
            item.planDigest === (current.planDigest ?? null) &&
            typeof item.claimId === 'string' && item.claimId.trim() &&
            /^[a-f0-9]{32}$/.test(item.runnerJobId ?? '') &&
            Number.isSafeInteger(item.runnerActivitySeq) && item.runnerActivitySeq > 0 &&
            Number.isSafeInteger(item.taskSettlementSeq) && item.taskSettlementSeq > item.runnerActivitySeq &&
            item.missionFence?.missionId === event.missionId &&
            item.missionFence?.runId === item.runId &&
            typeof item.missionFence?.attemptId === 'string' && item.missionFence.attemptId.trim() &&
            (!hasRunnerPlanBinding || (item.runId === candidate.runId && item.missionFence.attemptId === candidate.attemptId)) &&
            Number.isSafeInteger(item.missionFence?.generation) && item.missionFence.generation > 0 &&
            /^[a-f0-9]{40,64}$/i.test(item.sourceCommitSha ?? '') &&
            /^[a-f0-9]{64}$/.test(item.payloadDigest ?? '') &&
            /^[a-f0-9]{64}$/.test(item.resultDigest ?? '') &&
            /^[a-f0-9]{64}$/.test(item.receiptDigest ?? '') &&
            /^[a-f0-9]{64}$/.test(item.artifactDigest ?? '') &&
            typeof item.verifierId === 'string' && item.verifierId.trim() &&
            typeof item.attestationRequired === 'boolean' &&
            /^[a-f0-9]{64}$/.test(item.evaluatorSha256 ?? '') &&
            /^[a-f0-9]{64}$/.test(item.verifierEvidenceDigest ?? '') &&
            (item.attestationRequired !== true || [item.verifierProfileDigest, item.implementationSha256,
              item.environmentSha256, item.challengeDigest, item.attestationDigest].every(value => /^[a-f0-9]{64}$/.test(value ?? ''))))));
        if (!digestMatches || candidate.schema !== 'nyaninja/mission-delivery-evidence/v1' ||
            candidate.projectId !== event.projectId || candidate.missionId !== event.missionId ||
            candidate.actionDigest !== actionDigest || candidate.capsuleSha256 !== capsuleSha256 ||
            candidate.sourceRevision !== repairVerification.sourceRevision ||
            candidate.snapshotDigest !== repairVerification.snapshotDigest ||
            candidate.attempt !== repairVerification.attempt ||
            candidate.planDigest !== (current.planDigest ?? null) ||
            !runnerEvidenceValid || candidate.status !== expectedDeliveryStatus ||
            payload.deliverySchema !== candidate.schema || payload.deliveryStatus !== candidate.status ||
            payload.deliveryDigest !== evidenceDigest ||
            canonicalJson(candidate.checks) !== canonicalJson(expectedChecks) ||
            (candidate.status === 'passed' && status !== 'passed')) {
          fail('MISSION_REPAIR_DELIVERY_PROJECTION_INVALID');
        }
        delivery = Object.freeze({
          ...candidate,
          ...(Array.isArray(candidate.plannedRunnerTaskIds)
            ? { plannedRunnerTaskIds: Object.freeze([...candidate.plannedRunnerTaskIds]) } : {}),
          checks: Object.freeze(candidate.checks.map(check => Object.freeze({ ...check }))),
          runnerEvidence: Object.freeze(candidate.runnerEvidence.map(item => Object.freeze({
            ...item, missionFence: item.missionFence ? Object.freeze({ ...item.missionFence }) : null
          })))
        });
        deliveryDigest = payload.deliveryDigest;
        deliveryStatus = candidate.status;
      } else if (payload.deliverySchema !== undefined || payload.deliveryDigest !== undefined || payload.deliveryStatus !== undefined) {
        fail('MISSION_REPAIR_DELIVERY_PROJECTION_INVALID');
      }
      repairVerification = Object.freeze({
        ...repairVerification, status, completedAt: event.occurredAt, finalEvidenceDigest: evidenceDigest,
        delivery, deliveryDigest, deliveryStatus
      });
      break;
    }
    case 'mission.repair_capsule_recorded': {
      if (!lastAgentRun || lastAgentRun.status !== 'running' || lastAgentRun.runId !== event.causationId ||
          lastAgentRun.attemptId !== payload.attemptId) fail('MISSION_REPAIR_RUN_MISMATCH');
      const capsuleSha256 = requirePayloadString(payload, 'capsuleSha256', 64);
      const baselineSha256 = requirePayloadString(payload, 'baselineSha256', 64);
      const evaluatorSha256 = requirePayloadString(payload, 'evaluatorSha256', 64);
      if (!/^[a-f0-9]{64}$/.test(capsuleSha256) || !/^[a-f0-9]{64}$/.test(baselineSha256) ||
          !/^[a-f0-9]{64}$/.test(evaluatorSha256) ||
          !Number.isSafeInteger(payload.workspaceRevision) || payload.workspaceRevision < 0 ||
          !['pending_review', 'blocked', 'no_candidate'].includes(payload.reviewStatus) ||
          typeof payload.evaluatorId !== 'string' || !payload.evaluatorId.trim() || payload.evaluatorId.length > 120 ||
          typeof payload.verification !== 'string' || payload.verification.length > 120) {
        fail('MISSION_REPAIR_CAPSULE_PAYLOAD_INVALID');
      }
      if (payload.episodeSha256 != null && !/^[a-f0-9]{64}$/.test(payload.episodeSha256)) {
        fail('MISSION_REPAIR_EPISODE_DIGEST_INVALID');
      }
      break;
    }
    case 'mission.experiment_proposed': {
      const proposalReceiptHash = requirePayloadString(payload, 'proposalReceiptHash', 64);
      const contractDigest = requirePayloadString(payload, 'contractDigest', 64);
      const productGenomeDigest = requirePayloadString(payload, 'productGenomeDigest', 64);
      const eventPlanDigest = requirePayloadString(payload, 'planDigest', 64);
      requirePayloadString(payload, 'runId', 160);
      requirePayloadString(payload, 'attemptId', 160);
      if (!/^[a-f0-9]{64}$/.test(proposalReceiptHash) ||
          !/^[a-f0-9]{64}$/.test(contractDigest) ||
          !/^[a-f0-9]{64}$/.test(productGenomeDigest) ||
          !/^[a-f0-9]{64}$/.test(eventPlanDigest) ||
          eventPlanDigest !== planDigest ||
          !Number.isSafeInteger(payload.generation) || payload.generation < 1 ||
          !Number.isSafeInteger(payload.stepCount) || payload.stepCount < 1 || payload.stepCount > 64 ||
          payload.executionStatus !== 'not_run' ||
          Object.keys(payload).some(key => ![
            'proposalReceiptHash', 'contractDigest', 'productGenomeDigest', 'planDigest',
            'runId', 'attemptId', 'generation', 'stepCount', 'executionStatus'
          ].includes(key))) {
        fail('MISSION_EXPERIMENT_PROPOSAL_INVALID');
      }
      break;
    }
    case 'mission.checkpoint_saved':
      if (!ACTIVE.has(state) && state !== 'paused') fail('MISSION_TRANSITION_DENIED');
      checkpointId = requirePayloadString(payload, 'checkpointId', 256);
      break;
    case 'mission.accepted':
      fail('MISSION_ALREADY_EXISTS');
    default:
      fail('MISSION_EVENT_UNSUPPORTED');
  }

  return Object.freeze({
    ...current,
    state,
    version: current.version + 1,
    lastSeq: event.seq,
    updatedAt: event.occurredAt,
    messageCount,
    agentMessageCount,
    lastAgentMessage,
    responseCount,
    agentRunCount,
    lastAgentRun,
    lastRepairApplication,
    repairVerification,
    checkpointId,
    pendingApproval,
    compiledPlan,
    planDigest,
    capabilityProfileDigest,
    botProfileDigest,
    missionExecutionBindingDigest,
    requirementContract,
    resumeState,
    waitingReason,
    lastEventType: event.type
  });
}

export function isMissionTerminal(state) {
  return TERMINAL.has(state);
}
