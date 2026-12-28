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
  return Object.freeze({
    category: 'unclassified_failure',
    provider: null,
    action: 'inspect_evidence',
    reason,
    safeToRetry: false,
    stopCurrentPath: false
  });
}

export function buildExecutionRecoveryInstruction({
  toolName,
  diagnosis,
  availableTools = [],
  missingCapabilities = [],
  runId = null
} = {}) {
  const tools = [...new Set((Array.isArray(availableTools) ? availableTools : [])
    .filter(name => typeof name === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(name) && name !== toolName))]
    .slice(0, 20);
  const capabilities = [...new Set((Array.isArray(missingCapabilities) ? missingCapabilities : [])
    .filter(name => typeof name === 'string' && /^[a-z][a-z0-9._:-]{1,95}$/.test(name)))]
    .slice(0, 12);
  const category = diagnosis?.category ?? 'unclassified_failure';
  const safeRunId = typeof runId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(runId) ? runId : null;
  const lines = [
    'EXECUTION RECOVERY DECISION (trusted runtime diagnosis, not permission):',
    ...(safeRunId ? ['Run: ' + safeRunId] : []),
    'Tool: ' + String(toolName || 'unknown').slice(0, 64),
    'Reason: ' + String(diagnosis?.reason || 'TOOL_EXECUTION_FAILED').slice(0, 120),
    'Classification: ' + category,
    category === 'outcome_unknown'
      ? 'Reconcile the exact prior operation using read-only evidence before any retry or equivalent mutation. An unknown outcome is not a failed operation.'
      : category === 'invalid_arguments'
      ? 'Correct the arguments against the tool schema. A corrected call to this same tool is allowed; do not repeat the invalid payload.'
      : category === 'blocked_before_side_effect'
        ? (diagnosis?.reason === 'GITHUB_RATE_LIMITED'
          ? 'GitHub rate-limited this call before any write. Exact error: GITHUB_RATE_LIMITED. Prefer an authorized GitHub identity for the same read. Do not treat this as an unknown write and do not lock later mutations.'
          : 'The tool failed before any side effect. Exact error: ' + String(diagnosis?.reason || 'TOOL_EXECUTION_FAILED') + '. A bounded retry or a materially different safe path is allowed.')
      : category === 'transient_failure'
        ? (diagnosis?.reason === 'GITHUB_RATE_LIMITED'
          ? 'GitHub rate limits are not bypassed. Do not immediately repeat the same unauthenticated call. If an authorized project installation identity is connected, use that identity for the same public read. A missing private connection is not a public-read recovery path. If no authorized identity exists, stop and report the rate-limit blocker.'
          : 'Do not retry immediately. Consider at most one bounded retry after a meaningful delay, or choose a materially different safe path.')
        : category === 'browser_session_failure'
          ? 'The browser session failed or was recovered. Take a fresh browser_snapshot before any further click or navigation. Do not blindly repeat the previous action until the new observation confirms page state. If the same session error repeats, stop retrying and report the blocker.'
        : category === 'capability_unavailable' || category === 'authentication_required' || category === 'authorization_required' || category === 'user_selection_required' || category === 'integration_not_configured'
          ? 'Do not call the same unavailable or failed tool again in this run. Do not blindly repeat the same failed action.'
          : 'Do not blindly repeat the same failed action or arguments without new evidence. If the tool itself remains available, a materially different request may be appropriate after inspecting the diagnostic.',
    'Use only tools actually listed in the current runtime tool catalog; tool names or capabilities you remember are not evidence of availability.'
  ];
  if (capabilities.length) lines.push('Missing capabilities: ' + capabilities.join(', '));
  if (tools.length) lines.push('Currently available alternatives: ' + tools.join(', '));
  else lines.push('No alternative tool is currently registered and authorized for this run.');
  if (toolName === 'terminal_exec') {
    lines.push('If Git reports an ambiguous revision, inspect whether the checkout is shallow or missing history before retrying. For NyaNinja’s own source, use product_source_checkout instead of cloning into /tmp or /workspace.');
    if (diagnosis?.reason === 'TERMINAL_CWD_OUTSIDE_WORKSPACE') {
      lines.push('Allowed terminal cwd values are /workspace and the verified product-source checkout at /opt/nyaninja-source. After product_source_checkout, retry terminal_exec with cwd /opt/nyaninja-source. For independent Laboratory verification, call mission_commit_plan then mission_laboratory_* or mission_execute_committed.');
    }
  }
  if (category === 'capability_unavailable') {
    lines.push('Choose a genuinely different available tool only if it can safely accomplish the same objective. Do not retry shell through another spelling or pretend a public web search can inspect private repository settings.');
  } else if (category === 'authentication_required') {
    lines.push(tools.includes('github_inspect_public_source')
      ? 'Stop private GitHub operations. If the target repository is public, inspect it with github_inspect_public_source before asking the owner to connect GitHub. Never ask for a password, token or secret in chat.'
      : 'Stop private GitHub operations and ask the owner to connect or reconnect GitHub through NyaNinja Connections. Never ask for a password, token or secret in chat.');
  } else if (category === 'authorization_required') {
    lines.push(tools.includes('github_inspect_public_source')
      ? 'The identity is not sufficient for private repository access. If the target is public, inspect it with github_inspect_public_source. Otherwise explain the exact missing repository grant or permission; do not keep retrying and do not bypass the policy.'
      : 'The identity is not sufficient for this repository or action. Explain the exact missing repository grant or permission; do not keep retrying and do not bypass the policy.');
  } else if (category === 'integration_not_configured') {
    lines.push('This is a server-side integration configuration problem, not a user login problem. Do not ask the owner to repeatedly sign in.');
  } else if (category === 'user_selection_required') {
    lines.push('Ask the owner to select the intended connected GitHub account in NyaNinja Connections. Do not guess which identity to use.');
  } else if (category === 'integration_not_configured') {
    lines.push('This is a server-side integration configuration problem, not a user login problem. Do not ask the owner to repeatedly sign in.');
  } else if (category === 'transient_failure') {
    lines.push('A retry is permitted only after a bounded delay or a materially different safe path; never loop immediately.');
  }
  return lines.join('\n');
}
