/**
 * Executable stewardship authority. Prompt text is not a security boundary.
 * The steward may observe by default and cannot enlarge its own authority.
 */
import { authorizeWrite, WRITE_POLICY_SCHEMA } from './write-scope.mjs';

export const STEWARDSHIP_POLICY_SCHEMA = 'nyaninja/stewardship-policy/v1';
export const STEWARDSHIP_STAGES = Object.freeze(['observation', 'analysis', 'engineering', 'integration']);
export const STEWARDSHIP_ACTOR = Object.freeze({ kind: 'system', id: 'repository-steward' });

const STAGE_RANK = Object.freeze({
  observation: 0,
  analysis: 1,
  engineering: 2,
  integration: 3
});

const STEWARD_PROTECTED_PATHS = Object.freeze([
  String.raw`(^|\/)wrangler\.(?:toml|jsonc?)$`,
  String.raw`(^|\/)src\/policy(?:\/|$)`,
  String.raw`(^|\/)src\/runner\/(?:worker-environment|github-webhook-http|github-event-admission-store|github-app-installation)\.mjs$`,
  String.raw`(^|\/)src\/core\/durable-object-mission-(?:cost|work)-budget-store\.mjs$`,
  String.raw`(^|\/)src\/core\/durable-object-game-asset-budget-store\.mjs$`,
  String.raw`(^|\/)src\/runner\/(?:project-connection-vault|project-secret-vault|github-connection-credentials)\.mjs$`,
  String.raw`(^|\/)src\/policy\/(?:steward-capability|stewardship-policy|write-scope)\.mjs$`,
  String.raw`(^|\/)src\/core\/(?:requirement-contract|mission-integrity-invariants)\.mjs$`,
  String.raw`(^|\/)docs\/operations\/production-worker\.md$`,
  String.raw`(^|\/)scripts\/(?:deploy|await-github-ci)\.mjs$`,
  String.raw`(^|\/)\.github\/workflows(?:\/|$)`
].map(pattern => new RegExp(pattern, 'i')));

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function normalizeStewardshipStage(value) {
  return STEWARDSHIP_STAGES.includes(value) ? value : 'observation';
}

export function stewardshipStageAtLeast(stage, minimum) {
  return (STAGE_RANK[normalizeStewardshipStage(stage)] ?? 0) >= (STAGE_RANK[minimum] ?? 99);
}

export function defaultStewardshipPolicy() {
  return Object.freeze({
    schema: STEWARDSHIP_POLICY_SCHEMA,
    stage: 'observation',
    admitMissions: false,
    allowMutations: false,
    allowPullRequests: false,
    allowMerge: false,
    allowBranchDeletion: false,
    allowProductionDeploy: false
  });
}

export function parseStewardshipPolicy(input = {}) {
  const defaults = defaultStewardshipPolicy();
  if (input == null || input === '') return defaults;
  const value = typeof input === 'string' ? safeJson(input) : input;
  if (!isRecord(value)) return defaults;
  const stage = normalizeStewardshipStage(value.stage);
  return Object.freeze({
    schema: STEWARDSHIP_POLICY_SCHEMA,
    stage,
    admitMissions: value.admitMissions === true && stewardshipStageAtLeast(stage, 'engineering'),
    allowMutations: value.allowMutations === true && stewardshipStageAtLeast(stage, 'engineering'),
    allowPullRequests: value.allowPullRequests === true && stewardshipStageAtLeast(stage, 'engineering'),
    allowMerge: false,
    allowBranchDeletion: false,
    allowProductionDeploy: false
  });
}

function safeJson(encoded) {
  try { return JSON.parse(encoded); }
  catch { return null; }
}

export function authorizeStewardWrite(filePath, policy = {}) {
  const baseline = authorizeWrite(filePath, policy.schema === WRITE_POLICY_SCHEMA ? policy : {
    schema: WRITE_POLICY_SCHEMA,
    allowedWritePaths: Array.isArray(policy.allowedWritePaths) ? policy.allowedWritePaths : []
  });
  if (!baseline.allowed) return baseline;
  if (STEWARD_PROTECTED_PATHS.some(pattern => pattern.test(baseline.path))) {
    return { allowed: false, path: baseline.path, reason: 'STEWARD_AUTHORITY_PATH' };
  }
  return baseline;
}

export function stewardMayAdmitMissions(policy) {
  const resolved = parseStewardshipPolicy(policy);
  return resolved.admitMissions === true && stewardshipStageAtLeast(resolved.stage, 'engineering');
}

export function stewardMayMutate(policy) {
  const resolved = parseStewardshipPolicy(policy);
  return resolved.allowMutations === true && stewardshipStageAtLeast(resolved.stage, 'engineering');
}
