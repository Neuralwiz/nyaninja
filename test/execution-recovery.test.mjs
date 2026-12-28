import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyExecutionBlocker,
  buildExecutionRecoveryInstruction,
  parseRecoveryEnvelopeMessage
} from '../src/core/execution-recovery.mjs';

function recoveryEnvelope(instruction) {
  const envelope = parseRecoveryEnvelopeMessage(instruction);
  assert.equal(envelope?.schema, 'nyaninja/execution-recovery-envelope/v1');
  return envelope;
}

test('GitHub authentication failures become a reconnect handoff, not a blind retry', () => {
  const diagnosis = classifyExecutionBlocker({ code: 'GITHUB_TOKEN_REAUTH_REQUIRED', toolName: 'github_list_repositories' });
  assert.equal(diagnosis.category, 'authentication_required');
  assert.equal(diagnosis.provider, 'github');
  assert.equal(diagnosis.action, 'reconnect');
  assert.equal(diagnosis.safeToRetry, true);
  assert.equal(diagnosis.stopCurrentPath, true);
});

test('GitHub authorization and server configuration failures are not confused with login', () => {
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_PERMISSION_DENIED' }).category, 'authorization_required');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_CONTENTS_WRITE_UNAVAILABLE' }).category, 'authorization_required');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_REPOSITORY_NOT_GRANTED' }).action, 'grant_repository');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_ACCOUNT_SELECTION_REQUIRED' }).action, 'select_account');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_OAUTH_NOT_CONFIGURED' }).category, 'integration_not_configured');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_OAUTH_NOT_CONFIGURED' }).safeToRetry, false);
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_CONNECTION_CREDENTIAL_INVALID' }).action, 'reconnect');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_PROVIDER_CONFIGURATION_INVALID' }).category, 'integration_not_configured');
  assert.equal(classifyExecutionBlocker({ code: 'GITHUB_API_REQUEST_FAILED' }).category, 'transient_failure');
});

test('a recovered browser session requires a fresh observation instead of repeating the last action', () => {
  const diagnosis = classifyExecutionBlocker({ code: 'BROWSER_SESSION_RECOVERED', toolName: 'browser_act' });
  assert.equal(diagnosis.category, 'browser_session_failure');
  assert.equal(diagnosis.action, 'recover_and_reobserve');
  assert.equal(diagnosis.safeToRetry, true);
  const instruction = buildExecutionRecoveryInstruction({
    toolName: 'browser_act',
    diagnosis,
    availableTools: ['browser_snapshot', 'search_web']
  });
  const envelope = recoveryEnvelope(instruction);
  assert.equal(envelope.category, 'browser_session_failure');
  assert.deepEqual(envelope.allowed_actions, ['recover_and_reobserve']);
  assert.match(envelope.hint, /fresh browser_snapshot/);
  assert.match(envelope.hint, /Do not blindly repeat the previous action/);
});

test('blocked shell/container execution selects a different capability without retrying shell', () => {
  const diagnosis = classifyExecutionBlocker({ code: 'SHELL_EXECUTION_BLOCKED', toolName: 'terminal_exec' });
  assert.equal(diagnosis.category, 'capability_unavailable');
  assert.equal(diagnosis.action, 'select_alternative_tool');
  assert.equal(diagnosis.safeToRetry, false);
});

test('recovery instruction is grounded in the actual available tool list', () => {
  const instruction = buildExecutionRecoveryInstruction({
    toolName: 'terminal_exec',
    diagnosis: classifyExecutionBlocker({ code: 'SHELL_EXECUTION_BLOCKED', toolName: 'terminal_exec' }),
    availableTools: ['web_read', 'workspace_search', 'terminal_exec', 'invalid name'],
    missingCapabilities: ['process.execute']
  });
  const envelope = recoveryEnvelope(instruction);
  assert.equal(envelope.category, 'capability_unavailable');
  assert.match(envelope.hint, /Do not call the same unavailable or failed tool again/);
  assert.deepEqual(envelope.available_alternatives, ['web_read', 'workspace_search']);
  assert.deepEqual(envelope.missing_capabilities, ['process.execute']);
  assert.equal(envelope.available_alternatives.includes('terminal_exec'), false);
});

