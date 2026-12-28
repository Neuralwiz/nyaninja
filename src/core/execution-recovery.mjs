import { isPreSideEffectFailure } from './causal-outcome.mjs';

const CODE = /^[A-Z0-9_:-]{1,120}$/;

const GITHUB_AUTH = new Set([
  'GITHUB_TOKEN_REAUTH_REQUIRED',
  'GITHUB_CONNECTION_NOT_FOUND',
  'GITHUB_OAUTH_STATE_INVALID',
  'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN',
  'GITHUB_ACCOUNT_IDENTITY_MISMATCH',
  'GITHUB_CONNECTION_CREDENTIAL_INVALID'
]);
const GITHUB_ACCESS = new Set([
  'GITHUB_REPOSITORY_NOT_GRANTED',
  'GITHUB_PERMISSION_DENIED',
  'GITHUB_CONTENTS_WRITE_UNAVAILABLE'
]);
const GITHUB_CONFIGURATION = new Set([
  'GITHUB_OAUTH_NOT_CONFIGURED',
  'PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE',
  'GITHUB_AGENT_PROVIDER_INVALID',
  'GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID',
  'GITHUB_PROVIDER_CONFIGURATION_INVALID',
  'GITHUB_PROFILE_RESPONSE_INVALID'
]);
const EXECUTION_RUNTIME = new Set([
  'SHELL_EXECUTION_BLOCKED',
  'EXECUTION_AGENT_NOT_READY',
  'EXECUTION_CONTAINER_UNAVAILABLE',
  'EXECUTION_CONTAINER_START_FAILED',
  'NYANINJA_LINUX_CONTAINER_NOT_CONFIGURED',
  'NYANINJA_LINUX_CONTAINER_START_FAILED',
  'TERMINAL_RUNTIME_UNAVAILABLE'
]);
const TRANSIENT = new Set([
  'GITHUB_RATE_LIMITED',
  'NETWORK_TIMEOUT',
  'UPSTREAM_TIMEOUT',
  'SERVICE_TEMPORARILY_UNAVAILABLE',
  'GITHUB_API_REQUEST_FAILED',
  'GITHUB_CONNECTION_HEALTH_CHECK_FAILED'
]);
const BROWSER_SESSION = new Set([
  'BROWSER_SESSION_RECOVERED',
  'BROWSER_SESSION_UNAVAILABLE',
  'BROWSER_TAB_SCOPE_LOST',
  'BROWSER_TAB_SCOPE_UNAVAILABLE',
  'BROWSER_TAB_SCOPE_PREFLIGHT_FAILED',
  'BROWSER_EXECUTION_FAILED'
]);

function safeCode(value) {
  return typeof value === 'string' && CODE.test(value) ? value : 'TOOL_EXECUTION_FAILED';
}

/**
 * Turn stable executor errors into an actionable recovery decision.
 * This is diagnostic only: it never grants permissions or retries an action.
 */
