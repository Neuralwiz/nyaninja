import test from 'node:test';
import assert from 'node:assert/strict';
import { createDelegatedAgentGrantStore, delegatedGrantChatCapabilities, wrapDelegatedGrantCostBudget } from '../src/runner/delegated-agent-grant-store.mjs';

function memoryStorage() {
  const values = new Map();
  return { kv: { get: key => values.get(key), put: (key, value) => values.set(key, structuredClone(value)) }, transactionSync: fn => fn() };
}

const projectId = 'a'.repeat(32);

test('minted grants authorize only their scopes and never store the raw token', () => {
  const storage = memoryStorage();
  const store = createDelegatedAgentGrantStore({ storage, now: () => 1_000 });
  const minted = store.mint({ projectId, scopes: ['chat', 'mission.read'], budgetUsd: 0.2, ttlMs: 60_000 });
  assert.match(minted.token, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(storage.kv.get('nyaninja:delegated-agent-grants:v1')).includes(minted.token), false);
  assert.equal(store.authorize({ projectId, grantToken: minted.token, scope: 'chat', depth: 1 }).authorized, true);
  assert.equal(store.authorize({ projectId, grantToken: minted.token, scope: 'workspace.read', depth: 1 }).reason, 'DELEGATED_AGENT_SCOPE_DENIED');
  assert.equal(store.authorize({ projectId, grantToken: minted.token, scope: 'chat', depth: 2 }).reason, 'DELEGATION_DEPTH_EXCEEDED');
});

test('delegated chat capabilities stay inside the grant read scopes', () => {
  assert.deepEqual(delegatedGrantChatCapabilities({ scopes: ['chat', 'github.read'] }), [
    'web.search', 'web.read', 'github.connection.read', 'github.repositories.read', 'github.snapshot.read'
  ]);
  assert.equal(delegatedGrantChatCapabilities({ scopes: ['chat', 'workspace.read', 'github.read'] }).includes('workspace.write'), false);
  assert.equal(delegatedGrantChatCapabilities({ scopes: ['chat', 'workspace.read'] }).includes('github.writeback'), false);
  assert.equal(delegatedGrantChatCapabilities({ scopes: ['chat'] }).includes('workspace.read'), false);
});

test('expired, revoked and over-budget grants fail closed', () => {
  let now = 5_000;
  const store = createDelegatedAgentGrantStore({ storage: memoryStorage(), now: () => now });
  const minted = store.mint({ projectId, budgetUsd: 0.1, ttlMs: 60_000 });
  store.recordSpend({ projectId, grantId: minted.grantId, costUsd: 0.1 });
  assert.equal(store.authorize({ projectId, grantToken: minted.token, scope: 'chat' }).reason, 'DELEGATED_AGENT_BUDGET_EXCEEDED');
  const second = store.mint({ projectId, budgetUsd: 0.2, ttlMs: 60_000 });
  store.revoke({ projectId, grantId: second.grantId });
  assert.equal(store.authorize({ projectId, grantToken: second.token, scope: 'chat' }).reason, 'DELEGATED_AGENT_GRANT_REVOKED');
  const third = store.mint({ projectId, budgetUsd: 0.2, ttlMs: 60_000 });
  now = 70_000;
  assert.equal(store.authorize({ projectId, grantToken: third.token, scope: 'chat' }).reason, 'DELEGATED_AGENT_GRANT_EXPIRED');
});

test('grant cost wrapper exposes remaining budget and cannot raise the owner Mission ceiling', async () => {
  const innerCalls = [];
  const inner = {
    async reserve(input) {
      innerCalls.push(input.amountMicroUsd);
      return { reserved: true };
    },
    async settle() { return { settled: true }; },
    async extendForOwnerRun() { return { raised: true }; }
  };
  const budget = wrapDelegatedGrantCostBudget(inner, 0.25);
  assert.equal(typeof budget.extendForOwnerRun, 'undefined');
  const denied = await budget.reserve({ reservationId: 'r1', amountMicroUsd: 300_000 });
  assert.equal(denied.reserved, false);
  assert.equal(denied.reason, 'DELEGATED_AGENT_BUDGET_EXCEEDED');
  assert.equal(denied.budget.remainingMicroUsd, 250_000);
  assert.deepEqual(innerCalls, []);
  const reserved = await budget.reserve({ reservationId: 'r2', amountMicroUsd: 200_000 });
  assert.equal(reserved.reserved, true);
  const second = await budget.reserve({ reservationId: 'r3', amountMicroUsd: 60_000 });
  assert.equal(second.reason, 'DELEGATED_AGENT_BUDGET_EXCEEDED');
  assert.equal(second.budget.remainingMicroUsd, 50_000);
  await budget.settle({ reservationId: 'r2', actualMicroUsd: 40_000 });
  const afterSettle = await budget.reserve({ reservationId: 'r4', amountMicroUsd: 60_000 });
  assert.equal(afterSettle.reserved, true);
});

test('grant cost wrapper reports the tighter remaining ceiling when the Mission budget denies', async () => {
  const inner = {
    async reserve() {
      return { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd: 80_000 } };
    },
    async settle() { return { settled: true }; }
  };
  const budget = wrapDelegatedGrantCostBudget(inner, 0.05);
  const denied = await budget.reserve({ reservationId: 'r-inner', amountMicroUsd: 40_000 });
  assert.equal(denied.reserved, false);
  assert.equal(denied.reason, 'MISSION_COST_CEILING_EXCEEDED');
  assert.equal(denied.budget.remainingMicroUsd, 50_000);
});
