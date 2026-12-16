import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ADAPTIVE_STRATEGY_SCHEMA = 'nyaninja/adaptive-strategy-decision/v1';
const DIGEST = /^[a-f0-9]{64}$/;
const safeText = (value, max = 120) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const safeList = value => Array.isArray(value) ? [...new Set(value.filter(item =>
  typeof item === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(item)))].sort() : [];
const hash = value => createHash('sha256').update(value).digest('hex');

function allowedForRun(tool, enabled) {
  return tool?.availability === true && (!enabled ||
    (tool.capabilities?.length > 0 && tool.capabilities.every(capability => enabled.has(capability))));
}

/**
 * Snapshot only facts exposed by the trusted runtime registry. Missing adapters stay unknown;
 * this module never guesses that a browser, shell, repository or account is reachable.
 */
export function observeAdaptiveEnvironment({ registry, toolCapabilities = null } = {}) {
  if (typeof registry?.names !== 'function' || typeof registry?.get !== 'function') {
    throw new Error('ADAPTIVE_ENVIRONMENT_REGISTRY_REQUIRED');
  }
  const enabled = Array.isArray(toolCapabilities) ? new Set(safeList(toolCapabilities)) : null;
  const tools = registry.names().sort().slice(0, 128).map(name => {
    const tool = registry.get(name);
    if (!tool) return null;
    return {
      name: safeText(tool.name, 64) ?? name,
      version: safeText(tool.version, 64) ?? 'unknown',
      risk: ['read', 'write', 'external'].includes(tool.risk) ? tool.risk : 'unknown',
      capabilities: safeList(tool.capabilities),
      effects: safeList(tool.effects),
      approvalPolicy: safeText(tool.approvalPolicy, 24) ?? 'policy',
      idempotency: safeText(tool.idempotency, 24) ?? 'unknown',
      availability: tool.availability === true,
      eligible: allowedForRun(tool, enabled),
      unavailableReason: tool.availability === true ? null : safeText(tool.availabilityReason, 120)
    };
  }).filter(Boolean);
  const snapshot = {
    schema: 'nyaninja/adaptive-environment/v1',
    capabilityFilter: enabled === null ? 'none_supplied' : 'explicit_allowlist',
    enabledCapabilities: enabled === null ? null : [...enabled].sort(),
    registeredToolCount: registry.names().length,
    truncated: registry.names().length > 128,
    tools
  };
  return Object.freeze({ ...snapshot, digest: hash(canonicalJson(snapshot)) });
}

function receiptHistory(receipts, toolName) {
  const relevant = (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.name === toolName &&
    ['ok', 'failed', 'unknown', 'blocked', 'duplicate'].includes(receipt.status)).slice(-12);
  return {
    count: relevant.length,
    ok: relevant.filter(item => item.status === 'ok').length,
    failed: relevant.filter(item => item.status === 'failed').length,
    unknown: relevant.filter(item => item.status === 'unknown').length,
    blocked: relevant.filter(item => item.status === 'blocked').length,
    receiptRefs: relevant.slice(-4).map(item => item.id).filter(id => typeof id === 'string')
  };
}

/**
 * Rank alternatives by actual registry capability/effect overlap and bounded tool-receipt history.
 * A tool receipt is an operational observation, never proof that the owner's objective succeeded.
 */