test('unclassified diagnostics remain non-retryable and do not infer provider access', () => {
  const diagnosis = classifyExecutionBlocker({ code: 'SOMETHING_UNKNOWN' });
  assert.equal(diagnosis.category, 'unclassified_failure');
  assert.equal(diagnosis.provider, null);
  assert.equal(diagnosis.safeToRetry, false);
});

test('new timeout and unavailable codes are classified from evidence instead of a static set', () => {
  assert.equal(classifyExecutionBlocker({ code: 'WORKSPACE_INDEX_TIMEOUT' }).category, 'transient_failure');
  assert.equal(classifyExecutionBlocker({ code: 'ASSET_PIPELINE_NOT_READY' }).category, 'capability_unavailable');
});

test('invalid arguments can be corrected while transient errors require bounded retry', () => {
  const invalid = classifyExecutionBlocker({ code: 'TOOL_ARGUMENTS_INVALID' });
  assert.equal(invalid.category, 'invalid_arguments');
  assert.match(recoveryEnvelope(buildExecutionRecoveryInstruction({ toolName: 'workspace_search', diagnosis: invalid })).hint, /corrected call to this same tool is allowed/i);
  const transient = classifyExecutionBlocker({ code: 'NETWORK_TIMEOUT' });
  assert.equal(transient.category, 'transient_failure');
  assert.match(recoveryEnvelope(buildExecutionRecoveryInstruction({ toolName: 'web_read', diagnosis: transient })).hint, /at most one bounded retry/i);
});

test('natural-language shell blocked errors are classified as unavailable execution capability', () => {
  const diagnosis = classifyExecutionBlocker({
    code: 'TOOL_EXECUTION_FAILED',
    toolName: 'terminal_exec',
    message: 'The shell is blocked'
  });
  assert.equal(diagnosis.category, 'capability_unavailable');
  assert.equal(diagnosis.action, 'select_alternative_tool');
});

 test('unknown mutation outcomes require reconciliation rather than transient retry', () => {
  for (const toolRisk of ['write', 'external', null]) {
    const diagnosis = classifyExecutionBlocker({ code: 'NETWORK_TIMEOUT', outcomeStatus: 'unknown', toolRisk });
    assert.equal(diagnosis.category, 'outcome_unknown');
    assert.equal(diagnosis.safeToRetry, false);
    assert.equal(diagnosis.action, 'reconcile_operation');
    const envelope = recoveryEnvelope(buildExecutionRecoveryInstruction({ diagnosis }));
    assert.equal(envelope.category, 'outcome_unknown');
    assert.deepEqual(envelope.allowed_actions, ['reconcile_operation']);
    assert.match(envelope.hint, /Reconcile the exact prior operation/);
    assert.doesNotMatch(envelope.hint, /at most one bounded retry/);
  }
  assert.equal(classifyExecutionBlocker({ code: 'NETWORK_TIMEOUT', outcomeStatus: 'unknown', toolRisk: 'read' }).category, 'transient_failure');
});

test('transport failures after invocation do not establish that a mutation failed', () => {
  for (const code of ['NETWORK_TIMEOUT', 'UPSTREAM_TIMEOUT', 'GITHUB_API_REQUEST_FAILED']) {
    assert.equal(classifyExecutionBlocker({ code, outcomeStatus: 'failed', toolRisk: 'write' }).category, 'outcome_unknown');
    assert.equal(classifyExecutionBlocker({ code, outcomeStatus: 'failed', toolRisk: 'read' }).category, 'transient_failure');
    assert.equal(classifyExecutionBlocker({ code, outcomeStatus: 'blocked', toolRisk: 'write' }).category, 'transient_failure');
  }
});

test('a GitHub rate limit before any write stays retryable and does not lock later mutations', () => {
  const diagnosis = classifyExecutionBlocker({
    code: 'GITHUB_RATE_LIMITED', outcomeStatus: 'failed', toolRisk: 'write', sideEffect: 'none'
  });
  assert.equal(diagnosis.category, 'blocked_before_side_effect');
  assert.equal(diagnosis.safeToRetry, true);
});
