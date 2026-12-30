/**
 * Continuous stewardship authority for observation-derived Missions.
 * A persisted admission identity is recoverable evidence, never a permanent
 * grant to create Missions, commit plans, claim tasks, or mutate externally.
 */
import { parseStewardshipPolicy, stewardMayAdmitMissions, stewardMayMutate } from '../policy/stewardship-policy.mjs';
import { findingStillPresent } from './repository-deterministic-analysis.mjs';

export const OBSERVATION_AUTHORITY_SCHEMA = 'nyaninja/observation-admission-authority/v1';

export function currentStewardshipPolicyFromEnv(env = {}) {
  let extra = {};
  if (typeof env?.GITHUB_STEWARDSHIP_POLICY_JSON === 'string' && env.GITHUB_STEWARDSHIP_POLICY_JSON) {
    try { extra = JSON.parse(env.GITHUB_STEWARDSHIP_POLICY_JSON); }
    catch { extra = {}; }
  }
  return parseStewardshipPolicy({
    ...extra,
    stage: env?.GITHUB_STEWARDSHIP_STAGE ?? extra.stage
  });
}

export function evaluateObservationAdmissionAuthority({
  policy,
  finding = null,
  projection = null,
  repository = null,
  boundRepository = null,
  budgetAvailable = false,
  mutation = false
} = {}) {
  const resolved = parseStewardshipPolicy(policy);
  const deny = (reason, extra = {}) => Object.freeze({
    schema: OBSERVATION_AUTHORITY_SCHEMA,
    authorized: false,
    mutationAuthorized: false,
    readOnlyRecovery: true,
    reason,
    stage: resolved.stage,
    ...extra
  });

  if (projection?.needsReconciliation === true) {
    return deny('GITHUB_RECONCILIATION_REQUIRED');
  }
  if (boundRepository && repository && boundRepository !== repository) {
    return deny('REPOSITORY_SCOPE_MISMATCH');
  }
  // Creating or mutating externally from an observation requires a concrete,
  // current repository binding. Omitting either identity cannot grant scope.
  if (mutation === true && (!repository || !boundRepository)) {
    return deny('REPOSITORY_SCOPE_UNVERIFIED');
  }
  if (mutation === true && (!finding || !projection)) {
    return deny('OBSERVATION_EVIDENCE_REQUIRED');
  }
  if (finding && projection && findingStillPresent(finding, projection) !== true && mutation) {
    return deny('OBSERVED_PROBLEM_RESOLVED');
  }
  if (!stewardMayAdmitMissions(resolved)) {
    return deny('STEWARDSHIP_ADMISSION_DISABLED');
  }
  if (mutation === true && !stewardMayMutate(resolved)) {
    return deny('STEWARDSHIP_MUTATION_DISABLED');
  }
  if (budgetAvailable !== true) {
    return deny('BUDGET_RESERVATION_UNAVAILABLE');
  }
  return Object.freeze({
    schema: OBSERVATION_AUTHORITY_SCHEMA,
    authorized: true,
    mutationAuthorized: mutation === true,
    readOnlyRecovery: true,
    reason: null,
    stage: resolved.stage
  });
}

export function isStewardMissionId(missionId) {
  return typeof missionId === 'string' && missionId.startsWith('steward-');
}
