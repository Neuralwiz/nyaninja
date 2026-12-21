import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const CLOSED_LOOP_DECISION_SCHEMA = 'nyaninja/closed-loop-decision/v1';

const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const text = (value, max = 120) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function twinStatus(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const twin = [...rows].reverse().find(row => row?.name === 'mission.twin_evaluated');
  if (!twin) return { status: 'not_run', eligible: false };
  const supported = twin.output?.status === 'candidate_supported_on_holdout' && twin.status === 'completed';
  return {
    status: supported ? 'candidate_supported_on_holdout' : 'inconclusive',
    eligible: false,
    receiptId: twin.id ?? null
  };
}

const RESULT_DIGEST = /^[a-f0-9]{64}$/;

function independentVerification(row) {
  if (row?.kind === 'verification') {
    const status = row.status === 'passed' || row.output?.status === 'passed' ? 'passed'
      : row.status === 'failed' || row.output?.status === 'failed' ? 'failed'
      : null;
    if (!status) return null;
    return { key: 'verification:' + (row.id ?? row.hash ?? status), status, receiptId: row.id ?? null };
  }
  if (row?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(row.name)) return null;
  const taskId = typeof row.input?.taskId === 'string' ? row.input.taskId.trim() : '';
  const status = row.output?.verification;
  if (!taskId || !RESULT_DIGEST.test(row.output?.resultDigest || '') || !['passed', 'failed', 'not_run'].includes(status)) return null;
  return { key: 'task:' + taskId, status, receiptId: row.id ?? null };
}

function verifierStatus(receipts) {
  const latest = new Map();
  for (const row of Array.isArray(receipts) ? receipts : []) {
    const item = independentVerification(row);
    if (item) latest.set(item.key, item);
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
  else if (category === 'transient_failure' && diagnosis?.safeToRetry === true) {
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
      equivalentMutationAllowed: false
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
    decision.execute.retryAllowed
      ? 'A bounded retry is allowed only after the stated recovery condition.'
      : 'Do not retry the failed operation from this decision.',
    decision.execute.nextAction === 'reconcile'
      ? 'The prior effect is unknown. Reconcile that exact operation with read-only evidence before any new mutation.'
      : decision.plan.selectedTool
        ? 'Highest-ranked registered alternative: ' + decision.plan.selectedTool + '. Normal authorization still applies.'
        : 'No equivalent registered alternative was selected.',
    'Experiment: ' + decision.experiment.status + '. Verification: ' + decision.verify.status + '. Learning: ' + decision.learn.status + '.',
    'A tool receipt is not goal success. Missing verification stays not_run.'
  ];
  return lines.join('\n');
}
