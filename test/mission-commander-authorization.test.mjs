import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { createCommanderMissionTaskAdapters } from '../src/core/mission-commander-bridge.mjs';

const planDigest = 'a'.repeat(64);
const task = {
  id: 'write-source',
  requiresApproval: true,
  risk: 'write',
  capability: { id: 'workspace', version: '1' },
  context: { toolArguments: { path: 'src/example.mjs', content: 'safe change' } }
};
const identity = { missionId: 'mission-1', projectId: 'project-1', planDigest };
const binding = [{
  capabilityId: 'workspace', capabilityVersion: '1',
  toolName: 'workspace_write_file'
}];
const tool = {
  name: 'workspace_write_file',
  version: '2.1.0',
  availability: true,
  risk: 'write',
  approvalPolicy: 'always',
  effects: ['workspace.write'],
  capabilities: ['workspace.write']
};

test('mission approval binds the actual task arguments and consumes the exact same action', async () => {
  const created = [];
  const consumed = [];
  const authorized = [];
  const approvals = [];
  const coordinator = {
    async createOwnerPermit(input) {
      created.push(structuredClone(input));
      return { status: 'pending', actionDigest: createHash('sha256').update(canonicalJson(input.action)).digest('hex'), expiresAt: '2026-12-07T00:00:00.000Z' };
    },
    async consumeOwnerPermit(input) { consumed.push(structuredClone(input)); }
  };
  const adapters = createCommanderMissionTaskAdapters({
    coordinator,
    registry: { get: name => name === tool.name ? tool : null },
    bindings: binding,
    ownerId: identity.projectId,
    authorizeTool: async input => { authorized.push(input); return { allowed: true }; },
    onApprovalRequest: input => approvals.push(input)
  });

  const decision = await adapters.authorizeTask({ task, ...identity });
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, 'OWNER_APPROVAL_REQUIRED');
  assert.equal(authorized.length, 1);
  assert.deepEqual(authorized[0].arguments, task.context.toolArguments);
  assert.equal(authorized[0].missionId, identity.missionId);
  assert.equal(authorized[0].planDigest, identity.planDigest);
  assert.equal(created.length, 1);
  assert.equal(created[0].ownerId, identity.projectId);
  assert.deepEqual(created[0].action.arguments, task.context.toolArguments);
  assert.equal(created[0].action.missionId, identity.missionId);
  assert.equal(created[0].action.projectId, identity.projectId);
  assert.equal(created[0].action.planDigest, identity.planDigest);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].permitId, decision.permitId);

  await adapters.consumeApproval({
    task, toolName: tool.name, toolVersion: tool.version,
    arguments: task.context.toolArguments, ...identity
  });
  assert.equal(consumed.length, 1);
  assert.equal(consumed[0].permitId, created[0].permitId);
  assert.deepEqual(consumed[0].action, created[0].action);
  assert.equal(consumed[0].actionDigest, createHash('sha256').update(canonicalJson(created[0].action)).digest('hex'));
});

test('mission approval is not minted when the existing chat policy denies the tool', async () => {
  let permitCalls = 0;
  const adapters = createCommanderMissionTaskAdapters({
    coordinator: {
      async createOwnerPermit() { permitCalls++; return { status: 'pending' }; },
      async consumeOwnerPermit() { throw new Error('must not consume'); }
    },
    registry: { get: () => tool },
    bindings: binding,
    authorizeTool: async () => ({ allowed: false, reason: 'POLICY_DENIED' })
  });
  const result = await adapters.authorizeTask({ task, ...identity });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'POLICY_DENIED');
  assert.equal(permitCalls, 0);
});

test('mission approval fails closed when the durable permit store returns an unknown state', async () => {
  let callbackCalls = 0;
  const adapters = createCommanderMissionTaskAdapters({
    coordinator: {
      async createOwnerPermit() { return { status: 'unavailable' }; },
      async consumeOwnerPermit() { throw new Error('must not consume'); }
    },
    registry: { get: () => tool },
    bindings: binding,
    authorizeTool: async () => ({ allowed: true }),
    onApprovalRequest: () => { callbackCalls++; }
  });
  const result = await adapters.authorizeTask({ task, ...identity });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'OWNER_PERMIT_NOT_PENDING');
  assert.equal(callbackCalls, 0);
});


test('mission executor binding cannot exceed the compiled task risk', async () => {
  let authorizeCalls = 0;
  let permitCalls = 0;
  const adapters = createCommanderMissionTaskAdapters({
    coordinator: {
      async createOwnerPermit() { permitCalls++; return { status: 'pending', actionDigest: 'a'.repeat(64) }; },
      async consumeOwnerPermit() {}
    },
    registry: { get: () => tool },
    bindings: binding,
    authorizeTool: async () => { authorizeCalls++; return { allowed: true }; }
  });
  const result = await adapters.authorizeTask({
    ...identity,
    task: { ...task, risk: 'read', requiresApproval: false }
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'MISSION_TOOL_RISK_EXCEEDS_TASK');
  assert.equal(authorizeCalls, 0);
  assert.equal(permitCalls, 0);
});

test('mission executor binding rejects configured tool version drift before authorization', async () => {
  let authorizeCalls = 0;
  const adapters = createCommanderMissionTaskAdapters({
    coordinator: {
      async createOwnerPermit() { throw new Error('must not create a permit'); },
      async consumeOwnerPermit() {}
    },
    registry: { get: () => tool },
    bindings: [{ ...binding[0], toolVersion: '1.0.0' }],
    authorizeTool: async () => { authorizeCalls++; return { allowed: true }; }
  });
  const result = await adapters.authorizeTask({ task, ...identity });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'MISSION_TOOL_VERSION_MISMATCH');
  assert.equal(authorizeCalls, 0);
});