export function rankAdaptiveStrategies({
  environment, registry, failedToolName, diagnosis, failedStatus = 'failed', receipts = []
} = {}) {
  if (!environment || environment.schema !== 'nyaninja/adaptive-environment/v1' ||
      !DIGEST.test(environment.digest ?? '') || !registry || typeof registry.get !== 'function' ||
      typeof registry.names !== 'function' || typeof failedToolName !== 'string') {
    throw new Error('ADAPTIVE_STRATEGY_INPUT_INVALID');
  }
  const failedTool = registry.get(failedToolName);
  const base = {
    schema: ADAPTIVE_STRATEGY_SCHEMA,
    environmentDigest: environment.digest,
    failedTool: failedToolName,
    failureCategory: safeText(diagnosis?.category, 64) ?? 'unclassified_failure',
    failedStatus,
    evidenceSemantics: 'tool_receipts_describe_tool_operations_not_goal_success'
  };
  const stopReason = diagnosis?.stopCurrentPath ? 'owner_or_integration_handoff_required'
    : diagnosis?.category === 'invalid_arguments' ? 'correct_arguments_before_changing_strategy'
    : failedStatus === 'unknown' && failedTool?.risk !== 'read' ? 'unknown_effect_requires_reconciliation'
    : failedTool?.risk === 'external' && failedStatus !== 'blocked' ? 'external_effect_requires_reconciliation'
    : !failedTool ? 'failed_tool_metadata_unavailable' : null;
  if (stopReason) {
    const payload = { ...base, status: 'no_safe_alternative', reason: stopReason, selected: null, alternatives: [] };
    return Object.freeze({ ...payload, decisionDigest: hash(canonicalJson(payload)) });
  }

  const failedCapabilities = new Set(safeList(failedTool.capabilities));
  const failedEffects = new Set(safeList(failedTool.effects));
  const enabled = environment.capabilityFilter === 'explicit_allowlist'
    ? new Set(environment.enabledCapabilities ?? []) : null;
  const candidates = [];
  for (const name of registry.names()) {
    if (name === failedToolName) continue;
    const tool = registry.get(name);
    if (!allowedForRun(tool, enabled)) continue;
    const capabilities = safeList(tool.capabilities);
    const effects = safeList(tool.effects);
    const matchingCapabilities = capabilities.filter(value => failedCapabilities.has(value));
    const matchingEffects = effects.filter(value => failedEffects.has(value));
    if (!matchingCapabilities.length && !matchingEffects.length) continue;
    const history = receiptHistory(receipts, name);
    if (history.unknown && tool.risk !== 'read') continue;
    const requiresOwnerApproval = tool.risk === 'external' || tool.approvalPolicy === 'always';
    const riskPenalty = tool.risk === 'read' ? 0 : tool.risk === 'write' ? 5 : 12;
    const approvalPenalty = requiresOwnerApproval ? 15 : 0;
    const score = matchingCapabilities.length * 100 + matchingEffects.length * 20 +
      history.ok * 2 - history.failed * 3 - history.unknown * 8 - riskPenalty - approvalPenalty;
    candidates.push({
      toolName: name,
      score,
      matchingCapabilities,
      matchingEffects,
      risk: tool.risk,
      requiresOwnerApproval,
      history: { ...history, interpretation: 'operational_observation_not_goal_success_proof' }
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.toolName.localeCompare(b.toolName));
  const alternatives = candidates.slice(0, 5);
  const payload = {
    ...base,
    status: alternatives.length ? 'alternative_available' : 'no_safe_alternative',
    reason: alternatives.length ? 'ranked_by_capability_effect_overlap_and_observed_tool_history' : 'no_registered_authorized_equivalent',
    selected: alternatives[0] ?? null,
    alternatives,
    learningBoundary: 'cross_run_lessons_require_existing_causal_learning_admission_and_exact_scope_match'
  };
  return Object.freeze({ ...payload, decisionDigest: hash(canonicalJson(payload)) });
}

export function formatAdaptiveStrategyInstruction(decision) {
  if (!decision || decision.schema !== ADAPTIVE_STRATEGY_SCHEMA) throw new Error('ADAPTIVE_STRATEGY_DECISION_INVALID');
  if (decision.selected) {
    const selected = decision.selected;
    return [
      'ADAPTIVE STRATEGY ENGINE (runtime-derived recommendation; not permission):',
      'The previous method failed or was unavailable. The best registered equivalent is "' + selected.toolName + '".',
      'Why: ' + selected.matchingCapabilities.join(', ') + (selected.matchingEffects.length ? '; effects: ' + selected.matchingEffects.join(', ') : ''),
      selected.requiresOwnerApproval ? 'This route requires owner approval under its registered risk policy; do not bypass or pre-empt that gate.' : 'The normal trusted authorization gate still applies.',
      'Use this alternative only if it safely advances the same objective. Re-inspect its result; a successful tool call is not proof of goal completion.',
      'Tool-history signals are operational observations only. Do not treat them as causal lessons or proof of task success.'
    ].join('\n');
  }
  return [
    'ADAPTIVE STRATEGY ENGINE:',
    'No safe equivalent strategy was selected (' + String(decision.reason || 'unknown') + ').',
    decision.reason === 'unknown_effect_requires_reconciliation' || decision.reason === 'external_effect_requires_reconciliation'
      ? 'First reconcile the exact prior operation using read-only evidence. Do not repeat or route around an effect whose outcome is unknown.'
      : decision.reason === 'owner_or_integration_handoff_required'
        ? 'Stop this path and request the required owner or integration handoff.'
        : decision.reason === 'correct_arguments_before_changing_strategy'
          ? 'Correct the existing tool arguments against its trusted schema; changing tools is not the right recovery.'
          : 'Inspect available evidence and explain the missing capability. Do not invent tools or retry the failed method blindly.'
  ].join('\n');
}
