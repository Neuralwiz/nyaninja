import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const MISSION_GIT_WORKSPACE_GROUP_SCHEMA = 'nyaninja/mission-git-workspace-group/v1';
export const MISSION_GIT_WORKSPACE_STATES = Object.freeze([
  'requested', 'provisioning', 'ready', 'running', 'verifying',
  'candidate_ready', 'failed', 'unknown', 'stopped', 'archived'
]);

const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
function validRepository(value) {
  return typeof value === 'string' && REPOSITORY.test(value) &&
    value.split('/').every(part => part !== '.' && part !== '..');
}
const PROFILE = new Set(['repair', 'feature', 'performance', 'security', 'research']);
// Capability allowlist, not a denylist: unknown permissions must never become authority by typo or extension.
const ALLOWED_CANDIDATE_PERMISSIONS = new Set([
  'evidence.read', 'runner.execute', 'workspace.read', 'workspace.write',
  'workspace.snapshot.write', 'git.workspace.read', 'git.workspace.write'
]);
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};
const validText = (value, pattern, code, max = 160) => {
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) fail(code);
  return value;
};
function containsSecretMaterial(value, path = '') {
  if (!isRecord(value) && !Array.isArray(value)) return false;
  for (const [key, child] of Object.entries(value)) {
    if (/(?:secret|password|token|private.?key|credential|access.?key)/i.test(key)) return true;
    if (containsSecretMaterial(child, path + '/' + key)) return true;
  }
  return false;
}

/**
 * Create a reproducible workspace-group contract for one parent Mission.
 * This is a pure manifest: a trusted runtime must still provision containers,
 * clone Git repositories, broker credentials and persist lifecycle receipts.
 */
export function createMissionGitWorkspaceGroup(input = {}) {
  if (!isRecord(input) || containsSecretMaterial(input)) fail('MISSION_GIT_WORKSPACE_SECRET_MATERIAL_FORBIDDEN');
  const missionId = validText(input.missionId, ID, 'MISSION_GIT_WORKSPACE_MISSION_INVALID');
  const projectId = validText(input.projectId, ID, 'MISSION_GIT_WORKSPACE_PROJECT_INVALID');
  const parentInstanceId = validText(input.parentInstanceId, ID, 'MISSION_GIT_WORKSPACE_PARENT_INVALID');
  const groupId = validText(input.groupId, ID, 'MISSION_GIT_WORKSPACE_GROUP_ID_INVALID');
  if (!validRepository(input.repository)) fail('MISSION_GIT_WORKSPACE_REPOSITORY_INVALID');
  const repository = input.repository;
  const baseSha = validText(input.baseSha, SHA, 'MISSION_GIT_WORKSPACE_BASE_SHA_INVALID', 64).toLowerCase();
  const toolchainDigest = validText(input.toolchainDigest, /^[a-f0-9]{64}$/, 'MISSION_GIT_WORKSPACE_TOOLCHAIN_DIGEST_INVALID');
  const createdAt = input.createdAt;
  const expiresAt = input.expiresAt;
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(expiresAt) ||
      createdAt < 1 || expiresAt <= createdAt || expiresAt - createdAt > 24 * 60 * 60 * 1000) {
    fail('MISSION_GIT_WORKSPACE_EXPIRY_INVALID');
  }
  const budget = input.budget;
  if (!isRecord(budget) || !Number.isSafeInteger(budget.maxCostUnits) ||
      budget.maxCostUnits < 1 || budget.maxCostUnits > 100000000 ||
      !Number.isSafeInteger(budget.maxWallMs) || budget.maxWallMs < 1 ||
      budget.maxWallMs > 60 * 60 * 1000 || !Number.isSafeInteger(budget.maxParallelism) ||
      budget.maxParallelism < 1 || budget.maxParallelism > 4) {
    fail('MISSION_GIT_WORKSPACE_BUDGET_INVALID');
  }
  const candidates = input.candidates;
  if (!Array.isArray(candidates) || candidates.length < 2 || candidates.length > 4 ||
      budget.maxParallelism > candidates.length) fail('MISSION_GIT_WORKSPACE_CANDIDATES_INVALID');
  const candidateIds = new Set(), instanceIds = new Set();
  const normalizedCandidates = candidates.map(candidate => {
    if (!isRecord(candidate) || containsSecretMaterial(candidate)) fail('MISSION_GIT_WORKSPACE_CANDIDATE_INVALID');
    const candidateId = validText(candidate.candidateId, ID, 'MISSION_GIT_WORKSPACE_CANDIDATE_ID_INVALID');
    const instanceId = validText(candidate.instanceId, ID, 'MISSION_GIT_WORKSPACE_INSTANCE_ID_INVALID');
    const profile = validText(candidate.profile, /^[a-z]+$/, 'MISSION_GIT_WORKSPACE_PROFILE_INVALID');
    if (!PROFILE.has(profile)) fail('MISSION_GIT_WORKSPACE_PROFILE_INVALID');
    if (candidateId === 'baseline' || candidateIds.has(candidateId) ||
        instanceIds.has(instanceId) || instanceId === parentInstanceId) {
      fail('MISSION_GIT_WORKSPACE_CANDIDATE_IDENTITY_NOT_UNIQUE');
    }
    candidateIds.add(candidateId);
    instanceIds.add(instanceId);
    const permissions = candidate.permissions;
    if (!Array.isArray(permissions) || permissions.length < 1 || permissions.length > 24 ||
        permissions.some(permission => typeof permission !== 'string' ||
          !/^[a-z][a-z0-9_.-]{1,95}$/.test(permission)) ||
        new Set(permissions).size !== permissions.length ||
        permissions.some(permission => !ALLOWED_CANDIDATE_PERMISSIONS.has(permission))) {
      fail('MISSION_GIT_WORKSPACE_PERMISSION_PROFILE_INVALID');
    }
    const sortedPermissions = [...permissions].sort();
    return {
      candidateId, instanceId, profile,
      hypothesis: validText(candidate.hypothesis, /^[\s\S]{1,1000}$/, 'MISSION_GIT_WORKSPACE_HYPOTHESIS_INVALID', 1000),
      permissions: sortedPermissions,
      workspaceKey: sha256(canonicalJson({ schema: 'nyaninja/mission-git-workspace-key/v1', projectId, missionId, repository, groupId, candidateId, instanceId, baseSha, toolchainDigest }))
    };
  });
  const manifest = {
    schema: MISSION_GIT_WORKSPACE_GROUP_SCHEMA,
    missionId, projectId, parentInstanceId, groupId, repository, baseSha,
    toolchainDigest, createdAt, expiresAt,
    budget: {
      maxCostUnits: budget.maxCostUnits,
      maxWallMs: budget.maxWallMs,
      maxParallelism: budget.maxParallelism
    },
    candidates: normalizedCandidates
  };
  const manifestDigest = sha256(canonicalJson(manifest));
  return freeze({ ...manifest, manifestDigest });
}

