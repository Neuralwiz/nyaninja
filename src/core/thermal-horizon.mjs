import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/thermal-horizon/v1';
const MAX_RECEIPTS = 80;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const ratio = (count, total) => total ? count / total : 0;

/**
 * Thermal Horizon is a bounded, deterministic cognitive-load observer.
 * Its index is dimensionless (0..100), not physical temperature.
 * It separates resource pressure, uncertainty and stagnation so each can
 * receive a different recommendation. It never changes budgets or authority.
 */
export function observeThermalHorizon(input = {}) {
  const receipts = Array.isArray(input.receipts) ? input.receipts.slice(-MAX_RECEIPTS) : [];
  const tools = receipts.filter(row => row?.kind === 'tool').slice(-12);
  const models = receipts.filter(row => row?.kind === 'model').slice(-12);
  const unknown = tools.filter(row => ['unknown', 'not_run', 'in_progress'].includes(row?.status)).length;
  const failed = tools.filter(row => ['failed', 'blocked', 'cancelled'].includes(row?.status)).length;
  const successful = tools.filter(row => row?.status === 'ok').length;
  const modelFailures = models.filter(row => ['failed', 'blocked', 'cancelled'].includes(row?.status)).length;
  const noProgress = Number.isSafeInteger(input.noProgressStreak) ? clamp(input.noProgressStreak, 0, 20) : 0;
  const remaining = Number.isFinite(input.remainingMs) ? Math.max(0, input.remainingMs) : null;
  const maximum = Number.isFinite(input.maxRunMs) ? Math.max(1, input.maxRunMs) : null;
  const budgetUse = remaining === null || maximum === null ? null : clamp(1 - remaining / maximum, 0, 1);
  const resourcePressure = budgetUse === null ? 0 : budgetUse;
  const uncertainty = ratio(unknown, tools.length);
  const executionFriction = ratio(failed, tools.length);
  const modelFriction = ratio(modelFailures, models.length);
  const stagnation = clamp(noProgress / 6, 0, 1);
  const evidenceDensity = ratio(successful, tools.length);
  const cognitiveHeat = Math.round(100 * clamp(
    0.30 * resourcePressure + 0.24 * uncertainty + 0.20 * executionFriction +
    0.14 * modelFriction + 0.12 * stagnation, 0, 1
  ));
  const stability = Math.round(100 * clamp(1 -
    (0.38 * uncertainty + 0.32 * executionFriction + 0.18 * modelFriction + 0.12 * stagnation), 0, 1));
  const productiveSignal = tools.length >= 2 && evidenceDensity >= 0.5 &&
    uncertainty < 0.25 && executionFriction < 0.25 && noProgress < 2;
  const limitingFactor = uncertainty >= 0.35 ? 'insufficient_evidence'
    : resourcePressure >= 0.75 ? 'resource_pressure'
    : stagnation >= 0.5 ? 'stagnation'
    : executionFriction >= 0.35 || modelFriction >= 0.35 ? 'execution_friction'
    : 'none';
  const band = cognitiveHeat >= 80 || stability < 35 ? 'critical'
    : cognitiveHeat >= 60 || stability < 55 ? 'hot'
    : cognitiveHeat >= 35 ? 'warm' : 'cool';
  const recommendation = limitingFactor === 'insufficient_evidence' ? 'observe_and_reconcile'
    : limitingFactor === 'resource_pressure' ? 'preserve_budget_and_reduce_scope'
    : limitingFactor === 'stagnation' ? 'change_approach_before_more_reasoning'
    : limitingFactor === 'execution_friction' ? 'diagnose_failure_before_retry'
    : productiveSignal ? 'continue_with_current_reasoning_depth'
    : 'maintain_normal_observation';
  const signals = [
    { id: 'resource_pressure', value: Math.round(resourcePressure * 100), observed: remaining !== null && maximum !== null, present: resourcePressure >= 0.65, source: 'run_budget' },
    { id: 'uncertainty', value: Math.round(uncertainty * 100), observed: tools.length > 0, present: uncertainty > 0, source: 'tool_receipts' },
    { id: 'execution_friction', value: Math.round(executionFriction * 100), observed: tools.length > 0, present: executionFriction >= 0.25, source: 'tool_receipts' },
    { id: 'stagnation', value: Math.round(stagnation * 100), observed: true, present: stagnation >= 0.33, source: 'progress_streak' },
    { id: 'evidence_density', value: Math.round(evidenceDensity * 100), observed: tools.length > 0, present: tools.length > 0, source: 'tool_receipts' }
  ];
  const snapshot = {
    schema: SCHEMA,
    scale: 'dimensionless_0_to_100_not_physical_temperature',
    observed: { receiptCount: receipts.length, toolCount: tools.length, modelCount: models.length,
      successfulTools: successful, failedTools: failed, uncertainTools: unknown, noProgressStreak: noProgress },
    thermal: { cognitiveHeat, band, stability, resourcePressure: Math.round(resourcePressure * 100),
      uncertainty: Math.round(uncertainty * 100), executionFriction: Math.round(executionFriction * 100),
      modelFriction: Math.round(modelFriction * 100), evidenceDensity: Math.round(evidenceDensity * 100) },
    limitingFactor, productiveSignal, recommendation,
    signals,
    boundary: { advisoryOnly: true, actionTaken: false, executionAuthority: 'none',
      policyRemainsSoleAuthority: true, unknownNeverPromotedToSuccess: true }
  };
  return Object.freeze({ ...snapshot, digest: sha(snapshot) });
}

export function formatThermalHorizon(state) {
  if (!state || state.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(state.digest ?? '')) {
    throw new Error('THERMAL_HORIZON_STATE_INVALID');
  }
  return 'THERMAL HORIZON (advisory; dimensionless index, not physical temperature): ' +
    JSON.stringify({ thermal: state.thermal, limitingFactor: state.limitingFactor,
      productiveSignal: state.productiveSignal, recommendation: state.recommendation,
      boundary: state.boundary }) +
    '\nChoose reasoning depth proportionally. This observation is not permission to change budgets, bypass Policy, or claim unverified progress.';
}
