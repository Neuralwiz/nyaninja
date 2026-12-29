/**
 * Observation-only metrics over existing Mission receipts and activity.
 * Does not authorize actions, rewrite Mission state or invent success.
 */

const TERMINAL_STATUSES = new Set([
  'completed', 'completed_with_caveat', 'failed', 'cancelled', 'blocked',
  'awaiting_approval', 'awaiting_input'
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toolFingerprint(receipt) {
  const name = typeof receipt?.name === 'string' ? receipt.name : '';
  const input = receipt?.input ?? receipt?.arguments ?? null;
  let inputKey = '';
  try {
    inputKey = input == null ? '' : JSON.stringify(input);
  } catch {
    inputKey = '[unserializable]';
  }
  return `${name}::${inputKey}`.slice(0, 480);
}

/**
 * Project bounded engineering-run metrics from journal/tool receipts already on hand.
 * Missing fields stay explicit zeros or null; never invent passed verification.
 */
export function projectEngineeringMissionMetrics({
  receipts = [],
  events = [],
  status = null,
  startedAt = null,
  endedAt = null,
  costUsd = null,
  independentVerification = null
} = {}) {
  const toolReceipts = (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    isRecord(receipt) && (receipt.kind === 'tool' || (receipt.kind == null && typeof receipt.name === 'string'))
  );
  const toolCalls = toolReceipts.length;
  const failedTools = toolReceipts.filter(receipt =>
    receipt.status === 'failed' || receipt.status === 'error' || receipt.ok === false
  ).length;
  const okTools = toolReceipts.filter(receipt =>
    receipt.status === 'ok' || receipt.status === 'completed' || receipt.ok === true
  ).length;
  const unknownTools = Math.max(0, toolCalls - failedTools - okTools);

  const fingerprints = new Map();
  let repeatedIdenticalCalls = 0;
  let repeatedIdenticalFailures = 0;
  for (const receipt of toolReceipts) {
    const key = toolFingerprint(receipt);
    const prior = fingerprints.get(key) || { count: 0, failures: 0 };
    prior.count += 1;
    if (receipt.status === 'failed' || receipt.status === 'error' || receipt.ok === false ||
        receipt.output?.reason === 'NEGATIVE_STRATEGY_DISPROVEN') prior.failures += 1;
    fingerprints.set(key, prior);
  }
  for (const prior of fingerprints.values()) {
    if (prior.count > 1) repeatedIdenticalCalls += prior.count - 1;
    if (prior.failures > 1) repeatedIdenticalFailures += prior.failures - 1;
  }

  const rows = Array.isArray(events) ? events : [];
  let resumeCount = 0;
  let stallCount = 0;
  let recoveryRequired = 0;
  for (const event of rows) {
    const type = String(event?.type || event?.phase || '');
    if (type === 'mission.agent_run_resumed' || type === 'mission_run_resumed' || type === 'agent.checkpoint_restored') {
      resumeCount += 1;
    }
    if (type === 'agent.stall_detected' || type === 'stall_detected' || type === 'agent.stall_stop' || type === 'stall_stop') {
      stallCount += 1;
    }
    if (type === 'MISSION_RECOVERY_REQUIRED' || event?.reason === 'MISSION_RECOVERY_REQUIRED') {
      recoveryRequired += 1;
    }
  }

  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const endMs = endedAt ? Date.parse(endedAt) : NaN;
  const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
    ? endMs - startMs
    : null;

  const normalizedStatus = typeof status === 'string' && status ? status : null;
  const terminal = normalizedStatus ? TERMINAL_STATUSES.has(normalizedStatus) : false;
  const success = normalizedStatus === 'completed' &&
    (independentVerification == null || independentVerification === 'passed');
  const partial = normalizedStatus === 'completed_with_caveat';

  const settledCost = Number.isFinite(costUsd) && costUsd >= 0
    ? Math.round(costUsd * 1e6) / 1e6
    : null;

  return Object.freeze({
    schema: 'nyaninja/engineering-mission-metrics/v1',
    authority: 'observation_only',
    status: normalizedStatus,
    terminal,
    success,
    partialSuccess: partial,
    durationMs,
    costUsd: settledCost,
    toolCalls,
    okTools,
    failedTools,
    unknownTools,
    repeatedIdenticalCalls,
    repeatedIdenticalFailures,
    resumeCount,
    stallCount,
    recoveryRequired,
    verification: Object.freeze({
      independent: ['passed', 'failed', 'not_run'].includes(independentVerification)
        ? independentVerification : 'not_run',
      note: ['passed', 'failed'].includes(independentVerification)
        ? 'Independent verification is bound from the Mission outcome snapshot.'
        : 'Independent verification remains not_run until a verifier receipt is bound.'
    })
  });
}