export function classifyExecutionBlocker({ code, toolName = null, availabilityReason = null, message = null, outcomeStatus = null, toolRisk = null, sideEffect = null } = {}) {
  const reason = safeCode(code ?? availabilityReason);
  if (outcomeStatus === 'unknown' && toolRisk !== 'read') {
    return Object.freeze({ category: 'outcome_unknown', provider: null,
      action: 'reconcile_operation', reason, safeToRetry: false, stopCurrentPath: false,
      causalState: 'outcome_unknown' });
  }
  const messageText = typeof message === 'string' ? message.slice(0, 500).toLowerCase() : '';
  const shellBlockedMessage = toolName === 'terminal_exec' && /(?:shell|terminal|command execution)\s+(?:is\s+)?(?:blocked|unavailable|disabled)|(?:blocked|unavailable|disabled)\s+(?:shell|terminal|command execution)/i.test(messageText);
  const cwdDenied = reason === 'TERMINAL_CWD_OUTSIDE_WORKSPACE' ||
    (typeof message === 'string' && message.startsWith('TERMINAL_CWD_OUTSIDE_WORKSPACE'));
  if (reason === 'TOOL_ARGUMENTS_INVALID' || reason === 'ARGUMENTS_MUST_BE_OBJECT' || reason === 'GITHUB_ACCOUNT_ID_INVALID' ||
      cwdDenied || /^(?:BLENDER_(?:OPERATION_UNKNOWN|OPERATIONS_INVALID|OPERATION_ARGS_INVALID|OPERATION_ARGS_TOO_LARGE|VIEW_INVALID|SCRIPT_PATH_INVALID|SCRIPT_FORBIDDEN|SCRIPT_TOO_LARGE|SCENE_STATE_CONFLICT|EXPECTED_SCENE_INVALID|VERIFICATION_SAVE_FORBIDDEN)|APPLICATION_ARGUMENTS_INVALID|APPLICATION_UNSUPPORTED)/.test(reason)) {
    return Object.freeze({
      category: 'invalid_arguments',
      provider: null,
      action: 'correct_arguments',
      reason: cwdDenied ? 'TERMINAL_CWD_OUTSIDE_WORKSPACE' : reason,
      safeToRetry: true,
      stopCurrentPath: false
    });
  }
  if (reason === 'GITHUB_ACCOUNT_SELECTION_REQUIRED') {
    return Object.freeze({
      category: 'user_selection_required',
      provider: 'github',
      action: 'select_account',
      reason,
      safeToRetry: true,
      stopCurrentPath: true
    });
  }
  if (GITHUB_AUTH.has(reason)) {
    return Object.freeze({
      category: 'authentication_required',
      provider: 'github',
      action: reason === 'GITHUB_CONNECTION_NOT_FOUND' ? 'connect' : 'reconnect',
      reason,
      safeToRetry: true,
      stopCurrentPath: true
    });
  }
  if (GITHUB_ACCESS.has(reason)) {
    return Object.freeze({
      category: 'authorization_required',
      provider: 'github',
      action: reason === 'GITHUB_REPOSITORY_NOT_GRANTED' ? 'grant_repository' : 'grant_permissions',
      reason,
      safeToRetry: true,
      stopCurrentPath: true
    });
  }
  if (GITHUB_CONFIGURATION.has(reason)) {
    return Object.freeze({
      category: 'integration_not_configured',
      provider: 'github',
      action: 'configure_integration',
      reason,
      safeToRetry: false,
      stopCurrentPath: true
    });
  }
  if (EXECUTION_RUNTIME.has(reason) || shellBlockedMessage ||
      (toolName === 'terminal_exec' && reason === 'TOOL_RUNTIME_UNAVAILABLE')) {
    return Object.freeze({
      category: 'capability_unavailable',
      provider: null,
      action: 'select_alternative_tool',
      reason,
      safeToRetry: false,
      stopCurrentPath: false
    });
  }
  if (BROWSER_SESSION.has(reason) || (typeof toolName === 'string' && toolName.startsWith('browser_') &&
      /SESSION|TAB_SCOPE|CDP|WEBSOCKET|TARGET_CLOSED/i.test(reason))) {
    return Object.freeze({
      category: 'browser_session_failure',
      provider: null,
      action: 'recover_and_reobserve',
      reason,
      safeToRetry: reason === 'BROWSER_SESSION_RECOVERED',
      stopCurrentPath: false
    });
  }
  // A transport failure after a non-read invocation does not prove rollback.
  // Failures that happen before any side effect stay retryable and do not lock writes.
  if (TRANSIENT.has(reason) && outcomeStatus !== null && outcomeStatus !== 'blocked' && toolRisk !== 'read') {
    if (isPreSideEffectFailure({ code: reason, sideEffect, outcomeStatus })) {
      return Object.freeze({
        category: 'blocked_before_side_effect',
        provider: reason.startsWith('GITHUB_') ? 'github' : null,
        action: 'bounded_retry_or_alternative',
        reason,
        safeToRetry: true,
        stopCurrentPath: false,
        causalState: 'blocked_before_side_effect'
      });
    }
    return Object.freeze({ category: 'outcome_unknown', provider: null,
      action: 'reconcile_operation', reason, safeToRetry: false, stopCurrentPath: false,
      causalState: 'outcome_unknown' });
  }
  if (TRANSIENT.has(reason)) {
    return Object.freeze({
      category: 'transient_failure',
      provider: reason.startsWith('GITHUB_') ? 'github' : null,
      action: 'bounded_retry_or_alternative',
      reason,
      safeToRetry: true,
      stopCurrentPath: false
    });
  }
  // New stable codes are classified from their evidence suffix, not treated as
  // unclassified merely because they are absent from a static set.
  if (/(?:^|_)TIMEOUT$/.test(reason) || /(?:^|_)RATE_LIMITED$/.test(reason) || /TEMPORARILY_UNAVAILABLE$/.test(reason)) {
    return Object.freeze({
      category: 'transient_failure',
      provider: reason.startsWith('GITHUB_') ? 'github' : null,
      action: 'bounded_retry_or_alternative',
      reason,
      safeToRetry: true,
      stopCurrentPath: false
    });
  }
  if (/(?:RUNTIME_UNAVAILABLE|CAPABILITY_UNAVAILABLE|NOT_READY)$/.test(reason)) {
    return Object.freeze({
      category: 'capability_unavailable',
      provider: null,
      action: 'select_alternative_tool',
      reason,
      safeToRetry: false,
      stopCurrentPath: false
    });
  }
  if (/(?:ARGUMENTS_INVALID|ARGS_INVALID|ARGUMENT_INVALID)$/.test(reason)) {
    return Object.freeze({
      category: 'invalid_arguments',
      provider: null,
      action: 'correct_arguments',
      reason,
      safeToRetry: true,
      stopCurrentPath: false
    });
  }
  return Object.freeze({
    category: 'unclassified_failure',
    provider: null,
    action: 'inspect_evidence',
    reason,
    safeToRetry: false,
    stopCurrentPath: false
  });
}

