import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { createDurableObjectChatStartDiagnosticStore } from '../src/core/durable-object-chat-start-diagnostic-store.mjs';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const signingKey = Buffer.alloc(32, 7).toString('base64');
const projectId = 'ab'.repeat(16);
const projectKey = 'cd'.repeat(32);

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

test('chat start diagnostics keep the last 50 secret-free entries', () => {
  const store = createDurableObjectChatStartDiagnosticStore({ storage: memoryStorage(), now: () => 1_700_000_000_000 });
  for (let index = 0; index < 52; index += 1) {
    store.record({
      projectId,
      missionId: 'mission-diagnostic',
      error: 'CHAT_MESSAGE_INVALID',
      stage: 'http_admission',
      status: 400,
      authorizeMissionCostUsd: true,
      errorName: 'Response',
      versionId: '02c36886-ffb6-4e06-b8d1-f0ea668d845e',
      versionTag: '74f123666b0b84ee27498e060cd29a6fe0ef9d89'
    });
  }
  const entries = store.list();
  assert.equal(entries.length, 50);
  const serialized = JSON.stringify(entries);
  assert.equal(serialized.includes(projectKey), false);
  assert.equal(serialized.includes('CF_Authorization'), false);
  assert.equal(serialized.includes('Bygg'), false);
  assert.equal(entries[0].error, 'CHAT_MESSAGE_INVALID');
  assert.equal(entries.at(-1).authorizeMissionCostUsd, true);
});

test('a rejected owner chat records one diagnostic and only the owner can read it', async () => {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: signingKey });
  await coordinator.authorizeProjectAccess({ projectId, projectKey });
  const env = {
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    CF_VERSION_METADATA: { id: 'version-1', tag: '74f123666b0b84ee27498e060cd29a6fe0ef9d89' },
    REPAIR_COORDINATOR: { getByName() { return coordinator; } }
  };
  const rejected = await handleRepairControlRequest(new Request('https://nyaninja.cryptchat.chat/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-nyaninja-project-key': projectKey,
      cookie: 'CF_Authorization=secret-access-jwt'
    },
    body: JSON.stringify({
      projectId,
      missionId: 'mission-too-long',
      clientMessageId: 'clientmessage0001',
      message: 'x'.repeat(4001),
      authorizeMissionCostUsd: 5
    })
  }), env);
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).error, 'CHAT_MESSAGE_INVALID');

  const owner = await handleRepairControlRequest(new Request(
    'https://nyaninja.cryptchat.chat/v1/projects/' + projectId + '/chat-start-diagnostics',
    { headers: { 'x-nyaninja-project-key': projectKey } }
  ), env);
  assert.equal(owner.status, 200);
  const payload = await owner.json();
  assert.equal(payload.diagnostics.length, 1);
  assert.equal(payload.diagnostics[0].error, 'CHAT_MESSAGE_INVALID');
  assert.equal(payload.diagnostics[0].stage, 'http_admission');
  assert.equal(payload.diagnostics[0].authorizeMissionCostUsd, true);
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes(projectKey), false);
  assert.equal(serialized.includes('secret-access-jwt'), false);
  assert.equal(serialized.includes('x'.repeat(40)), false);

  const denied = await handleRepairControlRequest(new Request(
    'https://nyaninja.cryptchat.chat/v1/projects/' + projectId + '/chat-start-diagnostics',
    { headers: { 'x-nyaninja-agent-grant': 'ef'.repeat(32) } }
  ), env);
  assert.equal(denied.status, 403);
});

test('a duck-typed GET /api/chat still returns method not allowed', async () => {
  const response = await handleRepairControlRequest({
    url: 'https://nyaninja.cryptchat.chat/api/chat',
    method: 'GET',
    headers: new Headers({ cookie: '__Host-nyaninja_artifact=forged' }),
    async text() { return ''; },
    async json() { return {}; }
  }, { REPAIR_COORDINATOR: { getByName() { return {}; } } });
  assert.equal(response.status, 405);
  assert.equal((await response.json()).error, 'METHOD_NOT_ALLOWED');
});
