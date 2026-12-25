import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const MISSION_OUTCOME_VERIFICATION_SCHEMA = 'nyaninja/mission-outcome-verification/v1';
const RESULT_DIGEST = /^[a-f0-9]{64}$/;
const EXECUTION_DONE = new Set(['completed', 'completed_with_caveat']);
const CHAIN_FAILED = new Set(['failed', 'incomplete', 'mismatch', 'broken']);

function digestOrNull(value) {
  return RESULT_DIGEST.test(value ?? '') ? value : null;
}

function clipId(value, max = 128) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function independentVerification(entry) {
  if (entry?.kind === 'verification') {
    const statuses = [entry.status, entry.output?.status].filter(value => value != null);
    const status = statuses.includes('failed') ? 'failed'
      : statuses.length && statuses.every(value => value === 'passed') ? 'passed' : 'not_run';
    const resultDigest = digestOrNull(entry.output?.resultDigest);
    return {
      key: 'verification:' + (entry.id ?? entry.hash ?? status),
      kind: 'verification',
      status,
      resultDigest,
      receiptId: entry.id ?? null,
      projectId: clipId(entry.projectId, 120),
      missionId: clipId(entry.missionId),
      planDigest: digestOrNull(entry.input?.planDigest ?? entry.output?.planDigest),
      revision: clipId(entry.output?.commitSha ?? entry.input?.revision, 64)
    };
  }
  if (entry?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(entry.name)) return null;
  const taskId = typeof entry.input?.taskId === 'string' ? entry.input.taskId.trim() : '';
  const settled = entry.status == null || entry.status === 'completed' ||
    (entry.name === 'mission.task_reverified' && entry.status === 'running');
  const status = entry.output?.verification === 'failed' || entry.status === 'failed' ? 'failed'
    : entry.output?.verification === 'passed' && settled ? 'passed' : 'not_run';
  const resultDigest = digestOrNull(entry.output?.resultDigest);
  if (!taskId) return { key: 'unbound', kind: 'task', status: 'not_run', resultDigest: null, receiptId: null };
  const scope = [entry.projectId, entry.missionId, entry.input?.planDigest, taskId];
  return {
    key: 'task:' + JSON.stringify(scope),
    kind: 'task',
    taskId,
    status,
    resultDigest,
    receiptId: entry.id ?? null,
    projectId: clipId(entry.projectId, 120),
    missionId: clipId(entry.missionId),
    planDigest: digestOrNull(entry.input?.planDigest),
    revision: clipId(entry.output?.commitSha ?? entry.input?.revision, 64)
  };
}

function collectIndependentVerifications(entries) {
  const latest = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = independentVerification(entry);
    if (!item) continue;
    if (item.key.startsWith('task:')) latest.delete(item.key);
    latest.set(item.key.startsWith('task:') ? item.key : Symbol(), item);
  }
  return [...latest.values()];
}

export function latestIndependentVerification(entries) {
  const rows = collectIndependentVerifications(entries);
  if (rows.some(row => row.status === 'failed')) {
    return { status: 'failed', resultDigest: null, receiptId: rows.find(row => row.status === 'failed')?.receiptId ?? null, tasks: rows };
  }
  const passed = rows.filter(row => row.status === 'passed' && RESULT_DIGEST.test(row.resultDigest ?? ''));
  if (rows.length && passed.length === rows.length) {
    const digests = [...new Set(passed.map(row => row.resultDigest))];
    return {
      status: 'passed',
      resultDigest: digests.length === 1 ? digests[0] : null,
      resultDigests: digests,
      receiptId: rows.at(-1).receiptId,
      tasks: rows
    };
  }
  return { status: 'not_run', resultDigest: null, receiptId: null, tasks: rows };
}

function toolEvidence(entries) {
  const tools = (Array.isArray(entries) ? entries : []).filter(entry => entry?.kind === 'tool');
  const categories = tools.map(classifyToolOutcome);
  return {
    toolReceiptCount: tools.length,
    successfulTools: categories.filter(category => category === 'success').length,
    unknownTools: categories.filter(category => category === 'unknown' || category === 'partial').length,
    failedTools: categories.filter(category => category === 'failure').length,
    blockedTools: categories.filter(category => category === 'blocked').length,
    partialTools: categories.filter(category => category === 'partial').length
  };
}

/**
 * Find the digest of the delivered result. A verifier digest is never used as
 * a substitute for a missing delivered-result digest.
 */
export function findDeliveredResultDigest(receipts, explicit = null) {
  if (RESULT_DIGEST.test(explicit ?? '')) return explicit;
  const rows = Array.isArray(receipts) ? receipts : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (!entry || entry.kind === 'verification') continue;
    const output = entry.output && typeof entry.output === 'object' ? entry.output : {};
    const candidate = digestOrNull(output.deliveryDigest) ?? digestOrNull(output.deliveredResultDigest);
    if (candidate) return candidate;
    if (entry.kind === 'tool' && entry.name === 'project_build' &&
        ['ok', 'passed', 'completed'].includes(entry.status) &&
        digestOrNull(output.artifactDigest) &&
        (output.status == null || ['ok', 'passed', 'completed', 'commands_passed'].includes(output.status))) {
      return output.artifactDigest;
    }
    if (entry.kind === 'tool' && entry.status === 'ok' && output.status === 'candidate_stored' &&
        digestOrNull(output.chatAsset?.sha256 ?? output.sha256)) {
      return output.chatAsset?.sha256 ?? output.sha256;
    }
  }
  // A single shared task result digest can identify the delivered result.
  // Distinct task digests are not collapsed into the last verifier digest.
  const taskDigests = [...new Set(rows.flatMap(entry => {
    if (entry?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(entry.name)) return [];
    if (entry.output?.verification !== 'passed') return [];
    const digest = digestOrNull(entry.output?.resultDigest);
    return digest ? [digest] : [];
  }))];
  return taskDigests.length === 1 ? taskDigests[0] : null;
}