export const EXECUTION_RECOVERY_ENVELOPE_SCHEMA = 'nyaninja/execution-recovery-envelope/v1';
export const EXECUTION_RECOVERY_ENVELOPE_PREFIX = 'EXECUTION RECOVERY ENVELOPE';
export const STALL_RECOVERY_ENVELOPE_PREFIX = 'STALL RECOVERY ENVELOPE';

function recoveryHint({ category, diagnosis, toolName, tools }) {
  if (category === 'outcome_unknown') {
    return 'Reconcile the exact prior operation using read-only evidence before any retry or equivalent mutation. An unknown outcome is not a failed operation.';
  }
  if (category === 'invalid_arguments') {
    if (diagnosis?.reason === 'TERMINAL_CWD_OUTSIDE_WORKSPACE') {
      return 'Allowed terminal cwd values are /workspace and /opt/nyaninja-source. After product_source_checkout, retry terminal_exec with cwd /opt/nyaninja-source. Laboratory verification uses mission_commit_plan then mission_laboratory_* or mission_execute_committed.';
    }
    return 'Correct the arguments against the tool schema. A corrected call to this same tool is allowed; do not repeat the invalid payload.';
  }
  if (category === 'blocked_before_side_effect') {
    return diagnosis?.reason === 'GITHUB_RATE_LIMITED'
      ? 'GitHub rate-limited this call before any write. Prefer an authorized GitHub identity for the same read. Do not treat this as an unknown write.'
      : 'The tool failed before any side effect. A bounded retry or a materially different safe path is allowed.';
  }
  if (category === 'transient_failure') {
    return diagnosis?.reason === 'GITHUB_RATE_LIMITED'
      ? 'GitHub rate limits are not bypassed. Use an authorized identity for the same public read, or stop and report the rate-limit blocker.'
      : 'Do not retry immediately. Consider at most one bounded retry after a meaningful delay, or choose a materially different safe path.';
  }
  if (category === 'browser_session_failure') {
    return 'Take a fresh browser_snapshot before any further click or navigation. Do not blindly repeat the previous action until the new observation confirms page state.';
  }
  if (category === 'capability_unavailable') {
    return 'Do not call the same unavailable or failed tool again in this run. Choose a genuinely different available tool only if it can safely accomplish the same objective.';
  }
  if (category === 'authentication_required') {
    return tools.includes('github_inspect_public_source')
      ? 'Stop private GitHub operations. If the target repository is public, inspect it with github_inspect_public_source. Never ask for a password, token or secret in chat.'
      : 'Stop private GitHub operations and ask the owner to connect or reconnect GitHub through NyaNinja Connections. Never ask for a password, token or secret in chat.';
  }
  if (category === 'authorization_required') {
    return 'Explain the exact missing repository grant or permission; do not keep retrying and do not bypass the policy.';
  }
  if (category === 'integration_not_configured') {
    return 'This is a server-side integration configuration problem, not a user login problem. Do not ask the owner to repeatedly sign in.';
  }
  if (category === 'user_selection_required') {
    return 'Ask the owner to select the intended connected GitHub account in NyaNinja Connections. Do not guess which identity to use.';
  }
  if (toolName === 'terminal_exec') {
    return 'Inspect the exact diagnostic. For NyaNinja’s own source, use product_source_checkout instead of cloning into /tmp or /workspace.';
  }
  return 'Do not blindly repeat the same failed action or arguments without new evidence. Inspect the diagnostic, then choose a materially different safe path or explain the blocker.';
}

