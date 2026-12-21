#!/usr/bin/env node
/**
 * Bounded external-agent client for a production or local NyaNinja Worker.
 * Reuses the existing project chat, replay, workspace and credits APIs.
 * Prefers a delegated grant over the owner project key.
 * It never reads Worker secrets and never prints credentials.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { accessServiceAuthHeaders, classifyProductionHttpFailure, readProductionResponse } from '../src/runner/production-http.mjs';

const origin = process.env.NYANINJA_ORIGIN || 'https://nyaninja.cryptchat.chat';
const projectId = process.env.NYANINJA_PROJECT_ID;
const projectKey = process.env.NYANINJA_PROJECT_KEY;
const agentGrant = process.env.NYANINJA_AGENT_GRANT;
const message = process.argv.slice(2).join(' ').trim();
const outDir = process.env.NYANINJA_AGENT_OUT || '/tmp/nyaninja-external-agent';
const timeoutMs = Number(process.env.NYANINJA_MISSION_TIMEOUT_MS || 480000);
const maxSpendUsd = Number(process.env.NYANINJA_MAX_SPEND_USD || 1);
const force = process.env.NYANINJA_FORCE === '1';

if (!/^[a-f0-9]{32}$/.test(projectId || '')) throw new Error('NYANINJA_PROJECT_CREDENTIALS_REQUIRED');
if (agentGrant != null && agentGrant !== '' && !/^[a-f0-9]{64}$/.test(agentGrant)) {
  throw new Error('NYANINJA_AGENT_GRANT_INVALID');
}
if (!agentGrant && !/^[a-f0-9]{64}$/.test(projectKey || '')) {
  throw new Error('NYANINJA_PROJECT_CREDENTIALS_REQUIRED');
}
if (!message || message.length > 4000) throw new Error('NYANINJA_MISSION_MESSAGE_INVALID');

const headers = {
  'content-type': 'application/json',
  accept: 'application/json',
  'x-nyaninja-delegation-depth': '1',
  ...accessServiceAuthHeaders(),
  ...(agentGrant ? { 'x-nyaninja-agent-grant': agentGrant } : { 'x-nyaninja-project-key': projectKey })
};

async function readJson(path) {
  const response = await fetch(origin + path, { headers, redirect: 'manual' });
  const parsed = await readProductionResponse(response);
  if (parsed.failure === 'PRODUCTION_ACCESS_REQUIRED') throw new Error('PRODUCTION_ACCESS_REQUIRED');
  if (parsed.failure) throw new Error(parsed.failure);
  return { status: parsed.status, body: parsed.body };
}

mkdirSync(outDir, { recursive: true });
const priorPath = outDir + '/summary.json';
if (!force && existsSync(priorPath)) {
  try {
    const prior = JSON.parse(readFileSync(priorPath, 'utf8'));
    if (prior?.message === message && prior?.replay?.outcomeVerification === 'passed') {
      throw new Error('EXTERNAL_AGENT_REPEAT_WITHOUT_NEW_EVIDENCE');
    }
  } catch (error) {
    if (String(error?.message) === 'EXTERNAL_AGENT_REPEAT_WITHOUT_NEW_EVIDENCE') throw error;
  }
}

let creditsBefore;
try {
  creditsBefore = await readJson('/api/credits?projectId=' + projectId);
} catch (error) {
  const reason = String(error?.message || 'CREDITS_UNAVAILABLE');
  const blocked = {
    origin, projectId, message, status: 'blocked', liveModelAutonomy: 'not_run',
    reason, outcomeVerification: 'not_run'
  };
  writeFileSync(outDir + '/summary.json', JSON.stringify(blocked, null, 2) + '\n');
  console.log(JSON.stringify(blocked, null, 2));
  process.exit(reason === 'PRODUCTION_ACCESS_REQUIRED' ? 2 : 1);
}
if (creditsBefore.status !== 200) throw new Error(creditsBefore.body?.error || 'CREDITS_UNAVAILABLE');
if (typeof creditsBefore.body.remainingUsd === 'number' && creditsBefore.body.remainingUsd < maxSpendUsd) {
  throw new Error('EXTERNAL_AGENT_BUDGET_INSUFFICIENT');
}

const missionId = process.env.NYANINJA_MISSION_ID || ('ext-' + randomBytes(8).toString('hex'));
const clientMessageId = 'ea' + randomBytes(12).toString('hex');

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
const startedAt = Date.now();
const chat = await fetch(origin + '/api/chat', {
  method: 'POST',
  redirect: 'manual',
  headers: { ...headers, accept: 'text/event-stream' },
  body: JSON.stringify({
    message, projectId, missionId, clientMessageId, stream: true, webSearch: false, delegationDepth: 1
  }),
  signal: controller.signal
});
const chatPreview = chat.ok ? '' : await chat.clone().text();
const chatAccess = classifyProductionHttpFailure({
  status: chat.status,
  headers: chat.headers,
  bodyText: chatPreview,
  redirected: chat.redirected === true
});
if (chatAccess) {
  clearTimeout(timer);
  throw new Error(chatAccess);
}
if (!chat.ok) {
  clearTimeout(timer);
  throw new Error('CHAT_HTTP_' + chat.status);
}

const events = [];
let buffer = '';
const decoder = new TextDecoder();
for await (const chunk of chat.body) {
  buffer += decoder.decode(chunk, { stream: true });
  const parts = buffer.split('\n\n');
  buffer = parts.pop() ?? '';
  for (const part of parts) {
    let event = 'message';
    let data = '';
    for (const line of part.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!data) continue;
    let parsed = data;
    try { parsed = JSON.parse(data); } catch {}
    events.push({ event, data: parsed });
  }
}
clearTimeout(timer);

const done = [...events].reverse().find(item => item.event === 'done')?.data ?? null;
const replay = await readJson('/v1/projects/' + projectId + '/missions/' + missionId + '/replay?limit=600');
const creditsAfter = await readJson('/api/credits?projectId=' + projectId);
const spentTodayDelta = typeof creditsBefore.body.spentTodayUsd === 'number' && typeof creditsAfter.body.spentTodayUsd === 'number'
  ? Number((creditsAfter.body.spentTodayUsd - creditsBefore.body.spentTodayUsd).toFixed(6))
  : typeof creditsBefore.body.remainingUsd === 'number' && typeof creditsAfter.body.remainingUsd === 'number'
    ? Number((creditsBefore.body.remainingUsd - creditsAfter.body.remainingUsd).toFixed(6))
    : null;
const summary = {
  origin, projectId, missionId, clientMessageId, message,
  auth: agentGrant ? 'delegated_agent_grant' : 'owner_project_key',
  elapsedMs: Date.now() - startedAt,
  status: done?.status ?? 'incomplete',
  executionCompleted: done?.executionCompleted === true,
  outcomeVerification: done?.outcomeVerification ?? replay.body?.outcomeVerification ?? 'not_run',
  resultDigest: done?.resultDigest ?? null,
  recoveryNeeded: done?.recoveryNeeded === true,
  reason: done?.reason ?? null,
  runId: done?.runId ?? null,
  receiptCount: Array.isArray(done?.receipts) ? done.receipts.length : 0,
  replay: {
    httpStatus: replay.status,
    chainIntegrity: replay.body?.chainIntegrity ?? null,
    outcomeVerification: replay.body?.outcomeVerification ?? null,
    journalEntryCount: replay.body?.journalEntryCount ?? null,
    subjects: (replay.body?.items ?? []).filter(item => item.kind === 'tool').map(item => ({
      name: item.name, status: item.status, subject: item.subject ?? null
    }))
  },
  cost: {
    remainingUsdBefore: creditsBefore.body.remainingUsd ?? null,
    remainingUsdAfter: creditsAfter.body.remainingUsd ?? null,
    spentTodayDeltaUsd: spentTodayDelta,
    runCostUsd: done?.runCostUsd ?? null
  },
  answer: typeof done?.answer === 'string' ? done.answer : null
};
writeFileSync(outDir + '/summary.json', JSON.stringify(summary, null, 2) + '\n');
writeFileSync(outDir + '/replay.json', JSON.stringify(replay.body, null, 2) + '\n');
console.log(JSON.stringify({
  missionId, status: summary.status, elapsedMs: summary.elapsedMs,
  executionCompleted: summary.executionCompleted,
  outcomeVerification: summary.outcomeVerification,
  receiptCount: summary.receiptCount, chainIntegrity: summary.replay.chainIntegrity,
  spentTodayDeltaUsd: spentTodayDelta, answerPreview: summary.answer?.slice(0, 400) ?? null
}, null, 2));
