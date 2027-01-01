import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatHttpHandler, handleXaiChat } from '../src/runner/chat-http-handler.mjs';
import { createDurableObjectMissionCostBudgetStore } from '../src/core/durable-object-mission-cost-budget-store.mjs';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';

const projectId = 'c'.repeat(32);
const projectKey = 'b'.repeat(64);
const executionNamespaceId = 'exec-' + 'd'.repeat(64);

createChatHttpHandler({
  runChat: async () => ({ status: 'completed', answer: 'ok' }),
  accruedRunCostUsd: () => 0
});

function memoryStorage() {
  const values = new Map();
  return {
    kv: {
      get: key => values.has(key) ? structuredClone(values.get(key)) : undefined,
      put: (key, value) => values.set(key, structuredClone(value))
    },
    transactionSync: fn => fn()
  };
}

function runtimeEnv() {
  const grants = createDelegatedAgentGrantStore({ storage: memoryStorage() });
  const budget = createDurableObjectMissionCostBudgetStore({
    storage: memoryStorage(), budgetMicroUsd: 2_000_000
  });
  const stub = {
    budget,
    async authorizeProjectAccess({ projectKey: key }) { return { authorized: key === projectKey }; },
    mintDelegatedAgentGrant(input) { return grants.mint(input); },
    authorizeDelegatedAgentGrant(input) { return grants.authorize(input); },
    recordDelegatedAgentGrantSpend(input) { return grants.recordSpend(input); },
    getProjectExecutionNamespaceId() { return executionNamespaceId; },
    capMissionModelCostBudget(input) { return budget.cap(input); },
    getMissionModelCostBudget(input) { return budget.get(input); },
    authorizeMissionModelCostBudget(input) { return budget.authorize(input); },
    continueMissionModelCostBudget(input) { return budget.continueOwnerRun(input); },
    reserveMissionModelCost(input) { return budget.reserve(input); },
    settleMissionModelCost(input) { return budget.settle(input); },
    async getMission() { return { projectId, missionId: 'grant-mission', state: 'accepted' }; },
    async listMissionEvents() { return []; },
    async listJournalEntries() { return []; },
    async listWorkspaceFiles() { return []; }
  };
  return {
    grants,
    budget,
    env: {
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      XAI_API_KEY: 'xai-test-secret',
      REPAIR_COORDINATOR: { getByName() { return stub; } }
    }
  };
}

async function readChat(response) {
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text), text }; }
  catch { return { status: response.status, body: null, text }; }
}

let ipCounter = 10;
function chatRequest({ headers = {}, body }) {
  ipCounter += 1;
  return new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '198.51.100.' + ipCounter,
      ...headers
    },
    body: JSON.stringify(body)
  });
}

test('owner authorization of five dollars binds to the new mission and default stays two otherwise', async () => {
  const authorizedEnv = runtimeEnv();
  const owner = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-project-key': projectKey },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0001',
      clientMessageId: 'authclientmessage0001', authorizeMissionCostUsd: 5
    }
  }), authorizedEnv.env));
  assert.equal(owner.status, 200, owner.text.slice(0, 240));
  assert.equal(authorizedEnv.budget.get({ missionId: 'auth-mission-0001' }).budgetMicroUsd, 5_000_000);
  assert.equal(authorizedEnv.budget.get({ missionId: 'auth-mission-0001' }).authorizedBudgetMicroUsd, 5_000_000);
  assert.equal(authorizedEnv.budget.get({ missionId: 'auth-mission-0001' }).authorization.projectId, projectId);

  const untouched = runtimeEnv();
  const plain = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-project-key': projectKey },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0002',
      clientMessageId: 'authclientmessage0002'
    }
  }), untouched.env));
  assert.equal(plain.status, 200, plain.text.slice(0, 240));
  assert.equal(untouched.budget.get({ missionId: 'auth-mission-0002' }).budgetMicroUsd, 2_000_000);
  assert.equal(untouched.budget.get({ missionId: 'auth-mission-0002' }).authorizedBudgetMicroUsd, null);
});

test('authorization above five dollars is rejected by the server', async () => {
  const { env, budget } = runtimeEnv();
  const rejected = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-project-key': projectKey },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0003',
      clientMessageId: 'authclientmessage0003', authorizeMissionCostUsd: 5.01
    }
  }), env));
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error, 'CHAT_MISSION_COST_AUTHORIZE_INVALID');
  assert.equal(budget.get({ missionId: 'auth-mission-0003' }).budgetMicroUsd, 2_000_000);
});

