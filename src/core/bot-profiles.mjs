import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const fail = code => { throw new Error(code); };
const PROFILE_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const CAPABILITY_ID = /^[a-z][a-z0-9._-]{1,63}$/;
const PERMISSION_ID = /^[a-z][a-z0-9._:-]{1,95}$/;
const DEFAULT_BOT_LIMITS = Object.freeze({ maxParallelTasks: 1, maxModelCostMicroUsd: 250_000, maxExecutionMs: 180_000, maxSteps: 12, maxOutputBytes: 64 * 1024 });
export const ENGINEERING_BOT_PROFILE_TEMPLATE = Object.freeze({
  id: 'engineering',
  role: 'Engineering Bot',
  description: 'Inspects repository and workspace evidence, prepares bounded changes in isolated task snapshots, and returns hash-bound change evidence for Operator review.',
  mode: 'mission_worker',
  maxRisk: 'write',
  workspaceScope: 'task_snapshot',
  independentReviewRequired: true
});
function normalizeBotLimits(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Number.isInteger(value.maxParallelTasks) || value.maxParallelTasks < 1 || value.maxParallelTasks > 4 ||
      !Number.isSafeInteger(value.maxModelCostMicroUsd) || value.maxModelCostMicroUsd < 1 || value.maxModelCostMicroUsd > 5_000_000 ||
      !Number.isInteger(value.maxExecutionMs) || value.maxExecutionMs < 1_000 || value.maxExecutionMs > 900_000 ||
      !Number.isInteger(value.maxSteps) || value.maxSteps < 1 || value.maxSteps > 64 ||
      !Number.isInteger(value.maxOutputBytes) || value.maxOutputBytes < 1_024 || value.maxOutputBytes > 64 * 1024) fail('MISSION_BOT_PROFILE_LIMITS_INVALID');
  return Object.freeze({ maxParallelTasks: value.maxParallelTasks, maxModelCostMicroUsd: value.maxModelCostMicroUsd,
    maxExecutionMs: value.maxExecutionMs, maxSteps: value.maxSteps, maxOutputBytes: value.maxOutputBytes });
}

/** Parse the one trusted Worker configuration shared by the Mission DO and Operator. */
export function parseBotProfilesConfig(encoded) {
  if (encoded == null || encoded === '') return [];
  if (typeof encoded !== 'string' || encoded.length > 64 * 1024) fail('MISSION_BOT_PROFILES_CONFIG_INVALID');
  let profiles;
  try { profiles = JSON.parse(encoded); } catch { fail('MISSION_BOT_PROFILES_CONFIG_INVALID'); }
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 32) fail('MISSION_BOT_PROFILES_CONFIG_INVALID');
  normalizeBotProfiles(profiles);
  return profiles;
}

/**
 * Validate operator-owned bot contracts. A profile is a task-worker identity,
 * not a tool, permission grant, independent verifier or autonomous runtime.
 */
export function normalizeBotProfiles(profiles = []) {
  if (!Array.isArray(profiles) || profiles.length > 32) fail('MISSION_BOT_PROFILES_INVALID');
  const seen = new Set();
  return profiles.map(profile => {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile) ||
        !PROFILE_ID.test(profile.id || '') ||
        typeof profile.version !== 'string' || !profile.version.trim() || profile.version.length > 64 ||
        typeof profile.role !== 'string' || !profile.role.trim() || profile.role.length > 80 ||
        typeof profile.description !== 'string' || !profile.description.trim() || profile.description.length > 400 ||
        profile.mode !== 'mission_worker' ||
        !Object.hasOwn(RISK, profile.maxRisk) ||
        !Array.isArray(profile.capabilities) || profile.capabilities.length < 1 || profile.capabilities.length > 32 ||
        !Array.isArray(profile.permissions) || profile.permissions.length > 32 ||
        profile.permissions.some(value => typeof value !== 'string' || !PERMISSION_ID.test(value)) ||
        new Set(profile.permissions).size !== profile.permissions.length ||
        (profile.workspaceScope !== undefined && !['none', 'task_snapshot'].includes(profile.workspaceScope)) ||
        (profile.limits !== undefined && (!profile.limits || typeof profile.limits !== 'object' || Array.isArray(profile.limits))) ||
        (profile.independentReviewRequired !== undefined && profile.independentReviewRequired !== true)) {
      fail('MISSION_BOT_PROFILE_INVALID');
    }
    const key = profile.id + '@' + profile.version;
    if (seen.has(key)) fail('MISSION_BOT_PROFILE_DUPLICATE');
    seen.add(key);
    const capabilityKeys = new Set();
    const capabilities = profile.capabilities.map(capability => {
      if (!capability || typeof capability !== 'object' || Array.isArray(capability) ||
          !CAPABILITY_ID.test(capability.id || '') ||
          typeof capability.version !== 'string' || !capability.version.trim() || capability.version.length > 64) {
        fail('MISSION_BOT_PROFILE_CAPABILITY_INVALID');
      }
      const capabilityKey = capability.id + '@' + capability.version;
      if (capabilityKeys.has(capabilityKey)) fail('MISSION_BOT_PROFILE_CAPABILITY_DUPLICATE');
      capabilityKeys.add(capabilityKey);
      return Object.freeze({ id: capability.id, version: capability.version });
    }).sort((left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version));
    const workspaceScope = profile.workspaceScope ?? (profile.maxRisk === 'write' ? 'task_snapshot' : 'none');
    if (profile.maxRisk === 'write' && workspaceScope !== 'task_snapshot') fail('MISSION_BOT_PROFILE_WORKSPACE_SCOPE_INVALID');
    if (profile.maxRisk === 'read' && workspaceScope !== 'none') fail('MISSION_BOT_PROFILE_WORKSPACE_SCOPE_INVALID');
    return Object.freeze({
      id: profile.id,
      version: profile.version,
      role: profile.role.trim(),
      description: profile.description.trim(),
      mode: profile.mode,
      maxRisk: profile.maxRisk,
      capabilities: Object.freeze(capabilities),
      permissions: Object.freeze([...profile.permissions].sort()),
      workspaceScope,
      ...(profile.limits !== undefined ? { limits: normalizeBotLimits(profile.limits) } : {}),
      independentReviewRequired: true
    });
  });
}