function scopeConflicts(rows, { projectId, missionId, planDigest, revision } = {}) {
  const conflicts = [];
  for (const row of rows) {
    if (projectId && row.projectId && row.projectId !== projectId) conflicts.push('project');
    if (missionId && row.missionId && row.missionId !== missionId) conflicts.push('mission');
    if (planDigest && row.planDigest && row.planDigest !== planDigest) conflicts.push('plan');
    if (revision && row.revision && row.revision !== revision) conflicts.push('revision');
  }
  return [...new Set(conflicts)];
}

/**
 * Bind execution completion to independent verification.
 * Task verification is not whole-delivery verification. A finished model turn,
 * a successful tool call, or a verified replay hash chain is not outcome proof.
 */
export function composeMissionOutcomeVerification({
  receipts = [],
  executionStatus = null,
  goal = null,
  resultDigest = null,
  chainIntegrity = null,
  projectId = null,
  missionId = null,
  planDigest = null,
  revision = null
} = {}) {
  const verification = latestIndependentVerification(receipts);
  const evidence = toolEvidence(receipts);
  const deliveredDigest = findDeliveredResultDigest(receipts, resultDigest);
  const taskRows = (verification.tasks ?? []).filter(row => row.kind === 'task');
  const executionCompleted = EXECUTION_DONE.has(executionStatus);
  const chainFailed = CHAIN_FAILED.has(String(chainIntegrity ?? '').toLowerCase());
  const conflicts = scopeConflicts(verification.tasks ?? [], { projectId, missionId, planDigest, revision });
  const taskVerification = verification.status;
  const deliveryBound = Boolean(deliveredDigest) &&
    verification.status === 'passed' &&
    (taskRows.length
      ? taskRows.every(row => row.resultDigest === deliveredDigest)
      : verification.resultDigest === deliveredDigest);

  let outcomeVerification = 'not_run';
  if (chainFailed || conflicts.length) outcomeVerification = chainFailed ? 'failed' : 'not_run';
  else if (verification.status === 'failed') outcomeVerification = 'failed';
  else if (deliveryBound && executionCompleted) {
    outcomeVerification = 'passed';
  }

  const goalDigest = typeof goal === 'string' && goal.trim()
    ? createHash('sha256').update(goal.trim()).digest('hex')
    : null;
  const scope = {
    projectId: clipId(projectId, 120),
    missionId: clipId(missionId),
    planDigest: digestOrNull(planDigest),
    revision: clipId(revision, 64)
  };
  return Object.freeze({
    schema: MISSION_OUTCOME_VERIFICATION_SCHEMA,
    goalDigest,
    scope,
    executionStatus: typeof executionStatus === 'string' ? executionStatus : null,
    executionCompleted,
    observedReality: evidence,
    resultDigest: deliveredDigest,
    deliveredResultDigest: deliveredDigest,
    verifierResultDigest: verification.resultDigest,
    taskVerification,
    independentVerification: verification.status,
    independentReceiptId: verification.receiptId,
    outcomeVerification,
    recoveryNeeded: outcomeVerification !== 'passed' && (
      executionCompleted || evidence.unknownTools > 0 || evidence.blockedTools > 0 ||
      evidence.partialTools > 0 || verification.status === 'failed' || chainFailed
    ),
    chainIntegrity: typeof chainIntegrity === 'string' ? chainIntegrity : null,
    scopeConflicts: conflicts,
    modelCompletionIsNotOutcomeVerification: true,
    replayIntegrityIsNotOutcomeVerification: true,
    taskVerificationIsNotDeliveryVerification: true,
    evidenceDigest: createHash('sha256').update(canonicalJson({
      executionStatus,
      verification: verification.status,
      deliveredDigest,
      evidence,
      goalDigest,
      scope,
      chainIntegrity: typeof chainIntegrity === 'string' ? chainIntegrity : null,
      taskVerification
    })).digest('hex')
  });
}

/**
 * Owner-facing delivery status. Mission reducer states stay unchanged.
 * Substantial engineering without passed independent verification is
 * completed_unverified, never a verified success.
 */
export function composeMissionDeliveryStatus({
  executionStatus = null,
  outcomeVerification = null,
  substantialEngineering = false
} = {}) {
  if (executionStatus === 'cancelled') return 'cancelled';
  if (executionStatus === 'failed') return 'failed';
  if (['awaiting_approval', 'awaiting_input', 'blocked'].includes(executionStatus)) return executionStatus;
  if (!EXECUTION_DONE.has(executionStatus)) {
    return typeof executionStatus === 'string' ? executionStatus : null;
  }
  if (outcomeVerification === 'passed') return 'verified';
  if (outcomeVerification === 'failed') return 'verification_failed';
  if (substantialEngineering) return 'completed_unverified';
  return executionStatus;
}
