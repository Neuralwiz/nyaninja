import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectOwnerPermitStore } from '../src/core/durable-object-owner-permit-store.mjs';

function mockStorage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); }
    }
  };
}
const identity = { projectId: 'a'.repeat(32), missionId: 'mission-1', ownerId: 'b'.repeat(64) };
const action = {
  kind: 'tool.execute', toolName: 'publish_site',
  arguments: { target: 'production', revision: 'abc123' },
  planDigest: 'a'.repeat(64), taskId: 'publish'
};

test('permit IDs and exact action approvals survive store reconstruction', async () => {
  const storage = mockStorage();
  const first = createDurableObjectOwnerPermitStore({ storage });
  const permit = await first.create({ ...identity, action, now: 1000 });
  assert.match(permit.permitId, /^[0-9a-f-]{36}$/);
  assert.equal(permit.status, 'pending');
  const second = createDurableObjectOwnerPermitStore({ storage });
  const approved = await second.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 2000
  });
  assert.equal(approved.status, 'approved');
  assert.equal((await second.get({ permitId: permit.permitId, ...identity, now: 2000 })).status, 'approved');
});

test('approval cannot be transferred to a changed action or different owner', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000 });
  await assert.rejects(() => store.approve({
    permitId: permit.permitId, ...identity, actionDigest: 'b'.repeat(64),
    approvedBy: 'owner-session-1', now: 2000
  }), /OWNER_PERMIT_ACTION_MISMATCH/);
  await assert.rejects(() => store.approve({
    permitId: permit.permitId, ...identity, ownerId: 'other-owner',
    actionDigest: permit.actionDigest, approvedBy: 'other-session', now: 2000
  }), /OWNER_PERMIT_OWNER_MISMATCH/);
});

test('permit is consumed exactly once and only for the identical canonical action', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000 });
  await store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 2000
  });
  const consumed = await store.consume({
    permitId: permit.permitId, ...identity, action,
    actionDigest: permit.actionDigest, now: 3000
  });
  assert.equal(consumed.status, 'consumed');
  await assert.rejects(() => store.consume({
    permitId: permit.permitId, ...identity, action,
    actionDigest: permit.actionDigest, now: 4000
  }), /OWNER_PERMIT_NOT_APPROVED/);
  await assert.rejects(() => store.consume({
    permitId: permit.permitId, ...identity,
    action: { ...action, arguments: { target: 'staging', revision: 'abc123' } },
    actionDigest: permit.actionDigest, now: 4000
  }), /OWNER_PERMIT_ACTION_MISMATCH/);
});

test('expired permits cannot be approved or consumed', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000, expiresAt: 2000 });
  await assert.rejects(() => store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 2000
  }), /OWNER_PERMIT_EXPIRED/);
  assert.equal((await store.get({ permitId: permit.permitId, ...identity, now: 2000 })).status, 'expired');
});

test('approved permits are reported expired before the UI offers continuation', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000, expiresAt: 5000 });
  await store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 2000
  });
  assert.equal((await store.get({ permitId: permit.permitId, ...identity, now: 4999 })).status, 'approved');
  assert.equal((await store.get({ permitId: permit.permitId, ...identity, now: 5000 })).status, 'expired');
  await assert.rejects(() => store.consume({
    permitId: permit.permitId, ...identity, action,
    actionDigest: permit.actionDigest, now: 5000
  }), /OWNER_PERMIT_EXPIRED/);
});

test('retries from the same owner return the original approval without a second transition', async () => {
  const storage = mockStorage();
  const store = createDurableObjectOwnerPermitStore({ storage });
  const permit = await store.create({ ...identity, action, now: 1000 });
  const first = await store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 2000
  });
  const retry = await store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 2500
  });
  assert.deepEqual(retry, first);
  await assert.rejects(() => store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'different-owner-session', now: 2600
  }), /OWNER_PERMIT_NOT_PENDING/);
  const consumed = await store.consume({
    permitId: permit.permitId, ...identity, action,
    actionDigest: permit.actionDigest, now: 3000
  });
  assert.equal(consumed.status, 'consumed');
  await assert.rejects(() => store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-1', now: 3100
  }), /OWNER_PERMIT_NOT_PENDING/);
});

