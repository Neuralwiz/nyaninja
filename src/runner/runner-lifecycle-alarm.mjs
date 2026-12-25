export const RUNNER_RECONCILIATION_DELAY_MS = 5_000;

/**
 * Arm one durable reconciliation wakeup without postponing an earlier alarm.
 * Frequent Runner heartbeats therefore coalesce instead of repeatedly moving
 * the wakeup or running a full reconciliation inline.
 */
export async function armRunnerReconciliationAlarm(
  storage,
  { now = Date.now, delayMs = RUNNER_RECONCILIATION_DELAY_MS } = {}
) {
  if (!storage || typeof storage.setAlarm !== 'function') {
    throw new Error('RUNNER_RECONCILIATION_ALARM_STORAGE_INVALID');
  }
  if (typeof now !== 'function' || !Number.isSafeInteger(delayMs) || delayMs < 1_000 || delayMs > 60_000) {
    throw new Error('RUNNER_RECONCILIATION_ALARM_OPTIONS_INVALID');
  }
  const nowMs = now();
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new Error('RUNNER_RECONCILIATION_ALARM_TIME_INVALID');
  }
  const targetAt = nowMs + delayMs;
  if (!Number.isSafeInteger(targetAt)) throw new Error('RUNNER_RECONCILIATION_ALARM_TIME_INVALID');

  // Older deterministic test adapters expose setAlarm but not getAlarm. In that
  // case, safely arm the wakeup; production Durable Object storage supports both.
  // A stored alarm time that is already due is not a live future wakeup: after a
  // completed handler, GitHub admission must still schedule projection work.
  const currentAt = typeof storage.getAlarm === 'function' ? await storage.getAlarm() : null;
  const futureAlarmAt = Number.isSafeInteger(currentAt) && currentAt > nowMs ? currentAt : null;
  if (futureAlarmAt !== null && futureAlarmAt <= targetAt) {
    return { status: 'already_armed', alarmAt: futureAlarmAt };
  }
  await storage.setAlarm(targetAt);
  return { status: futureAlarmAt !== null ? 'rescheduled_earlier' : 'armed', alarmAt: targetAt };
}
