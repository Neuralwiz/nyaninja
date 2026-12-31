import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');
const { NyaNinjaChatRunHost } = await import('../src/runner/chat-run-host.mjs');

const signingKey = Buffer.alloc(32, 7).toString('base64');

function hostStorage() {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  return storage;
}

function rpcCoordinator(coordinator) {
  return new Proxy(coordinator, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return async (...args) => {
        const result = await value.apply(target, structuredClone(args));
        return result === undefined ? undefined : structuredClone(result);
      };
    }
  });
}

function wrapHost(host) {
  return {
    fetch(input, init) {
      const request = typeof input === 'string' || input instanceof URL ? new Request(input, init) : input;
      return host.fetch(request);
    }
  };
}

function studioFirstMessage({ projectId, missionId, authorize = true }) {
  return {
    message: 'Bygg en enkel sida',
    history: [],
    images: [],
    webSearch: true,
    stream: true,
    projectId,
    missionId,
    clientMessageId: crypto.randomUUID(),
    ...(authorize ? { authorizeMissionCostUsd: 5 } : {})
  };
}

async function hostedChat({ existingProject }) {
  const projectId = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const projectKey = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  const coordinator = rpcCoordinator(new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: signingKey }));
  if (existingProject) await coordinator.authorizeProjectAccess({ projectId, projectKey });
  const hosts = new Map();
  const coordinatorNs = { getByName() { return coordinator; } };
  const env = {
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: coordinatorNs,
    CHAT_RUN_HOST: {
      getByName(name) {
        if (!hosts.has(name)) {
          hosts.set(name, wrapHost(new NyaNinjaChatRunHost({
            id: { name },
            storage: hostStorage(),
            waitUntil() {}
          }, {
            XAI_API_KEY: 'xai-test-secret',
            RUNNER_RECEIPT_SIGNING_KEY: signingKey,
            REPAIR_COORDINATOR: coordinatorNs
          })));
        }
        return hosts.get(name);
      }
    }
  };
  return { projectId, projectKey, coordinator, env };
}

async function postStudioChat(env, { projectId, projectKey, body }) {
  const originalFetch = globalThis.fetch;
  let modelCalls = 0;
  globalThis.fetch = async url => {
    if (!String(url).includes('api.x.ai')) throw new Error('UNEXPECTED_FETCH ' + url);
    modelCalls += 1;
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: {
        model: 'grok-4.3',
        usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28, cost_in_usd_ticks: 0 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hej, jag är redo.' }] }]
      }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const response = await handleRepairControlRequest(new Request('https://nyaninja.cryptchat.chat/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://nyaninja.cryptchat.chat',
        'cf-connecting-ip': '198.51.100.90',
        'x-nyaninja-project-key': projectKey
      },
      body: JSON.stringify(body)
    }), env);
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    const done = [...text.matchAll(/^event: done\ndata: (.+)$/gm)].map(match => JSON.parse(match[1])).at(-1) ?? null;
    return { status: response.status, text, json, done, modelCalls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('hosted Studio first message authorizes $5 for a brand-new project and a new chat', async () => {
  for (const existingProject of [false, true]) {
    const session = await hostedChat({ existingProject });
    const missionId = crypto.randomUUID();
    const result = await postStudioChat(session.env, {
      projectId: session.projectId,
      projectKey: session.projectKey,
      body: studioFirstMessage({ projectId: session.projectId, missionId })
    });
    assert.equal(result.status, 200, result.text.slice(0, 300));
    assert.equal(result.json, null);
    assert.equal(result.done?.status, 'completed');
    assert.equal(result.modelCalls, 1);
    const budget = await session.coordinator.getMissionModelCostBudget({ missionId });
    assert.equal(budget.budgetMicroUsd, 5_000_000);
    assert.equal(budget.authorizedBudgetMicroUsd, 5_000_000);
    assert.equal(budget.authorization?.projectId, session.projectId);
    assert.equal(result.done?.missionBudget?.authorizedBudgetMicroUsd, 5_000_000);
  }
});

test('hosted Studio first message longer than 4000 characters is rejected before a mission starts', async () => {
  const session = await hostedChat({ existingProject: false });
  const missionId = crypto.randomUUID();
  const result = await postStudioChat(session.env, {
    projectId: session.projectId,
    projectKey: session.projectKey,
    body: {
      ...studioFirstMessage({ projectId: session.projectId, missionId }),
      message: '# Creative Mission — Original 3D Vertical Slice\n' + 'a'.repeat(4001)
    }
  });
  assert.equal(result.status, 400, result.text.slice(0, 300));
  assert.equal(result.json?.error, 'CHAT_MESSAGE_INVALID');
  assert.equal(result.modelCalls, 0);
});

test('hosted Studio first message without authorization keeps the $2 default', async () => {
  const session = await hostedChat({ existingProject: false });
  const missionId = crypto.randomUUID();
  const result = await postStudioChat(session.env, {
    projectId: session.projectId,
    projectKey: session.projectKey,
    body: studioFirstMessage({ projectId: session.projectId, missionId, authorize: false })
  });
  assert.equal(result.status, 200, result.text.slice(0, 300));
  const budget = await session.coordinator.getMissionModelCostBudget({ missionId });
  assert.equal(budget.budgetMicroUsd, 2_000_000);
  assert.equal(budget.authorizedBudgetMicroUsd, null);
});
