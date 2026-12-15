/**
 * Persist the Runner settlement scan cursor only after every item in the
 * current page has been durably reconciled into Mission state/evidence.
 *
 * A pending item holds the cursor at the page's original position so the
 * next Durable Object alarm retries the same page. Reprocessing already
 * settled rows is safe because task settlement and Mission events are
 * idempotent.
 */
export async function persistRunnerSettlementCursor(
  storage,
  { cursorKey, afterJobId = null, nextCursor = null, pending } = {}
) {
  if (!storage || typeof storage.put !== 'function' || typeof storage.delete !== 'function' ||
      typeof cursorKey !== 'string' || !cursorKey.trim() ||
      (afterJobId !== null && typeof afterJobId !== 'string') ||
      (nextCursor !== null && typeof nextCursor !== 'string') ||
      !Number.isSafeInteger(pending) || pending < 0) {
    throw new Error('RUNNER_SETTLEMENT_CURSOR_INPUT_INVALID');
  }

  if (pending > 0) {
    return { status: 'held_for_retry', cursor: afterJobId };
  }

  if (nextCursor) {
    await storage.put(cursorKey, nextCursor);
    return { status: 'advanced', cursor: nextCursor };
  }

  await storage.delete(cursorKey);
  return { status: 'reset', cursor: null };
}