function allowedActionsFor(category, diagnosis) {
  if (category === 'outcome_unknown') return ['reconcile_operation'];
  if (category === 'invalid_arguments') return ['correct_arguments'];
  if (category === 'browser_session_failure') return ['recover_and_reobserve'];
  if (category === 'capability_unavailable') return ['select_alternative_tool', 'explain_blocker'];
  if (category === 'authentication_required') return [diagnosis?.action === 'connect' ? 'connect' : 'reconnect', 'inspect_public_source'];
  if (category === 'authorization_required') return [diagnosis?.action === 'grant_repository' ? 'grant_repository' : 'grant_permissions'];
  if (category === 'user_selection_required') return ['select_account'];
  if (category === 'integration_not_configured') return ['configure_integration'];
  if (category === 'blocked_before_side_effect' || category === 'transient_failure') {
    return ['bounded_retry', 'select_alternative_tool'];
  }
  return ['inspect_evidence', 'select_alternative_tool'];
}

export function buildExecutionRecoveryEnvelope({
  toolName,
  diagnosis,
  availableTools = [],
  missingCapabilities = [],
  runId = null,
  delta = null
} = {}) {
  const tools = [...new Set((Array.isArray(availableTools) ? availableTools : [])
    .filter(name => typeof name === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(name) && name !== toolName))]
    .slice(0, 20);
  const capabilities = [...new Set((Array.isArray(missingCapabilities) ? missingCapabilities : [])
    .filter(name => typeof name === 'string' && /^[a-z][a-z0-9._:-]{1,95}$/.test(name)))]
    .slice(0, 12);
  const category = diagnosis?.category ?? 'unclassified_failure';
  const safeRunId = typeof runId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(runId) ? runId : null;
  const envelope = {
    schema: EXECUTION_RECOVERY_ENVELOPE_SCHEMA,
    code: String(diagnosis?.reason || 'TOOL_EXECUTION_FAILED').slice(0, 120),
    category,
    recoverable: diagnosis?.safeToRetry === true || category === 'invalid_arguments',
    allowed_actions: allowedActionsFor(category, diagnosis),
    model_chooses_tool: true,
    hint: recoveryHint({ category, diagnosis, toolName, tools }),
    tool: String(toolName || 'unknown').slice(0, 64),
    ...(safeRunId ? { run_id: safeRunId } : {}),
    ...(capabilities.length ? { missing_capabilities: capabilities } : {}),
    ...(tools.length ? { available_alternatives: tools } : { available_alternatives: [] }),
    ...(delta && typeof delta === 'object' ? { delta } : {})
  };
  return Object.freeze(envelope);
}

export function formatRecoveryEnvelopeMessage(envelope, prefix = EXECUTION_RECOVERY_ENVELOPE_PREFIX) {
  return prefix + '\n' + JSON.stringify(envelope);
}

export function parseRecoveryEnvelopeMessage(content) {
  if (typeof content !== 'string') return null;
  if (content.startsWith(EXECUTION_RECOVERY_ENVELOPE_PREFIX) || content.startsWith(STALL_RECOVERY_ENVELOPE_PREFIX)) {
    const json = content.slice(content.indexOf('\n') + 1).trim();
    try {
      const parsed = JSON.parse(json);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  if (!content.startsWith('EXECUTION RECOVERY DECISION')) return null;
  return {
    schema: 'nyaninja/execution-recovery-legacy/v1',
    run_id: content.match(/^Run: ([A-Za-z0-9._:-]{1,128})$/m)?.[1] ?? null,
    tool: content.match(/^Tool: ([a-z][a-z0-9_]{1,63})$/m)?.[1] ?? null,
    code: content.match(/^Reason: ([A-Z0-9_:-]{1,120})$/m)?.[1] ?? null,
    category: content.match(/^Classification: ([a-z_]{1,64})$/m)?.[1] ?? null
  };
}

export function buildStallRecoveryEnvelope({
  stalledSteps = 0, detail = '', nextAction = 'change_strategy'
} = {}) {
  return Object.freeze({
    schema: 'nyaninja/stall-recovery-envelope/v1',
    code: 'STALL_NO_PROGRESS',
    category: 'stall',
    recoverable: true,
    allowed_actions: ['change_strategy', 'mark_blocked', 'explain_blocker'],
    model_chooses_tool: true,
    hint: 'Repeated identical failure fingerprints produced no new observation. Choose a materially different route, or mark the step blocked with the reason.',
    stalled_steps: Number.isSafeInteger(stalledSteps) ? stalledSteps : 0,
    detail: String(detail ?? '').slice(0, 240),
    next_action: String(nextAction ?? 'change_strategy').slice(0, 64)
  });
}

export function buildExecutionRecoveryInstruction(input = {}) {
  return formatRecoveryEnvelopeMessage(buildExecutionRecoveryEnvelope(input));
}
