import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';

const projectId = 'c'.repeat(32);
const projectKey = 'b'.repeat(64);
const executionNamespaceId = 'exec-' + 'd'.repeat(64);

function memoryStorage() {
  const values = new Map();
  return { kv: { get: key => values.get(key), put: (key, value) => values.set(key, structuredClone(value)) }, transactionSync: fn => fn() };
}

function runtimeEnv() {
  const store = createDelegatedAgentGrantStore({ storage: memoryStorage() });
  const stub = {
    async authorizeProjectAccess({ projectKey: key }) { return { authorized: key === projectKey }; },
    mintDelegatedAgentGrant(input) { return store.mint(input); },
    authorizeDelegatedAgentGrant(input) { return store.authorize(input); },
    recordDelegatedAgentGrantSpend(input) { return store.recordSpend(input); },
    revokeDelegatedAgentGrant(input) { return store.revoke(input); },
    listDelegatedAgentGrants(input) { return store.list(input); },
    getProjectExecutionNamespaceId() { return executionNamespaceId; },
    async getMission() { return { projectId, missionId: 'grant-mission', state: 'accepted' }; },
    async listMissionEvents() { return []; },
    async listJournalEntries() { return []; },
    async listWorkspaceFiles() { return []; }
  };
  return {
    store,
    env: {
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      XAI_API_KEY: 'xai-test-secret',
      REPAIR_COORDINATOR: { getByName() { return stub; } }
    }
  };
}

async function parsed(response) {
  return { status: response.status, body: await response.json() };
}

test('owner can mint a scoped grant and the grant cannot mint another grant', async () => {
  const { env } = runtimeEnv();
  const denied = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/agent-grants',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ budgetUsd: 0.2, ttlMs: 60_000 }) }
  ), env));
  assert.equal(denied.status, 401);

  const minted = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/agent-grants',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': projectKey },
      body: JSON.stringify({ scopes: ['chat', 'mission.read', 'credits.read'], budgetUsd: 0.2, ttlMs: 60_000 })
    }
  ), env));
  assert.equal(minted.status, 200);
  assert.match(minted.body.grant.token, /^[a-f0-9]{64}$/);

  const nested = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/agent-grants',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': minted.body.grant.token },
      body: JSON.stringify({ budgetUsd: 0.1, ttlMs: 60_000 })
    }
  ), env));
  assert.equal(nested.status, 401);
});

test('delegated credits expose grant budget and hide owner account credits', async () => {
  const { env, store } = runtimeEnv();
  const minted = store.mint({ projectId, scopes: ['credits.read'], budgetUsd: 0.2, ttlMs: 60_000 });
  const credits = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/api/credits?projectId=' + projectId,
    { headers: { 'x-nyaninja-agent-grant': minted.token } }
  ), env));
  assert.equal(credits.status, 200);
  assert.equal(credits.body.source, 'delegated_agent_grant');
  assert.equal(credits.body.remainingUsd, 0.2);
  assert.equal(credits.body.spentTodayUsd, undefined);
});

test('revoked grants cannot read replay or start chat', async () => {
  const { env, store } = runtimeEnv();
  const minted = store.mint({ projectId, scopes: ['chat', 'mission.read'], budgetUsd: 0.2, ttlMs: 60_000 });
  store.revoke({ projectId, grantId: minted.grantId });
  const replay = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/grant-mission/replay',
    { headers: { 'x-nyaninja-agent-grant': minted.token } }
  ), env));
  assert.equal(replay.status, 403);
  assert.equal(replay.body.error, 'DELEGATED_AGENT_GRANT_REVOKED');

  const chat = await parsed(await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': minted.token },
    body: JSON.stringify({
      message: 'inspect health', projectId, missionId: 'grant-mission-0001', clientMessageId: 'grantclientmessage01'
    })
  }), env));
  assert.equal(chat.status, 403);
  assert.equal(chat.body.error, 'DELEGATED_AGENT_GRANT_REVOKED');
});

test('MCP tool calls fail closed without a grant or owner key', async () => {
  const { env } = runtimeEnv();
  const listed = await parsed(await handleRepairControlRequest(new Request('https://repair.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  }), env));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.result.tools.some(tool => tool.name === 'nyaninja.chat'), true);

  const denied = await parsed(await handleRepairControlRequest(new Request('https://repair.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'nyaninja.credits', arguments: { projectId } }
    })
  }), env));
  assert.equal(denied.body.error.message, 'PROJECT_ACCESS_KEY_REQUIRED');
});

test('only the owner key may lower a durable mission cost cap', async () => {
  const { env, store } = runtimeEnv();
  const stub = env.REPAIR_COORDINATOR.getByName();
  const caps = [];
  stub.capMissionModelCostBudget = async input => { caps.push(input); return { budgetMicroUsd: input.capMicroUsd + 1 }; };
  const minted = store.mint({ projectId, scopes: ['chat'], budgetUsd: 0.2, ttlMs: 60_000 });
  const send = headers => handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.140', ...headers },
    body: JSON.stringify({ message: 'inspect health', projectId, missionId: 'grant-mission-0001', clientMessageId: 'grantclientmessage02', maxMissionCostUsd: 0.01 })
  }), env).then(parsed);
  const delegated = await send({ 'x-nyaninja-agent-grant': minted.token });
  assert.equal(delegated.status, 403);
  assert.equal(delegated.body.error, 'CHAT_MISSION_COST_CAP_OWNER_REQUIRED');
  assert.equal(caps.length, 0);
  const owner = await send({ 'x-nyaninja-project-key': projectKey });
  assert.equal(caps.length, 1);
  assert.equal(owner.body.error, 'CHAT_MISSION_COST_CAP_UNAVAILABLE');
});
