import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/failure-forecast/v1';
const MAX_RECEIPTS = 80;
const MAX_TOOLS = 64;
const MAX_EFFECTS = 24;
const MAX_DEPENDENTS = 8;
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const DANGEROUS_EFFECTS = new Set(['network.write', 'workspace.delete', 'project.asset.delete']);
const MUTATING_EFFECTS = new Set(['workspace.write', 'workspace.delete', 'project.asset.delete', 'network.write']);
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

/**
 * Deterministic, bounded risk forecast over trusted tool metadata and journal receipts.
 * Scores are ordinal heuristics, never calibrated probabilities or execution controls.
 * Shared effects indicate coupling, not proof of a causal dependency.
 */
export function forecastToolFailures({ receipts = [], tools = [], remainingMs = null, registryMetadataAvailable = true, registryTruncated = false } = {}) {
  if (!Array.isArray(receipts) || !Array.isArray(tools) || tools.length > MAX_TOOLS) {
    throw new Error('FAILURE_FORECAST_INPUT_INVALID');
  }
  const descriptors = new Map();
  for (const tool of tools) {
    if (!tool || !NAME.test(tool.name ?? '') || typeof tool.version !== 'string' ||
        !Object.hasOwn(RISK, tool.risk) || typeof tool.availability !== 'boolean' ||
        !Array.isArray(tool.effects) || tool.effects.length > MAX_EFFECTS ||
        tool.effects.some(effect => typeof effect !== 'string' || effect.length > 96) ||
        (tool.timeoutMs !== undefined && tool.timeoutMs !== null && (!Number.isInteger(tool.timeoutMs) || tool.timeoutMs < 100 || tool.timeoutMs > 300000)) ||
        (tool.idempotency !== undefined && !['required', 'per_call'].includes(tool.idempotency))) {
      throw new Error('FAILURE_FORECAST_TOOL_DESCRIPTOR_INVALID');
    }
    if (descriptors.has(tool.name)) throw new Error('FAILURE_FORECAST_DUPLICATE_TOOL');
    descriptors.set(tool.name, {
      name: tool.name, version: tool.version, risk: tool.risk,
      availability: tool.availability, effects: [...new Set(tool.effects)].sort(),
      timeoutMs: Number.isInteger(tool.timeoutMs) ? tool.timeoutMs : null,
      pauseRunBudget: tool.pauseRunBudget === true,
      idempotency: tool.idempotency ?? 'required',
      reconciliationAvailable: tool.reconciliationAvailable === true
    });
  }

  const knownReceipts = receipts.slice(-MAX_RECEIPTS).filter(row =>
    row?.kind === 'tool' && descriptors.has(row.name) &&
    ['ok', 'failed', 'blocked', 'cancelled', 'unknown', 'not_run', 'in_progress'].includes(row.status));
  const results = [];
  for (const tool of descriptors.values()) {
    const history = knownReceipts.filter(row => row.name === tool.name).slice(-8);
    if (!history.length) continue;
    const failures = history.filter(row => row.status === 'failed').length;
    const policyBlocked = history.filter(row => row.status === 'blocked').length;
    const cancelled = history.filter(row => row.status === 'cancelled').length;
    const unknown = history.filter(row => ['unknown', 'not_run', 'in_progress'].includes(row.status)).length;
    const consecutive = history.slice().reverse().findIndex(row => row.status !== 'failed');
    const failureStreak = consecutive === -1
      ? history.length : history.slice().reverse().slice(0, consecutive).filter(row =>
        ['failed', 'blocked', 'cancelled'].includes(row.status)).length;
    const failureRate = failures / history.length;
    const unknownRate = unknown / history.length;
    const destructive = tool.effects.some(effect => DANGEROUS_EFFECTS.has(effect));
    const mutating = tool.effects.some(effect => MUTATING_EFFECTS.has(effect));
    const budgetConflict = Number.isFinite(remainingMs) && tool.timeoutMs !== null &&
      tool.timeoutMs > remainingMs && !tool.pauseRunBudget;
    const ambiguousRetryRisk = tool.idempotency === 'per_call' && !tool.reconciliationAvailable;
    const score = Math.round(clamp(
      failureRate * 42 + unknownRate * 22 +
      Math.min(3, failureStreak) * 7 +
      (tool.risk === 'external' ? 15 : tool.risk === 'write' ? 8 : 0) +
      (destructive ? 18 : mutating ? 8 : 0) +
      (budgetConflict ? 18 : 0) + (ambiguousRetryRisk ? 12 : 0) +
      (tool.availability ? 0 : 12)
    ));
    const level = score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'watch' : 'low';
    results.push({
      toolName: tool.name, version: tool.version, score, level,
      observations: { sampleSize: history.length, failures, policyBlocked, cancelled, unknown, failureStreak,
        failureRate: Number(failureRate.toFixed(3)), unknownRate: Number(unknownRate.toFixed(3)) },
      riskContext: { declaredRisk: tool.risk, availability: tool.availability,
        timeoutMs: tool.timeoutMs, remainingMs: Number.isFinite(remainingMs) ? remainingMs : null,
        budgetConflict, idempotency: tool.idempotency, reconciliationAvailable: tool.reconciliationAvailable,
        ambiguousRetryRisk, destructiveEffects: tool.effects.filter(effect => DANGEROUS_EFFECTS.has(effect)),
        mutatingEffects: tool.effects.filter(effect => MUTATING_EFFECTS.has(effect)) },
      forecast: budgetConflict ? 'tool_timeout_may_exceed_remaining_run_budget'
        : ambiguousRetryRisk ? 'if_outcome_becomes_unknown_retry_could_repeat_side_effect'
        : score >= 50 ? 'elevated_risk_exposure_on_reuse'
        : score >= 25 ? 'monitor_next_use' : 'no_strong_recent_warning',
      confidence: history.length >= 6 ? 'moderate' : history.length >= 3 ? 'low' : 'insufficient',
      confidenceKind: 'uncalibrated_heuristic'
    });
  }

  const coupling = [];
  for (const [effect, owners] of (() => {
    const map = new Map();
    for (const tool of descriptors.values()) for (const item of tool.effects) {
      const names = map.get(item) ?? [];
      names.push(tool.name);
      map.set(item, names);
    }
    return map;
  })()) {
    if (owners.length > 1 && MUTATING_EFFECTS.has(effect)) {
      coupling.push({ effect, toolNames: owners.sort().slice(0, MAX_DEPENDENTS),
        relation: 'shared_effect_coupling_not_proven_dependency' });
    }
  }
  const atRisk = new Set(results.filter(item => item.score >= 50).map(item => item.toolName));
  const exposed = coupling.filter(group => group.toolNames.some(name => atRisk.has(name)));
  const ordered = results.sort((a, b) => b.score - a.score || a.toolName.localeCompare(b.toolName));
  const payload = {
    schema: SCHEMA,
    horizon: 'next_use_of_observed_tool',
    forecasts: ordered.slice(0, 16),
    coupling: exposed.slice(0, 16),
    coverage: { registryMetadataAvailable: registryMetadataAvailable === true,
      registryTruncated: registryTruncated === true,
      registeredToolCount: descriptors.size, observedToolCount: results.length,
      unobservedToolCount: descriptors.size - results.length, receiptWindow: knownReceipts.length },
    interpretation: {
      scoreIsNotProbability: true,
      unknownIsNotFailureOrSuccess: true,
      sharedEffectIsNotCausalDependency: true,
      absenceOfHistoryDoesNotMeanSafe: true,
      receiptHashAuthenticityNotEstablishedHere: true
    },
    boundary: { advisoryOnly: true, actionTaken: false,
      registryChanged: false, executionBlocked: false, executionAuthority: 'none',
      policyRemainsSoleAuthority: true }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyToolFailureForecast(state) {
  if (!state || state.schema !== SCHEMA || state.horizon !== 'next_use_of_observed_tool' ||
      !Array.isArray(state.forecasts) || state.forecasts.length > 16 ||
      !Array.isArray(state.coupling) || state.coupling.length > 16 ||
      state.boundary?.advisoryOnly !== true || state.boundary?.actionTaken !== false ||
      state.boundary?.registryChanged !== false || state.boundary?.executionBlocked !== false ||
      state.boundary?.executionAuthority !== 'none' || state.boundary?.policyRemainsSoleAuthority !== true ||
      state.interpretation?.scoreIsNotProbability !== true ||
      state.interpretation?.unknownIsNotFailureOrSuccess !== true ||
      state.interpretation?.absenceOfHistoryDoesNotMeanSafe !== true ||
      !/^[a-f0-9]{64}$/.test(state.digest ?? '')) return false;
  const { digest, ...payload } = state;
  return sha(payload) === digest && state.forecasts.every(item =>
    NAME.test(item.toolName ?? '') && Number.isInteger(item.score) &&
    item.score >= 0 && item.score <= 100 &&
    ['low', 'watch', 'high', 'critical'].includes(item.level));
}

export function formatToolFailureForecast(state) {
  if (!verifyToolFailureForecast(state)) throw new Error('TOOL_FAILURE_FORECAST_INVALID');
  const top = state.forecasts.filter(item => item.level !== 'low' ||
    item.riskContext?.budgetConflict === true || item.riskContext?.ambiguousRetryRisk === true)
    .slice(0, 8).map(item => ({
      tool: item.toolName, level: item.level, score: item.score,
      forecast: item.forecast, confidence: item.confidence, riskContext: item.riskContext
    }));
  return 'TOOL FAILURE FORECAST (bounded heuristic; advisory only): ' +
    JSON.stringify({ topRisks: top, coupling: state.coupling, coverage: state.coverage,
      boundary: state.boundary }) +
    '\nScores are not probabilities. Unknown outcomes remain unknown. Shared effects are not proven causal dependencies. Do not execute, block or retire tools based on this forecast alone.';
}