test('delegated grants, missing owner key and continuation cannot authorize a higher budget', async () => {
  const { env, grants, budget } = runtimeEnv();
  const minted = grants.mint({ projectId, scopes: ['chat'], budgetUsd: 0.2, ttlMs: 60_000 });
  const delegated = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-agent-grant': minted.token },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0004',
      clientMessageId: 'authclientmessage0004', authorizeMissionCostUsd: 5
    }
  }), env));
  assert.equal(delegated.status, 403);
  assert.equal(delegated.body.error, 'CHAT_MISSION_COST_AUTHORIZE_OWNER_REQUIRED');
  assert.equal(budget.get({ missionId: 'auth-mission-0004' }).budgetMicroUsd, 2_000_000);

  const anonymous = await readChat(await handleXaiChat(chatRequest({
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0005',
      clientMessageId: 'authclientmessage0005', authorizeMissionCostUsd: 5
    }
  }), env));
  assert.equal(anonymous.status, 401);
  assert.equal(budget.get({ missionId: 'auth-mission-0005' }).budgetMicroUsd, 2_000_000);

  const continued = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-project-key': projectKey },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0006',
      clientMessageId: 'authclientmessage0006', authorizeMissionCostUsd: 5,
      ownerContinuation: {
        kind: 'approval', permitId: 'permitidpermitid12', actionDigest: 'a'.repeat(64)
      }
    }
  }), env));
  assert.equal(continued.status, 403);
  assert.equal(continued.body.error, 'CHAT_MISSION_COST_AUTHORIZE_OWNER_REQUIRED');
  assert.equal(budget.get({ missionId: 'auth-mission-0006' }).budgetMicroUsd, 2_000_000);

  const claimId = 'claimclaimclaim12';
  const hosted = await readChat(await handleXaiChat(chatRequest({
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0009',
      clientMessageId: 'mission-continuation-' + claimId, authorizeMissionCostUsd: 5
    }
  }), env, {
    hostedRun: true,
    missionContinuation: {
      schema: 'nyaninja/mission-chat-continuation/v1',
      projectId, missionId: 'auth-mission-0009', claimId
    }
  }));
  assert.equal(hosted.status, 403);
  assert.equal(hosted.body.error, 'CHAT_MISSION_COST_AUTHORIZE_OWNER_REQUIRED');
  assert.equal(budget.get({ missionId: 'auth-mission-0009' }).budgetMicroUsd, 2_000_000);
});

test('authorization after spend is rejected and a lowered cap cannot be raised', async () => {
  const { env, budget } = runtimeEnv();
  budget.reserve({ missionId: 'auth-mission-0007', reservationId: '00000000-0000-4000-8000-000000000807', amountMicroUsd: 150_000 });
  budget.settle({
    missionId: 'auth-mission-0007', reservationId: '00000000-0000-4000-8000-000000000807',
    actualMicroUsd: 20_000, costSource: 'provider'
  });
  const afterSpend = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-project-key': projectKey },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0007',
      clientMessageId: 'authclientmessage0007', authorizeMissionCostUsd: 5
    }
  }), env));
  assert.equal(afterSpend.status, 409);
  assert.equal(afterSpend.body.error, 'MISSION_COST_AUTHORIZE_AFTER_SPEND');
  assert.equal(budget.get({ missionId: 'auth-mission-0007' }).budgetMicroUsd, 2_000_000);

  budget.cap({ missionId: 'auth-mission-0008', capMicroUsd: 1_000_000 });
  const capped = await readChat(await handleXaiChat(chatRequest({
    headers: { 'x-nyaninja-project-key': projectKey },
    body: {
      message: 'inspect health', projectId, missionId: 'auth-mission-0008',
      clientMessageId: 'authclientmessage0008', authorizeMissionCostUsd: 5
    }
  }), env));
  assert.equal(capped.status, 409);
  assert.equal(capped.body.error, 'MISSION_COST_AUTHORIZE_CAPPED');
  assert.equal(budget.get({ missionId: 'auth-mission-0008' }).budgetMicroUsd, 1_000_000);
});
