import test from 'node:test';
import assert from 'node:assert/strict';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';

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