test('simultaneous approval attempts cannot both transition the permit', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000 });
  const outcomes = await Promise.allSettled([1, 2].map(index => store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest,
    approvedBy: 'owner-session-' + index, now: 2000
  })));
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' && item.reason.message === 'OWNER_PERMIT_NOT_PENDING').length, 1);
});

test('deterministic permit creation is idempotent across retries', async () => {
  const storage = mockStorage();
  const first = createDurableObjectOwnerPermitStore({ storage });
  const permitId = 'p_' + 'c'.repeat(48);
  const a = await first.create({ ...identity, action, permitId, now: 1000 });
  const second = createDurableObjectOwnerPermitStore({ storage });
  const b = await second.create({ ...identity, action, permitId, now: 2000 });
  assert.equal(a.permitId, b.permitId);
  assert.equal(a.actionDigest, b.actionDigest);
  assert.equal(b.status, 'pending');
  await assert.rejects(() => second.create({
    ...identity, action: { ...action, arguments: { target: 'other', revision: 'abc123' } },
    permitId, now: 2000
  }), /OWNER_PERMIT_ID_COLLISION/);
});

test('permit approval is scoped to the exact mission as well as the project owner', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000 });
  await assert.rejects(() => store.approve({
    ...identity, missionId: 'different-mission', permitId: permit.permitId,
    actionDigest: permit.actionDigest, approvedBy: 'project-owner', now: 2000
  }), /OWNER_PERMIT_OWNER_MISMATCH/);
});

test('expired approval is reissued as pending under the same permit ID', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permitId = 'p_' + 'd'.repeat(48);
  const first = await store.create({ ...identity, action, permitId, now: 1000, expiresAt: 2000 });
  await store.approve({
    permitId: first.permitId, ...identity, actionDigest: first.actionDigest,
    approvedBy: 'owner-session-1', now: 1500
  });
  const renewed = await store.create({ ...identity, action, permitId, now: 2000 });
  assert.equal(renewed.permitId, first.permitId);
  assert.equal(renewed.status, 'pending');
  assert.equal(renewed.renewalCount, 1);
  assert.equal(renewed.approvedAt, null);
  await assert.rejects(() => store.consume({
    permitId: renewed.permitId, ...identity, action,
    actionDigest: renewed.actionDigest, now: 2001
  }), /OWNER_PERMIT_NOT_APPROVED/);
});

test('a denied permit can never be approved or consumed, and repeated denials are idempotent', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000 });
  const denied = await store.deny({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest, deniedBy: 'owner-session-1', now: 2000
  });
  assert.equal(denied.status, 'denied');
  assert.equal(denied.deniedBy, 'owner-session-1');
  const again = await store.deny({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest, deniedBy: 'owner-session-1', now: 2500
  });
  assert.equal(again.deniedAt, denied.deniedAt);
  await assert.rejects(() => store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest, approvedBy: 'owner-session-1', now: 3000
  }), /OWNER_PERMIT_NOT_PENDING/);
  await assert.rejects(() => store.consume({
    permitId: permit.permitId, ...identity, action, actionDigest: permit.actionDigest, now: 3000
  }), /OWNER_PERMIT_NOT_APPROVED/);
  assert.equal((await store.get({ permitId: permit.permitId, ...identity, now: 3000 })).status, 'denied');
});

test('an approved permit cannot be denied afterwards, and a deny is bound to the exact action', async () => {
  const store = createDurableObjectOwnerPermitStore({ storage: mockStorage() });
  const permit = await store.create({ ...identity, action, now: 1000 });
  await assert.rejects(() => store.deny({
    permitId: permit.permitId, ...identity, actionDigest: 'c'.repeat(64), deniedBy: 'owner-session-1', now: 1500
  }), /OWNER_PERMIT_ACTION_MISMATCH/);
  await store.approve({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest, approvedBy: 'owner-session-1', now: 2000
  });
  await assert.rejects(() => store.deny({
    permitId: permit.permitId, ...identity, actionDigest: permit.actionDigest, deniedBy: 'owner-session-1', now: 2500
  }), /OWNER_PERMIT_NOT_PENDING/);
});
