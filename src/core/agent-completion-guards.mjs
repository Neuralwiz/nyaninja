/**
 * Completion-guard decisions for the existing Operator. These helpers do not
 * execute tools, grant permission or replace finishGuard/evidenceCompletion.
 */

export function finishGuardDecision({
  nudge,
  lastGuard = null,
  toolsAfterGuard = []
} = {}) {
  if (!nudge || typeof nudge.message !== 'string' || !nudge.message.trim()) {
    return Object.freeze({ action: 'none' });
  }
  const reason = String(nudge.reason || 'FINISH_GUARD').slice(0, 80);
  const classificationGuard = /^SOURCE_(?:INCOMPLETE|NOT_READ|HASH_CONFLICT)$/.test(reason);
  const repeatedWithoutEvidence = Boolean(
    !classificationGuard &&
    lastGuard &&
    lastGuard.output?.reason === reason &&
    toolsAfterGuard.length === 0
  );
  if (nudge.blocked === true || repeatedWithoutEvidence) {
    return Object.freeze({
      action: 'block',
      reason,
      message: nudge.message.slice(0, 2000),
      repeatedWithoutEvidence
    });
  }
  return Object.freeze({
    action: nudge.retest ? 'retest' : 'continue',
    reason,
    message: nudge.message.slice(0, 2000),
    retest: nudge.retest ?? null
  });
}

export function evidenceCompletionDecision({
  candidate = null,
  receipts = [],
  checked = null,
  nudge = null,
  guardFailed = false,
  aborted = false
} = {}) {
  if (typeof candidate?.answer !== 'string' || !candidate.answer.trim() || typeof candidate.receiptId !== 'string') {
    return Object.freeze({ accept: false });
  }
  const bound = (Array.isArray(receipts) ? receipts : []).some(row =>
    row.id === candidate.receiptId && row.kind === 'tool' && row.status === 'ok'
  );
  if (!bound || checked?.ok !== true || nudge || guardFailed || aborted) {
    return Object.freeze({ accept: false });
  }
  return Object.freeze({
    accept: true,
    answer: candidate.answer,
    receiptId: candidate.receiptId
  });
}