export function verifyMissionGitWorkspaceGroup(group) {
  if (!isRecord(group) || group.schema !== MISSION_GIT_WORKSPACE_GROUP_SCHEMA ||
      !Array.isArray(group.candidates) || typeof group.manifestDigest !== 'string') return false;
  const { manifestDigest, ...manifest } = group;
  return SHA.test(group.baseSha ?? '') &&
    sha256(canonicalJson(manifest)) === manifestDigest;
}

const TRANSITIONS = Object.freeze({
  requested: new Set(['provisioning', 'stopped', 'failed']),
  provisioning: new Set(['ready', 'failed', 'unknown', 'stopped']),
  ready: new Set(['running', 'stopped', 'failed']),
  running: new Set(['verifying', 'candidate_ready', 'failed', 'unknown', 'stopped']),
  verifying: new Set(['candidate_ready', 'failed', 'unknown', 'stopped']),
  candidate_ready: new Set(['archived', 'stopped']),
  failed: new Set(['archived']),
  unknown: new Set(['stopped', 'archived']),
  stopped: new Set(['archived']),
  archived: new Set()
});

/** Pure lifecycle guard; durable storage and lease fencing remain runtime duties. */
export function transitionMissionGitWorkspaceState({ from, to, now, expiresAt } = {}) {
  if (!MISSION_GIT_WORKSPACE_STATES.includes(from) ||
      !MISSION_GIT_WORKSPACE_STATES.includes(to) ||
      !Number.isSafeInteger(now) || now < 1 ||
      !Number.isSafeInteger(expiresAt) || expiresAt < 1) fail('MISSION_GIT_WORKSPACE_TRANSITION_INPUT_INVALID');
  if (now >= expiresAt && !['stopped', 'archived'].includes(to)) {
    fail('MISSION_GIT_WORKSPACE_EXPIRED');
  }
  if (!TRANSITIONS[from].has(to)) fail('MISSION_GIT_WORKSPACE_TRANSITION_INVALID');
  return Object.freeze({ from, to, at: now, expired: now >= expiresAt });
}
