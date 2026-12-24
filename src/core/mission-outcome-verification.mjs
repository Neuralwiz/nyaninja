import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const MISSION_OUTCOME_VERIFICATION_SCHEMA = 'nyaninja/mission-outcome-verification/v1';
const RESULT_DIGEST = /^[a-f0-9]{64}$/;
const EXECUTION_DONE = new Set(['completed', 'completed_with_caveat']);

function independentVerification(entry) {
  if (entry?.kind === 'verification') {
    const statuses = [entry.status, entry.output?.status].filter(value => value != null);
    const status = statuses.includes('failed') ? 'failed'
      : statuses.length && statuses.every(value => value === 'passed') ? 'passed' : 'not_run';
    const resultDigest = RESULT_DIGEST.test(entry.output?.resultDigest ?? '') ? entry.output.resultDigest : null;
    return { key: 'verification:' + (entry.id ?? entry.hash ?? status), status, resultDigest, receiptId: entry.id ?? null };
  }
  if (entry?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(entry.name)) return null;
  const taskId = typeof entry.input?.taskId === 'string' ? entry.input.taskId.trim() : '';
  // Older runtimes marked task_reverified as running, including its final verdict.
  const settled = entry.status == null || entry.status === 'completed' ||
    (entry.name === 'mission.task_reverified' && entry.status === 'running');
  const status = entry.output?.verification === 'failed' || entry.status === 'failed' ? 'failed'
    : entry.output?.verification === 'passed' && settled ? 'passed' : 'not_run';
  const resultDigest = entry.output?.resultDigest;
  if (!taskId) return { key: 'unbound', status: 'not_run', resultDigest: null, receiptId: null };
  const scope = [entry.projectId, entry.missionId, entry.input?.planDigest, taskId];
  return { key: 'task:' + JSON.stringify(scope), status, resultDigest, receiptId: entry.id ?? null };
}

export function latestIndependentVerification(entries) {
  const latest = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = independentVerification(entry);
    if (item) {
      // Only a named task can be reverified. Standalone receipts may
      // reuse local IDs in different runs and must not hide a failure.
      if (item.key.startsWith('task:')) latest.delete(item.key);
      latest.set(item.key.startsWith('task:') ? item.key : Symbol(), item);
    }
  }
  const rows = [...latest.values()];
  if (rows.some(row => row.status === 'failed')) {
    return { status: 'failed', resultDigest: null, receiptId: rows.find(row => row.status === 'failed')?.receiptId ?? null };
  }
  if (rows.length && rows.every(row => row.status === 'passed' && RESULT_DIGEST.test(row.resultDigest ?? ''))) {
    return { status: 'passed', resultDigest: rows.at(-1).resultDigest, receiptId: rows.at(-1).receiptId };
  }
  return { status: 'not_run', resultDigest: null, receiptId: null };
}

function toolEvidence(entries) {
  const tools = (Array.isArray(entries) ? entries : []).filter(entry => entry?.kind === 'tool');
  const categories = tools.map(classifyToolOutcome);
  return {
    toolReceiptCount: tools.length,
    successfulTools: categories.filter(category => category === 'success').length,
    unknownTools: categories.filter(category => category === 'unknown').length,
    failedTools: categories.filter(category => category === 'failure').length
  };
}

/**
 * Bind execution completion to independent verification.
 * A finished model turn, a successful tool call, or a verified replay hash
 * chain is not outcome proof.
 */
export function composeMissionOutcomeVerification({
  receipts = [],
  executionStatus = null,
  goal = null,
  resultDigest = null,
  chainIntegrity = null
} = {}) {
  const verification = latestIndependentVerification(receipts);
  const evidence = toolEvidence(receipts);
  const digest = RESULT_DIGEST.test(resultDigest ?? '') ? resultDigest
    : RESULT_DIGEST.test(verification.resultDigest ?? '') ? verification.resultDigest
    : null;
  const executionCompleted = EXECUTION_DONE.has(executionStatus);
  let outcomeVerification = 'not_run';
  if (verification.status === 'failed') outcomeVerification = 'failed';
  else if (verification.status === 'passed' && digest &&
      (resultDigest == null || resultDigest === verification.resultDigest)) outcomeVerification = 'passed';
  const goalDigest = typeof goal === 'string' && goal.trim()
    ? createHash('sha256').update(goal.trim()).digest('hex')
    : null;
  return Object.freeze({
    schema: MISSION_OUTCOME_VERIFICATION_SCHEMA,
    goalDigest,
    executionStatus: typeof executionStatus === 'string' ? executionStatus : null,
    executionCompleted,
    observedReality: evidence,
    resultDigest: digest,
    independentVerification: verification.status,
    independentReceiptId: verification.receiptId,
    outcomeVerification,
    recoveryNeeded: outcomeVerification !== 'passed' && (executionCompleted || evidence.unknownTools > 0 || verification.status === 'failed'),
    chainIntegrity: typeof chainIntegrity === 'string' ? chainIntegrity : null,
    modelCompletionIsNotOutcomeVerification: true,
    replayIntegrityIsNotOutcomeVerification: true,
    evidenceDigest: createHash('sha256').update(canonicalJson({
      executionStatus, verification: verification.status, digest, evidence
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
