import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  CHAT_BODY_LIMIT,
  chatModelConfigured,
  composeChatDeliveryAnswer,
  createChatHttpHandler,
  handleXaiChat
} from '../src/runner/chat-http-handler.mjs';
import { handleXaiChat as exportedHandleXaiChat } from '../src/runner/worker-api.mjs';

test('chat HTTP handler stays bound to the existing worker export', async () => {
  const api = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const runtime = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(runtime, /createChatHttpHandler\(\{\s*runChat: runNyaNinjaChat,/);
  assert.match(api, /export \{ chatMessageIdempotencyKey, handleXaiChat, repairWouldRun \}/);
  assert.match(api, /if \(url\.pathname === '\/api\/chat'\) return await routeChat\(request, env\);/);
  assert.equal(typeof exportedHandleXaiChat, 'function');
  assert.equal(CHAT_BODY_LIMIT, 4 * 1024 * 1024);
});

test('chat admission rejects method, origin and missing model before any runner call', async () => {
  let runs = 0;
  const handler = createChatHttpHandler({
    runChat: async () => { runs += 1; return { status: 'completed', answer: 'nope' }; },
    accruedRunCostUsd: () => null
  });
  const env = { XAI_API_KEY: 'xai-test-secret' };

  const method = await handler(new Request('https://repair.example/api/chat', { method: 'GET' }), env);
  assert.equal(method.status, 405);
  assert.equal((await method.json()).error, 'METHOD_NOT_ALLOWED');

  const origin = await handler(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    body: '{}'
  }), env);
  assert.equal(origin.status, 403);
  assert.equal((await origin.json()).error, 'CHAT_ORIGIN_REJECTED');

  const missing = await handler(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }), {});
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).error, 'XAI_API_KEY_NOT_CONFIGURED');
  assert.equal(chatModelConfigured({ MODEL_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'https://ollama.example' }), true);
  assert.equal(runs, 0);
});

test('chat admission still requires an owner mission message before the runner starts', async () => {
  let runs = 0;
  createChatHttpHandler({
    runChat: async () => { runs += 1; return { status: 'completed', answer: 'nope' }; },
    accruedRunCostUsd: () => null
  });
  const response = await handleXaiChat(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.44' },
    body: JSON.stringify({ message: 'hej', history: [], webSearch: false })
  }), { XAI_API_KEY: 'xai-test-secret' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'MODEL_CALL_REQUIRES_USER_MISSION');
  assert.equal(runs, 0);
});

test('chat delivery text stays the same for live SSE and a later Studio restore', () => {
  assert.match(composeChatDeliveryAnswer({
    status: 'blocked', reason: 'COST_CEILING_EXCEEDED',
    budgetDetails: { remainingMicroUsd: 120_000, requestedMicroUsd: 250_000 }
  }), /Återstående tillgänglig budget: 0\.1200 USD\. Nästa reservation: 0\.2500 USD/);
  assert.match(composeChatDeliveryAnswer({
    status: 'blocked', reason: 'MODEL_TIMEOUT', checkpointSaved: true
  }), /Skriv fortsätt i samma uppdrag/);
  assert.match(composeChatDeliveryAnswer({
    status: 'failed', reason: 'XAI_REQUEST_REJECTED'
  }), /Agentkörningen stoppades säkert \(XAI_REQUEST_REJECTED\)/);
  assert.equal(composeChatDeliveryAnswer({
    status: 'completed', answer: 'The slice is saved.'
  }), 'The slice is saved.');
  const github = composeChatDeliveryAnswer({
    status: 'blocked',
    connectionHandoff: { provider: 'github', action: 'connect' }
  }, { requestUrl: 'https://repair.example/api/chat', projectId: 'c'.repeat(32) });
  assert.match(github, /https:\/\/repair\.example\/connections\.html\?projectId=/);
  assert.match(composeChatDeliveryAnswer({
    status: 'blocked', reason: 'RUN_TIME_BUDGET',
    receipts: [{ kind: 'tool', name: 'web_read', status: 'ok', output: { status: 'ok', url: 'https://example.com/docs', title: 'Docs' } }]
  }), /Jag hann läsa 1 webbkällor[\s\S]*https:\/\/example\.com\/docs/);
  const partial = composeChatDeliveryAnswer({
    status: 'blocked', reason: 'COST_CEILING_EXCEEDED',
    receipts: [
      { kind: 'tool', name: 'search_web', status: 'ok', output: { sources: [{ title: 'Spec', url: 'https://example.com/spec' }] } },
      { kind: 'tool', name: 'web_read', status: 'ok', output: { status: 'ok', url: 'https://example.com/docs', title: 'Docs' } }
    ]
  });
  assert.match(partial, /Lästa källor:[\s\S]*https:\/\/example\.com\/docs/);
  assert.match(partial, /Sökkandidater som inte lästes eller verifierades:[\s\S]*https:\/\/example\.com\/spec/);
  assert.match(partial, /Ingen ny betald sökning eller modellrunda kördes efter budgetstoppet/);
  assert.doesNotMatch(partial, /verifierad sanning|completed successfully/i);
  const salvaged = composeChatDeliveryAnswer({
    status: 'blocked', reason: 'COST_CEILING_EXCEEDED',
    receipts: [
      { kind: 'tool', name: 'web_read', status: 'ok', output: { status: 'ok', url: 'https://example.com/docs', title: 'Docs' } }
    ],
    partialEvidence: [{
      url: 'https://example.com/docs', title: 'Docs',
      excerpt: 'The API returns a version tag.', truncated: false
    }]
  });
  assert.match(salvaged, /Ofullständiga utdrag från redan lästa sidor:[\s\S]*The API returns a version tag\./);
  assert.match(salvaged, /Utdragen är citerade sidtexter, inte en färdig analys/);
  assert.doesNotMatch(salvaged, /verifierad sanning|completed successfully/i);
});


test('delegated chat grant cannot permanently lower an owner Mission budget', async () => {
  let runs = 0;
  const handler = createChatHttpHandler({
    runChat: async () => { runs += 1; return { status: 'completed', answer: 'incorrect' }; },
    accruedRunCostUsd: () => null
  });
  const result = await handler(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-nyaninja-agent-grant': 'f'.repeat(64),
      'cf-connecting-ip': '198.51.100.215'
    },
    body: JSON.stringify({
      projectId: 'a'.repeat(32), missionId: 'existing-owner-mission',
      clientMessageId: 'delegated-budget-000001', message: 'Continue', maxMissionCostUsd: 0.01
    })
  }), { XAI_API_KEY: 'xai-test-secret' });
  assert.equal(result.status, 403);
  assert.equal((await result.json()).error, 'OWNER_MISSION_COST_CAP_DENIED');
  assert.equal(runs, 0);
});
