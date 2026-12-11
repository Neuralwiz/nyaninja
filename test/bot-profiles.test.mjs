import test from 'node:test';
import assert from 'node:assert/strict';
import { botProfileAssignmentsDigest, normalizeBotProfiles, parseBotProfilesConfig, resolveBotProfile, resolveBotProfileLimits, selectBotProfileForTask, createEngineeringBotProfile } from '../src/core/bot-profiles.mjs';

const profile = {
  id: 'researcher',
  version: '1.0.0',
  role: 'Research specialist',
  description: 'Collects source-bound facts for the Operator.',
  mode: 'mission_worker',
  maxRisk: 'read',
  capabilities: [{ id: 'research', version: '1' }],
  permissions: ['web.read'],
  workspaceScope: 'none',
  independentReviewRequired: true
};

test('bot profiles are normalized as bounded immutable task-worker contracts', () => {
  const [normalized] = normalizeBotProfiles([profile]);
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.capabilities), true);
  assert.deepEqual(normalized.permissions, ['web.read']);
  assert.equal(normalized.mode, 'mission_worker');
  assert.equal(parseBotProfilesConfig(JSON.stringify([profile]))[0].id, 'researcher');
  assert.deepEqual(parseBotProfilesConfig(undefined), []);
});

test('bot profile resolution requires exact ID, version, capability, risk and permissions', () => {
  const profiles = normalizeBotProfiles([profile]);
  const task = { capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'] };
  assert.equal(resolveBotProfile(profiles, { id: 'researcher', version: '1.0.0' }, task).role, 'Research specialist');
  assert.throws(() => resolveBotProfile(profiles, { id: 'researcher', version: '2.0.0' }, task), /MISSION_BOT_PROFILE_NOT_REGISTERED/);
  assert.throws(() => resolveBotProfile(profiles, { id: 'researcher', version: '1.0.0' }, { ...task, risk: 'write' }), /MISSION_BOT_RISK_EXCEEDS_PROFILE/);
  assert.throws(() => resolveBotProfile(profiles, { id: 'researcher', version: '1.0.0' }, { ...task, permissions: ['workspace.write'] }), /MISSION_BOT_PERMISSION_EXCEEDS_PROFILE/);
  assert.throws(() => resolveBotProfile(profiles, { id: 'researcher', version: '1.0.0' }, { ...task, capability: { id: 'code', version: '1' } }), /MISSION_BOT_CAPABILITY_NOT_ALLOWED/);
});

test('write-capable bots are restricted to isolated task snapshots', () => {
  const writer = {
    ...profile,
    id: 'builder',
    role: 'Isolated builder',
    maxRisk: 'write',
    capabilities: [{ id: 'code', version: '1' }],
    permissions: ['workspace.write'],
    workspaceScope: 'task_snapshot'
  };
  assert.doesNotThrow(() => normalizeBotProfiles([writer]));
  assert.throws(() => normalizeBotProfiles([{ ...writer, workspaceScope: 'none' }]), /MISSION_BOT_PROFILE_WORKSPACE_SCOPE_INVALID/);
  const external = { ...profile, maxRisk: 'external' };
  assert.doesNotThrow(() => normalizeBotProfiles([external]));
});

test('bot profile configuration fails closed on malformed or duplicate profiles', () => {
  assert.throws(() => parseBotProfilesConfig('{broken'), /MISSION_BOT_PROFILES_CONFIG_INVALID/);
  assert.throws(() => normalizeBotProfiles([profile, profile]), /MISSION_BOT_PROFILE_DUPLICATE/);
  assert.throws(() => normalizeBotProfiles([{ ...profile, mode: 'autonomous-root' }]), /MISSION_BOT_PROFILE_INVALID/);
  assert.throws(() => normalizeBotProfiles([{ ...profile, independentReviewRequired: false }]), /MISSION_BOT_PROFILE_INVALID/);
});


test('mission bot digest pins assigned profile versions without coupling unrelated profiles', () => {
  const unrelated = { ...profile, id: 'writer', version: '1.0.0', role: 'Writer' };
  const assignment = [{ id: 'researcher', version: '1.0.0' }];
  const first = botProfileAssignmentsDigest([profile, unrelated], assignment);
  const unrelatedChanged = botProfileAssignmentsDigest([profile, { ...unrelated, description: 'Unrelated profile changed.' }], assignment);
  const assignedChanged = botProfileAssignmentsDigest([{ ...profile, description: 'Assigned profile changed.' }, unrelated], assignment);
  assert.equal(first, unrelatedChanged);
  assert.notEqual(first, assignedChanged);
  assert.equal(
    botProfileAssignmentsDigest([profile], []),
    botProfileAssignmentsDigest([{ ...profile, description: 'No task uses this profile.' }], [])
  );
});


test('bot limits are bounded, versioned profile data with conservative legacy defaults', () => {
  const limits = { maxParallelTasks: 2, maxModelCostMicroUsd: 400_000, maxExecutionMs: 240_000, maxSteps: 18, maxOutputBytes: 32 * 1024 };
  const [configured] = normalizeBotProfiles([{ ...profile, limits }]);
  assert.deepEqual(configured.limits, limits);
  assert.deepEqual(resolveBotProfileLimits(configured), limits);
  assert.deepEqual(resolveBotProfileLimits(normalizeBotProfiles([profile])[0]), {
    maxParallelTasks: 1, maxModelCostMicroUsd: 250_000, maxExecutionMs: 180_000, maxSteps: 12, maxOutputBytes: 64 * 1024
  });
  assert.throws(() => normalizeBotProfiles([{ ...profile, limits: { ...limits, maxParallelTasks: 5 } }]), /MISSION_BOT_PROFILE_LIMITS_INVALID/);
  assert.throws(() => normalizeBotProfiles([{ ...profile, limits: { ...limits, maxModelCostMicroUsd: 0 } }]), /MISSION_BOT_PROFILE_LIMITS_INVALID/);
});

test('automatic profile selection is deterministic and prefers the least-privileged exact capability match', () => {
  const generalist = {
    ...profile, id: 'generalist', maxRisk: 'write',
    capabilities: [{ id: 'research', version: '1' }, { id: 'code', version: '1' }],
    permissions: ['web.read', 'workspace.write'], workspaceScope: 'task_snapshot'
  };
  const specialist = { ...profile, id: 'researcher' };
  const task = { capability: { id: 'research', version: '1' }, risk: 'read', permissions: ['web.read'] };
  assert.equal(selectBotProfileForTask([generalist, specialist], task).id, 'researcher');
  assert.equal(selectBotProfileForTask([specialist, generalist], task).id, 'researcher');
  assert.equal(selectBotProfileForTask([specialist], { ...task, risk: 'write' }), null);
});


test('Engineering Bot preset is bounded and requires exact operator-configured capabilities', () => {
  const engineer = createEngineeringBotProfile({
    version: '1.0.0',
    capabilities: [{ id: 'workspace.execute', version: '1.0.0' }, { id: 'tests.run', version: '1.0.0' }],
    permissions: ['workspace.read', 'workspace.write', 'tests.run']
  });
  assert.equal(engineer.id, 'engineering');
  assert.equal(engineer.role, 'Engineering Bot');
  assert.equal(engineer.maxRisk, 'write');
  assert.equal(engineer.workspaceScope, 'task_snapshot');
  assert.equal(engineer.independentReviewRequired, true);
  assert.equal(engineer.limits.maxParallelTasks, 1);
  assert.throws(() => createEngineeringBotProfile({
    version: '1.0.0', capabilities: [], permissions: ['workspace.write']
  }), /MISSION_BOT_PROFILE_INVALID/);
});
