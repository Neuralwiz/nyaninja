/**
 * Observation-only evaluation over Mission receipts and events.
 * Distinguishes claims, attempted actions, observations and independent
 * verification. A finished model turn is never a pass.
 */
import { createHash } from 'node:crypto';
import { MISSION_OUTCOME_VERIFICATION_SCHEMA, composeMissionOutcomeVerification } from './mission-outcome-verification.mjs';
import { projectEngineeringMissionMetrics } from './engineering-mission-metrics.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

export const COWORKER_EVALUATION_SCHEMA = 'nyaninja/coworker-evaluation/v1';

const DIMENSIONS = Object.freeze([
  'understanding', 'independence', 'research', 'planning', 'toolSelection',
  'execution', 'recovery', 'verification', 'quality', 'efficiency',
  'continuity', 'communication'
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function statusOrNotRun(value) {
  return ['passed', 'failed', 'unknown', 'not_run', 'needs_human', 'observed'].includes(value) ? value : 'not_run';
}

function claimStatements(answer) {
  const text = String(answer ?? '');
  if (!text.trim()) return [];
  return text.split(/(?<=[.!?])\s+/).map(item => item.trim()).filter(Boolean).slice(0, 24);
}

/**
 * Build a structured evaluation record. Weighted scores are omitted unless
 * the caller supplies an explicit weighting object.
 */
export function composeCoworkerEvaluation({
  missionId = null,
  taskId = null,
  projectId = null,
  environment = null,
  operatingMode = 'coworker',
  goal = null,
  answer = null,
  receipts = [],
  events = [],
  executionStatus = null,
  costUsd = null,
  durationMs = null,
  humanInterventions = 0,
  weighting = null,
  resultDigest = null,
  planDigest = null,
  revision = null,
  chainIntegrity = null,
  requiredTaskIds = null,
  committedDelivery = false,
  planLineage = [],
  outcomeSnapshot = null
} = {}) {
  const toolReceipts = (Array.isArray(receipts) ? receipts : []).filter(receipt => receipt?.kind === 'tool' || typeof receipt?.name === 'string');
  const actions = toolReceipts.map(receipt => Object.freeze({
    name: receipt.name ?? null,
    status: receipt.status ?? null,
    outcome: classifyToolOutcome(receipt)
  }));
  const observations = toolReceipts
    .filter(receipt => classifyToolOutcome(receipt) === 'success')
    .map(receipt => Object.freeze({
      name: receipt.name ?? null,
      receiptId: receipt.id ?? null,
      status: 'observed'
    }));
  const outcome = outcomeSnapshot?.schema === MISSION_OUTCOME_VERIFICATION_SCHEMA ? outcomeSnapshot : composeMissionOutcomeVerification({
    receipts, executionStatus, goal, projectId, missionId,
    planDigest, revision, chainIntegrity, requiredTaskIds, committedDelivery, planLineage,
    resultDigest
  });
  const metrics = projectEngineeringMissionMetrics({
    receipts, events, status: executionStatus, costUsd,
    independentVerification: outcome.outcomeVerification
  });
  const claims = claimStatements(answer);
  const verified = outcome.outcomeVerification;
  const dimensions = {
    understanding: statusOrNotRun(goal ? 'observed' : 'not_run'),
    independence: humanInterventions > 0 ? 'needs_human' : (actions.length ? 'observed' : 'not_run'),
    research: actions.some(item => /search_web|web_read|github_inspect/.test(item.name ?? '')) ? 'observed' : 'not_run',
    planning: (Array.isArray(events) ? events : []).some(event => event?.type === 'mission.plan_committed' || event?.payload?.toolName === 'update_plan')
      || actions.some(item => item.name === 'update_plan') ? 'observed' : 'not_run',
    toolSelection: actions.length ? 'observed' : 'not_run',
    execution: outcome.executionCompleted ? 'observed' : (executionStatus ? 'unknown' : 'not_run'),
    recovery: metrics.repeatedIdenticalFailures > 0 ? 'failed' : (metrics.resumeCount > 0 || metrics.stallCount > 0 ? 'observed' : 'not_run'),
    verification: verified === 'passed' ? 'passed' : verified === 'failed' ? 'failed' : 'not_run',
    quality: verified === 'passed' ? 'passed' : 'not_run',
    efficiency: Number.isFinite(costUsd) || Number.isFinite(durationMs) ? 'observed' : 'not_run',
    continuity: metrics.resumeCount > 0 ? 'observed' : 'not_run',
    communication: claims.length ? 'observed' : 'not_run'
  };

  let weightedScore = null;
  if (isRecord(weighting)) {
    const entries = DIMENSIONS.filter(name => Number.isFinite(weighting[name]));
    if (entries.length) {
      const totalWeight = entries.reduce((sum, name) => sum + weighting[name], 0);
      const earned = entries.reduce((sum, name) => {
        const value = dimensions[name];
        const points = value === 'passed' ? 1 : value === 'observed' ? 0.5 : 0;
        return sum + points * weighting[name];
      }, 0);
      weightedScore = totalWeight > 0 ? Number((earned / totalWeight).toFixed(4)) : null;
    }
  }

  const record = {
    schema: COWORKER_EVALUATION_SCHEMA,
    authority: 'observation_only',
    missionId,
    taskId,
    projectId,
    environment,
    operatingMode,
    initialState: { goalDigest: outcome.goalDigest },
    claims: Object.freeze(claims),
    actions: Object.freeze(actions),
    observations: Object.freeze(observations),
    verifiedResults: Object.freeze({
      independentVerification: outcome.outcomeVerification,
      outcomeVerification: outcome.outcomeVerification,
      resultDigest: outcome.resultDigest,
      modelCompletionIsNotOutcomeVerification: true
    }),
    dimensions: Object.freeze(dimensions),
    weightedScore,
    weightingUsed: weightedScore == null ? null : weighting,
    costUsd: Number.isFinite(costUsd) ? costUsd : metrics.costUsd,
    durationMs: Number.isFinite(durationMs) ? durationMs : metrics.durationMs,
    humanInterventions: Number.isSafeInteger(humanInterventions) ? humanInterventions : 0,
    failedAttempts: metrics.failedTools,
    recovery: Object.freeze({
      repeatedIdenticalFailures: metrics.repeatedIdenticalFailures,
      resumeCount: metrics.resumeCount,
      stallCount: metrics.stallCount
    }),
    selfCertificationRejected: verified !== 'passed',
    metrics
  };
  record.digest = createHash('sha256').update(JSON.stringify({ ...record, digest: undefined, metrics: undefined })).digest('hex');
  return Object.freeze(record);
}

export function compactCoworkerEvaluation(evaluation) {
  if (!isRecord(evaluation) || evaluation.schema !== COWORKER_EVALUATION_SCHEMA) return null;
  const failure = classifyCoworkerFailure(evaluation);
  return Object.freeze({
    schema: 'nyaninja/coworker-evaluation-compact/v1',
    digest: typeof evaluation.digest === 'string' ? evaluation.digest : null,
    operatingMode: typeof evaluation.operatingMode === 'string' ? evaluation.operatingMode : null,
    outcomeVerification: evaluation.verifiedResults?.outcomeVerification ?? 'not_run',
    failureClass: failure.class,
    receiptCount: Array.isArray(evaluation.actions) ? evaluation.actions.length : 0,
    selfCertificationRejected: evaluation.selfCertificationRejected === true
  });
}

export function previousFailureClass(events) {
  const rows = Array.isArray(events) ? events : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const payload = rows[index]?.payload;
    if (rows[index]?.type !== 'mission.assistant_response' || !isRecord(payload)) continue;
    return typeof payload.failureClass === 'string' ? payload.failureClass : null;
  }
  return null;
}

export function previousStrategyNote(events) {
  if (previousFailureClass(events) === 'strategy_stagnation') {
    return 'PREVIOUS TURN EVALUATION (observation, not permission): identical failed actions were repeated. Change strategy before retrying the same call. A finished turn is not independent verification.';
  }
  return null;
}

export function classifyCoworkerFailure(evaluation) {
  if (!isRecord(evaluation) || evaluation.schema !== COWORKER_EVALUATION_SCHEMA) {
    return Object.freeze({ class: 'unknown', retainImprovement: false });
  }
  if (evaluation.verifiedResults.outcomeVerification === 'passed') {
    return Object.freeze({ class: 'none', retainImprovement: false });
  }
  if (evaluation.recovery.repeatedIdenticalFailures > 0) {
    return Object.freeze({
      class: 'strategy_stagnation',
      hypothesis: 'Identical failed actions were repeated without a materially different recovery.',
      smallestIntervention: 'change_strategy_after_identical_failure',
      retainImprovement: false
    });
  }
  if (evaluation.dimensions.verification !== 'passed') {
    return Object.freeze({
      class: 'unverified_outcome',
      hypothesis: 'Execution finished or was described without independent verification.',
      smallestIntervention: 'bind_independent_verifier',
      retainImprovement: false
    });
  }
  return Object.freeze({ class: 'unknown', retainImprovement: false });
}