/**
 * Digest only the profile versions assigned to one committed Mission.
 * Unrelated profile edits do not invalidate that mission; edits to an assigned
 * profile under the same ID/version do.
 */
export function botProfileAssignmentsDigest(profiles = [], assignments = []) {
  const trusted = normalizeBotProfiles(profiles);
  if (!Array.isArray(assignments) || assignments.length > 24) fail('MISSION_BOT_ASSIGNMENTS_INVALID');
  const selected = new Map();
  for (const assignment of assignments) {
    if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment) ||
        !PROFILE_ID.test(assignment.id || '') ||
        typeof assignment.version !== 'string' || !assignment.version.trim()) {
      fail('MISSION_BOT_ASSIGNMENT_INVALID');
    }
    const key = assignment.id + '@' + assignment.version;
    if (selected.has(key)) continue;
    const profile = trusted.find(item => item.id === assignment.id && item.version === assignment.version);
    if (!profile) fail('MISSION_BOT_PROFILE_NOT_REGISTERED');
    selected.set(key, profile);
  }
  const snapshot = [...selected.values()].map(profile => ({
    ...profile,
    capabilities: profile.capabilities.map(item => ({ ...item })),
    permissions: [...profile.permissions]
  })).sort((left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version));
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
}

export function resolveBotProfile(profiles, assignment, task) {
  if (assignment === undefined || assignment === null) return null;
  if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment) ||
      !PROFILE_ID.test(assignment.id || '') ||
      typeof assignment.version !== 'string' || !assignment.version.trim()) {
    fail('MISSION_BOT_ASSIGNMENT_INVALID');
  }
  const profile = profiles.find(item => item.id === assignment.id && item.version === assignment.version);
  if (!profile) fail('MISSION_BOT_PROFILE_NOT_REGISTERED');
  if (profile.mode !== 'mission_worker') fail('MISSION_BOT_PROFILE_MODE_INVALID');
  const capability = task?.capability;
  if (!profile.capabilities.some(item => item.id === capability?.id && item.version === capability?.version)) {
    fail('MISSION_BOT_CAPABILITY_NOT_ALLOWED');
  }
  if (!Object.hasOwn(RISK, task?.risk) || RISK[task.risk] > RISK[profile.maxRisk]) {
    fail('MISSION_BOT_RISK_EXCEEDS_PROFILE');
  }
  if (!Array.isArray(task?.permissions) || task.permissions.some(permission => !profile.permissions.includes(permission))) {
    fail('MISSION_BOT_PERMISSION_EXCEEDS_PROFILE');
  }
  if ((task.risk === 'write' || task.risk === 'external') && profile.workspaceScope !== 'task_snapshot' && task.risk === 'write') {
    fail('MISSION_BOT_WORKSPACE_SCOPE_INVALID');
  }
  return profile;
}


/** Conservative defaults for legacy profiles; explicit limits are immutable profile data. */
export function resolveBotProfileLimits(profile) {
  if (!profile || typeof profile !== 'object') fail('MISSION_BOT_PROFILE_LIMITS_INVALID');
  return profile.limits ? normalizeBotLimits(profile.limits) : DEFAULT_BOT_LIMITS;
}

/** Deterministic least-privilege assignment using exact trusted capability versions. */
export function selectBotProfileForTask(profiles = [], task) {
  const trusted = normalizeBotProfiles(profiles);
  const candidates = [];
  for (const profile of trusted) {
    try { resolveBotProfile(trusted, { id: profile.id, version: profile.version }, task); candidates.push(profile); }
    catch {}
  }
  candidates.sort((left, right) =>
    RISK[left.maxRisk] - RISK[right.maxRisk] ||
    left.permissions.length - right.permissions.length ||
    left.capabilities.length - right.capabilities.length ||
    left.id.localeCompare(right.id) || left.version.localeCompare(right.version));
  return candidates[0] ?? null;
}


/**
 * Create a safe Engineering Bot profile from exact capabilities and permissions
 * already configured by the Operator. This is a template factory, not an
 * auto-registration path and it never invents capability IDs or tool grants.
 */
export function createEngineeringBotProfile({
  version, capabilities, permissions, id = ENGINEERING_BOT_PROFILE_TEMPLATE.id,
  limits = DEFAULT_BOT_LIMITS
} = {}) {
  return normalizeBotProfiles([{
    ...ENGINEERING_BOT_PROFILE_TEMPLATE, id, version, capabilities, permissions, limits
  }])[0];
}
