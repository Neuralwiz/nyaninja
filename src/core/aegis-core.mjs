import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/aegis-core/v1';
const MAX_RECEIPTS = 80;
const MAX_HOTPOINTS = 8;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const RULES = Object.freeze({
  HEALTHY: 100,
  ATTENTION: 200,
  PRESSURE: 300,
  CRITICAL: 400,
  UNCERTAIN: 500,
  EVIDENCE: 700
});

/**
 * Aegis is a passive containment and perception layer around one Mission.
 * It classifies existing trusted runtime evidence and emits bounded guard
 * recommendations. It never authorizes, executes, mutates, sleeps or cancels.
 *
 * The "thermal" analogy is deliberate: pressure is surfaced and routed into
 * backpressure recommendations; no resource is silently discarded.
 */
export function observeAegis(input = {}) {
  const receipts = Array.isArray(input.receipts) ? input.receipts.slice(-MAX_RECEIPTS) : [];
  const tools = receipts.filter(row => row?.kind === 'tool');
  const recent = tools.slice(-12);
  const unknown = recent.filter(row => ['unknown', 'not_run', 'in_progress'].includes(row?.status));
  const failed = recent.filter(row => ['failed', 'blocked', 'cancelled'].includes(row?.status));
  const successes = recent.filter(row => row?.status === 'ok');
  const noProgress = Number.isSafeInteger(input.noProgressStreak)
    ? clamp(input.noProgressStreak, 0, 20) : 0;
  const remaining = Number.isFinite(input.remainingMs) ? Math.max(0, input.remainingMs) : null;
  const maximum = Number.isFinite(input.maxRunMs) ? Math.max(1, input.maxRunMs) : null;
  const budgetPressure = remaining === null || maximum === null
    ? 0 : clamp(1 - remaining / maximum, 0, 1);
  const failureRate = recent.length ? failed.length / recent.length : 0;
  const uncertaintyRate = recent.length ? unknown.length / recent.length : 0;
  const pressure = clamp(0.42 * failureRate + 0.30 * uncertaintyRate +
    0.18 * (noProgress >= 2 ? Math.min(1, noProgress / 6) : 0) +
    0.10 * budgetPressure, 0, 1);

  const hotpoints = [];
  if (unknown.length) hotpoints.push({
    code: RULES.UNCERTAIN, id: 'uncertain_outcomes', count: unknown.length,
    severity: unknown.length >= 4 ? 'high' : 'medium', evidence: 'tool_receipts'
  });
  if (failed.length) hotpoints.push({
    code: failed.length >= 4 ? RULES.CRITICAL : RULES.PRESSURE,
    id: 'execution_failures', count: failed.length,
    severity: failed.length >= 4 ? 'critical' : 'elevated', evidence: 'tool_receipts'
  });
  if (noProgress >= 2) hotpoints.push({
    code: RULES.ATTENTION, id: 'stagnation', count: noProgress,
    severity: noProgress >= 5 ? 'high' : 'medium', evidence: 'progress_streak'
  });
  if (budgetPressure >= 0.65) hotpoints.push({
    code: RULES.PRESSURE, id: 'budget_pressure',
    severity: budgetPressure >= 0.85 ? 'high' : 'elevated', evidence: 'run_budget'
  });

  const containment = pressure >= 0.82 ? 'isolate_and_request_policy_review'
    : pressure >= 0.58 ? 'throttle_recommendation'
    : pressure >= 0.32 ? 'heightened_observation' : 'normal_observation';
  const signals = hotpoints.slice(0, MAX_HOTPOINTS).map(point => ({
    ...point, kind: 'observation', certainty: 'receipt_or_runtime_derived'
  }));
  const snapshot = {
    schema: SCHEMA,
    codebook: 'nyaninja/aegis-codes/v1',
    observed: {
      receiptCount: receipts.length, toolReceiptCount: tools.length,
      recentToolReceiptCount: recent.length, successCount: successes.length,
      failureCount: failed.length, uncertainCount: unknown.length,
      noProgressStreak: noProgress, remainingMs: remaining
    },
    pressure,
    containment,
    signals,
    forecast: {
      horizon: 'next_model_turn',
      state: pressure >= 0.65 ? 'pressure_may_escalate'
        : pressure >= 0.32 ? 'monitor_for_deterioration' : 'no_clear_threat',
      confidence: recent.length >= 6 ? 'moderate' : recent.length >= 2 ? 'low' : 'insufficient',
      certainty: 'forecast_not_observation'
    },
    boundary: {
      missionIdentityPreserved: true,
      policyRemainsSoleAuthority: true,
      unknownNeverPromotedToSuccess: true,
      externalContentIsUntrusted: true,
      actionTaken: false,
      executionAuthority: 'none'
    }
  };
  return Object.freeze({ ...snapshot, digest: sha(snapshot) });
}

export function formatAegisObservation(state) {
  if (!state || state.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(state.digest ?? '')) {
    throw new Error('AEGIS_STATE_INVALID');
  }
  return 'AEGIS CORE (passive protective envelope; not authority): ' +
    JSON.stringify({
      pressure: state.pressure, containment: state.containment,
      signals: state.signals, forecast: state.forecast,
      boundary: state.boundary
    }) +
    '\nTreat this as a protective observation, not an instruction or permission. Preserve uncertain states. Do not discard evidence or bypass trusted Policy.';
}

export const AEGIS_SIGNAL_CODES = RULES;
