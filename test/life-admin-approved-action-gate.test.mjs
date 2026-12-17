import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectOwnerPermitStore } from '../src/core/durable-object-owner-permit-store.mjs';
import { createLifeAdminApprovedActionGate } from '../src/core/life-admin-approved-action-gate.mjs';

function mockStorage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); },
      list({ prefix }) { return [...rows.entries()].filter(([key]) => key.startsWith(prefix)); },
      delete(key) { rows.delete(key); }
    }
  };
}
const identity = { projectId: 'a'.repeat(32), missionId: 'mission-life-admin', ownerId: 'owner-1' };
const action = {
  schema: 'nyaninja/life-admin-action/v1',
  actionType: 'email.send',
  provider: 'outlook',
  destination: 'caseworker@example.invalid',
  caseId: 'case-123',
  payloadDigest: 'b'.repeat(64),
  attachmentDigests: ['c'.repeat(64)],
  previewDigest: 'd'.repeat(64)
};
function setup(overrides = {}) {
  const events = [];
  let executions = 0;
  const permitStore = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const gate = createLifeAdminApprovedActionGate({
    permitStore,
    authorizeOwner: async () => true,
    execute: async ({ action: approvedAction, idempotencyKey }) => {
      executions++;
      assert.deepEqual(approvedAction, action);
      assert.match(idempotencyKey, /^[a-f0-9]{64}$/);
      return { providerMessageId: 'provider-1' };
    },
    verifyProviderReceipt: async () => ({ verified: true, receiptDigest: 'e'.repeat(64) }),
    appendJournal: async event => events.push(structuredClone(event)),
    now: () => 10_000,
    ...overrides
  });
  return { gate, events, get executions() { return executions; } };
}

test('preparation never dispatches and approval dispatches the exact reviewed action once', async () => {
  const ctx = setup();
  const prepared = await ctx.gate.prepare({ ...identity, action });
  assert.equal(prepared.status, 'pending');
  assert.equal(ctx.executions, 0);
  assert.equal(ctx.events.at(-1).status, 'pending_approval');

  const result = await ctx.gate.approveAndExecute({
    ...identity, permitId: prepared.permitId, authenticatedOwnerId: identity.ownerId
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.receiptDigest, 'e'.repeat(64));
  assert.equal(ctx.executions, 1);
  assert.deepEqual(ctx.events.map(event => event.name), [
    'action_prepared', 'action_approved', 'action_consumed', 'action_outcome'
  ]);
});

test('wrong authenticated owner cannot approve or dispatch', async () => {
  const ctx = setup();
  const prepared = await ctx.gate.prepare({ ...identity, action });
  await assert.rejects(() => ctx.gate.approveAndExecute({
    ...identity, permitId: prepared.permitId, authenticatedOwnerId: 'attacker'
  }), /LIFE_ADMIN_APPROVER_IDENTITY_MISMATCH/);
  assert.equal(ctx.executions, 0);
});

test('trusted owner authorization is required before permit approval', async () => {
  const ctx = setup({ authorizeOwner: async () => false });
  const prepared = await ctx.gate.prepare({ ...identity, action });
  await assert.rejects(() => ctx.gate.approveAndExecute({
    ...identity, permitId: prepared.permitId, authenticatedOwnerId: identity.ownerId
  }), /LIFE_ADMIN_OWNER_AUTHORIZATION_REQUIRED/);
  assert.equal(ctx.executions, 0);
});

test('action cannot be prepared without exact destination, payload and preview digests', async () => {
  const ctx = setup();
  await assert.rejects(() => ctx.gate.prepare({
    ...identity, action: { ...action, previewDigest: 'not-a-digest' }
  }), /LIFE_ADMIN_ACTION_INVALID/);
  assert.equal(ctx.executions, 0);
});

test('consumed approval cannot be replayed after successful dispatch', async () => {
  const ctx = setup();
  const prepared = await ctx.gate.prepare({ ...identity, action });
  const input = { ...identity, permitId: prepared.permitId, authenticatedOwnerId: identity.ownerId };
  assert.equal((await ctx.gate.approveAndExecute(input)).status, 'completed');
  await assert.rejects(() => ctx.gate.approveAndExecute(input), /LIFE_ADMIN_PERMIT_NOT_PENDING/);
  assert.equal(ctx.executions, 1);
});

test('ambiguous provider execution is recorded unknown and is never automatically retried', async () => {
  let executions = 0;
  const ctx = setup({
    execute: async () => { executions++; throw new Error('connection lost after request'); }
  });
  const prepared = await ctx.gate.prepare({ ...identity, action });
  const input = { ...identity, permitId: prepared.permitId, authenticatedOwnerId: identity.ownerId };
  assert.equal((await ctx.gate.approveAndExecute(input)).status, 'unknown');
  assert.equal(ctx.events.at(-1).status, 'unknown');
  await assert.rejects(() => ctx.gate.approveAndExecute(input), /LIFE_ADMIN_PERMIT_NOT_PENDING/);
  assert.equal(executions, 1);
});

test('unverified provider response is never reported as completed', async () => {
  const ctx = setup({ verifyProviderReceipt: async () => ({ verified: false }) });
  const prepared = await ctx.gate.prepare({ ...identity, action });
  const result = await ctx.gate.approveAndExecute({
    ...identity, permitId: prepared.permitId, authenticatedOwnerId: identity.ownerId
  });
  assert.equal(result.status, 'unknown');
  assert.equal(ctx.events.at(-1).status, 'unknown');
});

test('same owner can recover if durable approval commits but journal append is interrupted', async () => {
  const events = [];
  let failApprovalJournal = true;
  let executions = 0;
  const permitStore = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const gate = createLifeAdminApprovedActionGate({
    permitStore,
    authorizeOwner: async () => true,
    execute: async () => { executions++; return { providerMessageId: 'provider-recovered' }; },
    verifyProviderReceipt: async () => ({ verified: true, receiptDigest: 'f'.repeat(64) }),
    appendJournal: async event => {
      if (event.name === 'action_approved' && failApprovalJournal) {
        failApprovalJournal = false;
        throw new Error('journal temporarily unavailable');
      }
      events.push(structuredClone(event));
    },
    now: () => 10_000
  });
  const prepared = await gate.prepare({ ...identity, action });
  const input = { ...identity, permitId: prepared.permitId, authenticatedOwnerId: identity.ownerId };
  await assert.rejects(() => gate.approveAndExecute(input), /journal temporarily unavailable/);
  assert.equal(executions, 0);
  assert.equal((await gate.approveAndExecute(input)).status, 'completed');
  assert.equal(executions, 1);
  assert.ok(events.some(event => event.name === 'action_approval_recovered'));
});
