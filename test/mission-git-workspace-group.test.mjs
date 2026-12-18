import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMissionGitWorkspaceGroup,
  verifyMissionGitWorkspaceGroup,
  transitionMissionGitWorkspaceState
} from '../src/core/mission-git-workspace-group.mjs';

const valid = () => ({
  missionId: 'mission-self-dev',
  projectId: 'project-nyaninja',
  parentInstanceId: 'parent-main',
  groupId: 'group-001',
  repository: 'Neuralwiz/nyaninja',
  baseSha: 'a'.repeat(40),
  toolchainDigest: 'b'.repeat(64),
  createdAt: 1000,
  expiresAt: 60000,
  budget: { maxCostUnits: 1200, maxWallMs: 300000, maxParallelism: 2 },
  candidates: [
    { candidateId: 'candidate-a', instanceId: 'nya-a', profile: 'repair', hypothesis: 'Reduce tool failures.', permissions: ['runner.execute', 'workspace.write'] },
    { candidateId: 'candidate-b', instanceId: 'nya-b', profile: 'security', hypothesis: 'Strengthen workspace isolation.', permissions: ['evidence.read', 'workspace.write'] }
  ]
});

test('workspace group pins all candidates to one exact repository commit and creates isolated workspace keys', () => {
  const group = createMissionGitWorkspaceGroup(valid());
  assert.equal(verifyMissionGitWorkspaceGroup(group), true);
  assert.equal(group.repository, 'Neuralwiz/nyaninja');
  assert.equal(group.baseSha, 'a'.repeat(40));
  assert.equal(group.candidates.length, 2);
  assert.notEqual(group.candidates[0].workspaceKey, group.candidates[1].workspaceKey);
  assert.equal(Object.isFrozen(group.candidates[0].permissions), true);
});

test('workspace group rejects unpinned refs, unsafe repository paths and invalid toolchain digests', () => {
  assert.throws(() => createMissionGitWorkspaceGroup({ ...valid(), baseSha: 'main' }), { message: 'MISSION_GIT_WORKSPACE_BASE_SHA_INVALID' });
  assert.throws(() => createMissionGitWorkspaceGroup({ ...valid(), repository: '../nyaninja' }), { message: 'MISSION_GIT_WORKSPACE_REPOSITORY_INVALID' });
  assert.throws(() => createMissionGitWorkspaceGroup({ ...valid(), repository: 'owner/..' }), { message: 'MISSION_GIT_WORKSPACE_REPOSITORY_INVALID' });
  assert.throws(() => createMissionGitWorkspaceGroup({ ...valid(), toolchainDigest: 'latest' }), { message: 'MISSION_GIT_WORKSPACE_TOOLCHAIN_DIGEST_INVALID' });
});

test('workspace group rejects duplicate identities, parent reuse and unsupported candidate profiles', () => {
  const duplicate = valid();
  duplicate.candidates[1].instanceId = duplicate.candidates[0].instanceId;
  assert.throws(() => createMissionGitWorkspaceGroup(duplicate), { message: 'MISSION_GIT_WORKSPACE_CANDIDATE_IDENTITY_NOT_UNIQUE' });
  const parent = valid();
  parent.candidates[0].instanceId = parent.parentInstanceId;
  assert.throws(() => createMissionGitWorkspaceGroup(parent), { message: 'MISSION_GIT_WORKSPACE_CANDIDATE_IDENTITY_NOT_UNIQUE' });
  const profile = valid();
  profile.candidates[0].profile = 'unbounded';
  assert.throws(() => createMissionGitWorkspaceGroup(profile), { message: 'MISSION_GIT_WORKSPACE_PROFILE_INVALID' });
});

test('workspace group rejects permission escalation, embedded secrets and invalid budgets', () => {
  const escalation = valid();
  escalation.candidates[0].permissions.push('production.deploy');
  assert.throws(() => createMissionGitWorkspaceGroup(escalation), { message: 'MISSION_GIT_WORKSPACE_PERMISSION_PROFILE_INVALID' });
  const unknownCapability = valid();
  unknownCapability.candidates[0].permissions.push('worker.admin');
  assert.throws(() => createMissionGitWorkspaceGroup(unknownCapability), { message: 'MISSION_GIT_WORKSPACE_PERMISSION_PROFILE_INVALID' });
  assert.throws(() => createMissionGitWorkspaceGroup({ ...valid(), apiToken: 'must-not-be-here' }), { message: 'MISSION_GIT_WORKSPACE_SECRET_MATERIAL_FORBIDDEN' });
  assert.throws(() => createMissionGitWorkspaceGroup({ ...valid(), budget: { maxCostUnits: 1, maxWallMs: 1, maxParallelism: 5 } }), { message: 'MISSION_GIT_WORKSPACE_BUDGET_INVALID' });
});

test('workspace keys are isolated across projects, repositories and toolchains', () => {
  const first = createMissionGitWorkspaceGroup(valid());
  const otherProject = createMissionGitWorkspaceGroup({ ...valid(), projectId: 'project-other' });
  const otherRepository = createMissionGitWorkspaceGroup({ ...valid(), repository: 'Neuralwiz/other' });
  const otherToolchain = createMissionGitWorkspaceGroup({ ...valid(), toolchainDigest: 'c'.repeat(64) });
  assert.notEqual(first.candidates[0].workspaceKey, otherProject.candidates[0].workspaceKey);
  assert.notEqual(first.candidates[0].workspaceKey, otherRepository.candidates[0].workspaceKey);
  assert.notEqual(first.candidates[0].workspaceKey, otherToolchain.candidates[0].workspaceKey);
});

test('workspace group digest detects post-creation tampering', () => {
  const group = createMissionGitWorkspaceGroup(valid());
  const tampered = { ...group, candidates: group.candidates.map((candidate, index) =>
    index === 0 ? { ...candidate, hypothesis: 'Changed after approval.' } : candidate) };
  assert.equal(verifyMissionGitWorkspaceGroup(tampered), false);
});

test('workspace lifecycle rejects impossible transitions and expires safely', () => {
  assert.deepEqual(transitionMissionGitWorkspaceState({
    from: 'requested', to: 'provisioning', now: 1000, expiresAt: 5000
  }), { from: 'requested', to: 'provisioning', at: 1000, expired: false });
  assert.throws(() => transitionMissionGitWorkspaceState({
    from: 'requested', to: 'candidate_ready', now: 1000, expiresAt: 5000
  }), { message: 'MISSION_GIT_WORKSPACE_TRANSITION_INVALID' });
  assert.throws(() => transitionMissionGitWorkspaceState({
    from: 'running', to: 'verifying', now: 5000, expiresAt: 5000
  }), { message: 'MISSION_GIT_WORKSPACE_EXPIRED' });
  assert.deepEqual(transitionMissionGitWorkspaceState({
    from: 'running', to: 'stopped', now: 5000, expiresAt: 5000
  }), { from: 'running', to: 'stopped', at: 5000, expired: true });
});
