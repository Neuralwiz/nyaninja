/**
 * Causal tool/execution outcome classification.
 * Distinguishes blocked-before-side-effect, authorization, rejection, confirmed
 * failure, unknown writes, completed writes and independent verification.
 * This never grants permission or retries an action.
 */

const CODE = /^[A-Z0-9_:-]{1,120}$/;

export const CAUSAL_OUTCOME_STATES = Object.freeze([
  'blocked_before_side_effect',
  'authorization_blocked',
  'rejected',
  'failed',
  'outcome_unknown',
  'completed',
  'verified'
]);

const PRE_SIDE_EFFECT = new Set([
  'GITHUB_RATE_LIMITED',
  'GITHUB_TOKEN_REAUTH_REQUIRED',
  'GITHUB_CONNECTION_NOT_FOUND',
  'GITHUB_OAUTH_STATE_INVALID',
  'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN',
  'GITHUB_ACCOUNT_IDENTITY_MISMATCH',
  'GITHUB_CONNECTION_CREDENTIAL_INVALID',
  'GITHUB_REPOSITORY_NOT_GRANTED',
  'GITHUB_PERMISSION_DENIED',
  'GITHUB_CONTENTS_WRITE_UNAVAILABLE',
  'GITHUB_OAUTH_NOT_CONFIGURED',
  'GITHUB_ACCOUNT_ID_INVALID',
  'GITHUB_ACCOUNT_SELECTION_REQUIRED',
  'LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED',
  'BOUND_EXECUTION_TASK_IDENTITY_REQUIRED',
  'BOUND_EXECUTION_IDENTITY_INVALID',
  'TOOL_ARGUMENTS_INVALID',
  'ARGUMENTS_MUST_BE_OBJECT',
  'PROJECT_ACCESS_POLICY_DENIED',
  'CLOUDFLARE_OPS_WRITE_FORBIDDEN',
  'OWNER_APPROVAL_REQUIRED',
  'TASK_POLICY_DENIED',
  'PROTECTED_PATH',
  'OUTSIDE_ALLOWED_WRITE_PATHS',
  'WRITE_SCOPE_EMPTY',
  'LABORATORY_WRITE_SCOPE_DENIED',
  'LABORATORY_CONSTRUCT_INPUT_INVALID',
  'MISSION_TOOL_ARGUMENTS_INVALID',
  'BLENDER_OPERATION_UNKNOWN',
  'BLENDER_OPERATIONS_INVALID',
  'BLENDER_OPERATION_ARGS_INVALID',
  'BLENDER_OPERATION_ARGS_TOO_LARGE',
  'BLENDER_VIEW_INVALID',
  'BLENDER_SCRIPT_PATH_INVALID',
  'BLENDER_SCRIPT_FORBIDDEN',
  'BLENDER_SCRIPT_TOO_LARGE',
  'BLENDER_SCENE_STATE_CONFLICT',
  'BLENDER_EXPECTED_SCENE_INVALID',
  'BLENDER_VERIFICATION_SAVE_FORBIDDEN',
  'APPLICATION_ARGUMENTS_INVALID',
  'APPLICATION_UNSUPPORTED'
]);

const AUTHORIZATION = new Set([
  'GITHUB_TOKEN_REAUTH_REQUIRED',
  'GITHUB_CONNECTION_NOT_FOUND',
  'GITHUB_OAUTH_STATE_INVALID',
  'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN',
  'GITHUB_ACCOUNT_IDENTITY_MISMATCH',
  'GITHUB_CONNECTION_CREDENTIAL_INVALID',
  'GITHUB_REPOSITORY_NOT_GRANTED',
  'GITHUB_PERMISSION_DENIED',
  'GITHUB_CONTENTS_WRITE_UNAVAILABLE',
  'GITHUB_ACCOUNT_SELECTION_REQUIRED',
  'PROJECT_ACCESS_POLICY_DENIED',
  'CLOUDFLARE_OPS_WRITE_FORBIDDEN',
  'OWNER_APPROVAL_REQUIRED',
  'TASK_POLICY_DENIED'
]);

