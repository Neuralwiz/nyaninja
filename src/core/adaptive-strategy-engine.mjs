import { createHash } from 'node:crypto';

const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
};
const digest = value => createHash('sha256').update(value).digest('hex');
const safeName = value => typeof value === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(value);

function bounded(value, max = 180) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Per-run deterministic strategy memory. It stores only action fingerprints and
 * bounded failure metadata, never raw arguments or credentials. A repeated
 * identical failed/unknown action is stopped before execution; the model must
 * inspect another layer, change the hypothesis, or report a blocker.
 */
export function createAdaptiveStrategyEngine({ maxRememberedFailures = 24, maxRecentFailures = 5 } = {}) {
  if (!Number.isSafeInteger(maxRememberedFailures) || maxRememberedFailures < 1 || maxRememberedFailures > 128 ||
      !Number.isSafeInteger(maxRecentFailures) || maxRecentFailures < 1 || maxRecentFailures > 12) {
    throw new Error('ADAPTIVE_STRATEGY_CONFIGURATION_INVALID');
  }
  const failures = new Map();
  const recent = [];

  const fingerprint = ({ toolName, arguments: args, workspaceRevision = null }) => {
    if (!safeName(toolName) || !args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('ADAPTIVE_ACTION_IDENTITY_INVALID');
    }
    return digest(toolName + '\n' + canonical({ arguments: args, workspaceRevision }));
  };

  function recordOutcome({ toolName, arguments: args, workspaceRevision = null, status, reason = null, receiptId = null } = {}) {
    if (!['failed', 'unknown'].includes(status)) return { remembered: false };
    const actionDigest = fingerprint({ toolName, arguments: args, workspaceRevision });
    const row = {
      actionDigest, toolName, workspaceRevision, status,
      reason: bounded(reason, 100) || (status === 'unknown' ? 'OUTCOME_UNKNOWN' : 'TOOL_EXECUTION_FAILED'),
      receiptId: bounded(receiptId, 120) || null
    };
    failures.set(actionDigest, row);
    recent.push(row);
    while (recent.length > maxRecentFailures) recent.shift();
    while (failures.size > maxRememberedFailures) failures.delete(failures.keys().next().value);
    return { remembered: true, actionDigest };
  }

  function inspectAction({ toolName, arguments: args, workspaceRevision = null } = {}) {
    const actionDigest = fingerprint({ toolName, arguments: args, workspaceRevision });
    const prior = failures.get(actionDigest);
    if (!prior) return { allowed: true, actionDigest, repeat: false };
    return {
      allowed: false,
      actionDigest,
      repeat: true,
      reason: 'ADAPTIVE_IDENTICAL_ACTION_SUPPRESSED',
      previousStatus: prior.status,
      previousReason: prior.reason,
      previousReceiptId: prior.receiptId,
      instruction: prior.status === 'unknown'
        ? 'The exact action previously had an unknown outcome. Do not execute it again. Reconcile its operation or inspect durable receipts/state first.'
        : 'The exact action already failed. Do not repeat it unchanged. Inspect a different layer, select a different registered tool, or change the hypothesis based on new evidence.'
    };
  }

  function describe({ availableTools = [], remainingRunMs = null, maxRunMs = null } = {}) {
    const tools = Array.isArray(availableTools) ? availableTools.filter(tool => safeName(tool?.name)).slice(0, 64) : [];
    const budget = Number.isFinite(remainingRunMs) && Number.isFinite(maxRunMs) && maxRunMs > 0
      ? Math.max(0, Math.min(1, remainingRunMs / maxRunMs)) : null;
    const recentFailures = recent.slice(-maxRecentFailures).map(row => ({
      tool: row.toolName, status: row.status, reason: row.reason, receipt: row.receiptId
    }));
    const toolLines = tools.map(tool => {
      const capabilities = Array.isArray(tool.capabilities) ? tool.capabilities.filter(value => typeof value === 'string').slice(0, 5) : [];
      const effects = Array.isArray(tool.effects) ? tool.effects.filter(value => typeof value === 'string').slice(0, 4) : [];
      return { name: tool.name, risk: tool.risk ?? 'unknown', capabilities, effects, purpose: bounded(tool.description, 140) };
    });
    return {
      schema: 'nyaninja/adaptive-strategy-context/v1',
      availableToolCount: tools.length,
      availableTools: toolLines,
      recentFailures,
      remainingBudgetFraction: budget,
      rules: [
        'Choose tools from the live available-tool inventory only; availability is not permission, and the executor still enforces policy.',
        'Use read/inspect tools to establish the current project, artifact and environment before editing when context is missing or stale.',
        'After a failed action, change the hypothesis or inspection layer; do not repeat the same exact action with identical arguments.',
        'For unknown writes or external effects, reconcile durable receipts/state before any continuation; never replay blindly.',
        'After mutations, invalidate dependent verification and verify the exact new artifact/workspace revision.',
        'Prefer the smallest useful next action and preserve budget for independent verification.'
      ]
    };
  }

  return Object.freeze({ fingerprint, recordOutcome, inspectAction, describe });
}