const REJECTED = new Set([
  'TOOL_ARGUMENTS_INVALID',
  'ARGUMENTS_MUST_BE_OBJECT',
  'GITHUB_ACCOUNT_ID_INVALID',
  'LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED',
  'BOUND_EXECUTION_TASK_IDENTITY_REQUIRED',
  'BOUND_EXECUTION_IDENTITY_INVALID',
  'PROTECTED_PATH',
  'OUTSIDE_ALLOWED_WRITE_PATHS',
  'WRITE_SCOPE_EMPTY',
  'LABORATORY_WRITE_SCOPE_DENIED',
  'LABORATORY_CONSTRUCT_INPUT_INVALID',
  'MISSION_TOOL_ARGUMENTS_INVALID',
  'BLENDER_OPERATION_UNKNOWN',
  'BLENDER_OPERATIONS_INVALID',
  'BLENDER_OPERATION_ARGS_INVALID',
  'APPLICATION_ARGUMENTS_INVALID',
  'APPLICATION_UNSUPPORTED'
]);

function safeCode(value) {
  return typeof value === 'string' && CODE.test(value) ? value : 'TOOL_EXECUTION_FAILED';
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Classify a causal execution outcome into one of the seven required states.
 */
export function classifyCausalOutcome({
  code = null,
  toolRisk = null,
  outcomeStatus = null,
  sideEffect = null,
  verification = null,
  writeConfirmed = false
} = {}) {
  const reason = safeCode(code);
  const writeLike = toolRisk !== 'read';
  const noSideEffect = sideEffect === 'none' || sideEffect === 'not_started' ||
    (PRE_SIDE_EFFECT.has(reason) && sideEffect !== 'started' && outcomeStatus !== 'unknown');

  if (verification === 'passed' || outcomeStatus === 'verified') {
    return Object.freeze({
      state: 'verified', reason, safeToRetry: false, locksWrites: false, reconcileRequired: false
    });
  }
  if (writeConfirmed === true || outcomeStatus === 'completed' || outcomeStatus === 'ok') {
    return Object.freeze({
      state: 'completed', reason, safeToRetry: false, locksWrites: false, reconcileRequired: false
    });
  }
  if (outcomeStatus === 'unknown' && writeLike && sideEffect !== 'none') {
    return Object.freeze({
      state: 'outcome_unknown', reason, safeToRetry: false, locksWrites: true, reconcileRequired: true
    });
  }
  if (AUTHORIZATION.has(reason)) {
    return Object.freeze({
      state: 'authorization_blocked', reason, safeToRetry: true, locksWrites: false, reconcileRequired: false
    });
  }
  if (REJECTED.has(reason) || reason === 'TOOL_ARGUMENTS_INVALID') {
    return Object.freeze({
      state: 'rejected', reason, safeToRetry: true, locksWrites: false, reconcileRequired: false
    });
  }
  if (noSideEffect) {
    return Object.freeze({
      state: 'blocked_before_side_effect', reason, safeToRetry: true, locksWrites: false, reconcileRequired: false
    });
  }
  if (outcomeStatus === 'failed' || outcomeStatus === 'error') {
    if (writeLike && sideEffect !== 'none' && sideEffect !== 'not_started' && sideEffect !== 'started') {
      return Object.freeze({
        state: 'outcome_unknown', reason, safeToRetry: false, locksWrites: true, reconcileRequired: true
      });
    }
    return Object.freeze({
      state: 'failed', reason, safeToRetry: false, locksWrites: false, reconcileRequired: false
    });
  }
  return Object.freeze({
    state: 'failed', reason, safeToRetry: false, locksWrites: false, reconcileRequired: false
  });
}

export function causalOutcomeFromReceipt(entry) {
  const output = isRecord(entry?.output) ? entry.output : {};
  return classifyCausalOutcome({
    code: output.failureCode ?? output.error ?? output.reason ?? output.publicError ?? null,
    toolRisk: output.effectRisk ?? null,
    outcomeStatus: entry?.status ?? output.status ?? null,
    sideEffect: output.effectState === 'reconciliation_required' ? 'started'
      : output.effectState === 'not_applied' || output.sideEffect === 'none' ? 'none' : null,
    verification: output.verification ?? entry?.verification ?? null,
    writeConfirmed: entry?.status === 'ok' && output.effectRisk !== 'read'
  });
}

export function isPreSideEffectFailure({ code, sideEffect = null, outcomeStatus = null } = {}) {
  const reason = safeCode(code);
  if (outcomeStatus === 'unknown') return false;
  if (sideEffect === 'started') return false;
  return sideEffect === 'none' || sideEffect === 'not_started' || PRE_SIDE_EFFECT.has(reason);
}
