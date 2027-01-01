#!/usr/bin/env node
/**
 * Start or record a bounded live NyaNinja self-maintenance assignment.
 * Secrets are read from the environment and never printed. A missing project
 * key, chat URL or model connection is reported as blocked, not as success.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessServiceAuthHeaders, classifyProductionHttpFailure } from '../src/runner/production-http.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.NYANINJA_ASSIGNMENT_OUT || resolve(ROOT, 'artifacts/live-autonomous-assignment.json');
const MAX_BUDGET_MICRO_USD = 2_000_000;
const expectedSha = process.env.NYANINJA_EXPECTED_SHA || '';
const approved = process.env.NYANINJA_APPROVE_LIVE_SPEND === '2USD';
const chatUrl = process.env.NYANINJA_CHAT_URL || 'https://nyaninja.cryptchat.chat/api/chat';
const healthUrl = process.env.NYANINJA_HEALTH_URL || 'https://nyaninja.cryptchat.chat/health';
const projectId = process.env.NYANINJA_PROJECT_ID || '';
const projectKey = process.env.NYANINJA_PROJECT_KEY || '';
const construction = process.argv.includes('--construction');
const preflightOnly = process.argv.includes('--preflight-only');
const missionId = process.env.NYANINJA_MISSION_ID || ((construction ? 'live-construction-' : 'live-self-') + randomUUID());
const CONSTRUCTION_MESSAGE = 'Build a 3D model in Blender of a base and a bracket. The bracket must be connected to the base. ' +
  'Develop and verify an algorithm for the deflection of a 0.4 m aluminium bracket carrying 30 N, store the method, ' +
  'search for the lightest cross-section with at most 4 mm deflection, construct exactly that candidate, ' +
  'inspect the rendered views, repair any measured defect, and deliver the GLB.';
const CONSTRUCTION_CHECKS = {
  algorithm_evaluate: 'passed', application_invoke: 'ok', application_visual_observe: 'ok', chat_asset_import_engine_manifest: 'candidate_stored'
};
const message = process.env.NYANINJA_ASSIGNMENT_MESSAGE || (construction ? CONSTRUCTION_MESSAGE : null) ||
  'Inspect NyaNinja’s own codebase Neuralwiz/nyaninja, identify one real bounded defect, repair it in an isolated workspace, run the relevant tests, and stop before GitHub writeback so the owner can approve publication.';

function redact(value) {
  return String(value ?? '')
    .replace(/(?:sk|xai)-[A-Za-z0-9_-]{12,}/gi, '[redacted]')
    .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, '[redacted]');
}

async function writeReceipt(receipt) {
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({
    status: receipt.status,
    liveModelAutonomy: receipt.liveModelAutonomy,
    out: OUT,
    reason: receipt.reason ?? null
  }) + '\n');
}

function parseDone(stream) {
  // A status/delta frame (even one containing an `answer` field) is not
  // completion. Only a terminal SSE `done` event may supply the receipt.
  const frames = String(stream).replace(/\r\n/g, '\n').split(/\n\n+/);
  for (let index = frames.length - 1; index >= 0; index--) {
    const lines = frames[index].split('\n');
    if (!lines.some(line => line.trim() === 'event: done')) continue;
    const data = lines.filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n');
    try {
      const receipt = JSON.parse(data);
      if (receipt && typeof receipt === 'object' &&
          typeof receipt.status === 'string') return receipt;
    } catch { /* Missing or malformed terminal receipt is not success. */ }
  }
  return null;
}

async function readHealth() {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(15_000) });
    const body = await response.json();
    return {
      ok: response.ok && body?.ok === true,
      tag: typeof body?.version?.tag === 'string' ? body.version.tag : null,
      versionId: typeof body?.version?.id === 'string' ? body.version.id : null
    };
  } catch (error) {
    return { ok: false, tag: null, versionId: null, reason: redact(error?.message).slice(0, 160) };
  }
}

async function postChat({ message: text, missionId: id, clientMessageId, maxMissionCostUsd }) {
  const response = await fetch(chatUrl, {
    method: 'POST',
    redirect: 'manual',
    // The invalid-cap request is a short no-model probe. Actual assignments
    // are bounded rather than allowed to hang indefinitely on an SSE stream.
    signal: AbortSignal.timeout(maxMissionCostUsd === 0 ? 15_000 : 20 * 60_000),
    headers: {
      'content-type': 'application/json',
      'x-nyaninja-project-key': projectKey,
      ...accessServiceAuthHeaders()
    },
    body: JSON.stringify({
      clientMessageId,
      missionId: id,
      projectId,
      message: text,
      history: [],
      images: [],
      webSearch: false,
      stream: true,
      ...(maxMissionCostUsd !== undefined ? { maxMissionCostUsd } : {})
    })
  });
  const stream = await response.text();
  const accessFailure = classifyProductionHttpFailure({
    status: response.status,
    headers: response.headers,
    bodyText: stream,
    redirected: response.redirected === true
  });
  return { response, done: accessFailure ? null : parseDone(stream), stream: accessFailure ? '' : stream, accessFailure };
}

// An empty message is rejected by every server version, so this probe spends nothing.
async function serverEnforcesCostCap() {
  try {
    const probe = await postChat({ message: '', missionId, clientMessageId: 'live-cap-probe-' + randomUUID(), maxMissionCostUsd: 0 });
    return probe.response.status === 400 && JSON.parse(probe.stream).error === 'CHAT_MISSION_COST_CAP_INVALID';
  } catch {
    return false;
  }
}

const started = Date.now();
const health = await readHealth();
const base = {
  schema: 'nyaninja/live-autonomous-assignment/v1',
  chatUrl,
  healthUrl,
  productionHealth: health,
  projectIdPresent: /^[a-f0-9]{32}$/.test(projectId),
  projectKeyPresent: projectKey.length >= 32,
  missionId,
  assignmentDigest: createHash('sha256').update(message).digest('hex'),
  writeback: 'owner_approval_required',
  expectedSha: expectedSha || null,
  maxBudgetMicroUsd: MAX_BUDGET_MICRO_USD,
  startedAt: new Date(started).toISOString()
};

if (preflightOnly) {
  const refusal = await preflight({ requireApproval: false });
  await writeReceipt({
    ...base,
    status: refusal ? 'blocked' : 'ready_for_live',
    liveModelAutonomy: 'not_run',
    spendApproved: approved,
    preflightOnly: true,
    zeroModelRequests: true,
    costCapContract: refusal ? 'not_confirmed' : 'invalid-cap-rejected',
    reason: refusal,
    elapsedMs: Date.now() - started
  });
  if (refusal) process.exitCode = 2;
} else if (construction && !approved) {
  await writeReceipt({
    ...base,
    status: 'not_run',
    liveModelAutonomy: 'not_run',
    reason: 'LIVE_SPEND_NOT_APPROVED',
    message,
    expectedTools: Object.keys(CONSTRUCTION_CHECKS),
    command: 'NYANINJA_PROJECT_ID=... NYANINJA_PROJECT_KEY=... NYANINJA_EXPECTED_SHA=... NYANINJA_APPROVE_LIVE_SPEND=2USD node scripts/run-live-autonomous-assignment.mjs --construction',
    elapsedMs: Date.now() - started
  });
} else if (!/^[a-f0-9]{32}$/.test(projectId) || projectKey.length < 32) {
  await writeReceipt({
    ...base,
    status: 'blocked',
    liveModelAutonomy: 'not_run',
    reason: 'PRODUCTION_PROJECT_ACCESS_UNAVAILABLE',
    reproduciblePath: {
      studio: 'https://nyaninja.cryptchat.chat',
      chat: 'POST /api/chat with the existing Studio project key',
      health: 'GET /health and compare version.tag with the intended main SHA',
      message,
      continuation: 'If the first turn ends with remaining plan, send fortsätt in the same Mission. NyaNinja resumes the saved run, original goal, journal and checkpoint.',
      writeback: 'github_writeback_prepare then owner-approved github_writeback_publish; never the default branch',
      command: 'NYANINJA_PROJECT_ID=... NYANINJA_PROJECT_KEY=... NYANINJA_EXPECTED_SHA=... NYANINJA_APPROVE_LIVE_SPEND=2USD npm run mission:live-assignment'
    },
    elapsedMs: Date.now() - started
  });
  process.exitCode = 2;
} else {
  const refusal = await preflight();
  if (refusal) {
    await writeReceipt({ ...base, status: 'blocked', liveModelAutonomy: 'not_run', reason: refusal, elapsedMs: Date.now() - started });
    process.exitCode = 2;
  } else {
    await runAssignment();
  }
}

// Preflight has no model calls. The actual first owner chat supplies the hard
// mission cap, enforced by the HTTP handler before runtime/model dispatch.
// A syntactically invalid cap is an intentional zero-spend contract probe.
async function preflight({ requireApproval = true } = {}) {
  if (requireApproval && !approved) return 'LIVE_SPEND_NOT_APPROVED';
  if (!/^[a-f0-9]{40}$/.test(expectedSha)) return 'EXPECTED_SHA_REQUIRED';
  if (!health.ok || health.tag !== expectedSha) return 'PRODUCTION_REVISION_MISMATCH';
  const history = new URL('/v1/projects/' + projectId + '/missions/' + encodeURIComponent(missionId) + '/chat', chatUrl);
  const existing = await fetch(history, {
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    headers: { 'x-nyaninja-project-key': projectKey, ...accessServiceAuthHeaders() }
  }).catch(() => null);
  const existingBody = existing?.status === 404 ? await existing.json().catch(() => null) : null;
  if (existingBody?.error !== 'MISSION_NOT_FOUND') return 'FRESH_MISSION_REQUIRED';
  if (!(await serverEnforcesCostCap())) return 'MISSION_COST_CAP_CONTRACT_UNVERIFIED';
  return null;
}

function turnEvidence(done) {
  const metrics = done?.engineeringMetrics ?? done?.coworkerEvaluation?.metrics ?? null;
  return {
    runId: done?.runId ?? null,
    missionId: done?.missionId ?? null,
    status: done?.status ?? null,
    deliveryStatus: done?.deliveryStatus ?? null,
    outcomeVerification: done?.outcomeVerification ?? null,
    planDigest: done?.planDigest ?? null,
    resultDigest: done?.resultDigest ?? null,
    independentReceiptId: done?.independentReceiptId ?? null,
    chainIntegrity: done?.chainIntegrity ?? null,
    durationMs: done?.durationMs ?? null,
    modelCalls: done?.progress?.modelCalls ?? null,
    runCostUsd: Number.isFinite(done?.runCostUsd) ? done.runCostUsd : null,
    toolCalls: Array.isArray(done?.receipts) ? done.receipts.filter(row => row?.kind === 'tool').length : null,
    repeatedIdenticalCalls: metrics?.repeatedIdenticalCalls ?? null,
    failedTools: metrics?.failedTools ?? null,
    recoveryRequired: metrics?.recoveryRequired ?? null,
    missionBudget: done?.missionBudget ?? null,
    remainingLimitations: done?.remainingLimitations ?? []
  };
}

async function runAssignment() {
  const first = await postChat({
    message,
    missionId,
    clientMessageId: 'live-assignment-' + randomUUID(),
    maxMissionCostUsd: MAX_BUDGET_MICRO_USD / 1e6
  });
  let done = first.done;
  const turns = [turnEvidence(done)];
  const tools = new Set();
  let deliveredSha = null;
  let asset = null;
  const noteTools = turn => {
    for (const item of turn?.receipts ?? []) {
      if (item?.kind !== 'tool' || item.status !== 'ok' || !Object.hasOwn(CONSTRUCTION_CHECKS, item.name) || CONSTRUCTION_CHECKS[item.name] !== item.outputStatus) continue;
      tools.add(item.name);
      if (item.name === 'chat_asset_import_engine_manifest') deliveredSha = item.assetSha256 ?? null;
    }
    if (turn?.chatAsset) asset = turn.chatAsset;
  };
  noteTools(done);
  let continued = false;
  const budget = done?.missionBudget;
  if (first.response.ok && done?.status === 'completed_with_caveat' && done.deliveryStatus !== 'verified' &&
      done.missionId === missionId && budget?.remainingMicroUsd > 0 && budget.budgetMicroUsd <= MAX_BUDGET_MICRO_USD) {
    continued = true;
    const second = await postChat({
      message: 'fortsätt',
      missionId,
      clientMessageId: 'live-assignment-continue-' + randomUUID(),
      maxMissionCostUsd: MAX_BUDGET_MICRO_USD / 1e6
    });
    done = second.done;
    turns.push(turnEvidence(done));
    noteTools(done);
  }
  const live = Boolean(done && ['completed', 'completed_with_caveat', 'awaiting_approval'].includes(done.status));
  const spent = done?.missionBudget?.spentMicroUsd;
  const observedTools = Object.keys(CONSTRUCTION_CHECKS).filter(name => tools.has(name));
  const constructed = !construction || (observedTools.length === Object.keys(CONSTRUCTION_CHECKS).length &&
    typeof asset?.assetId === 'string' && asset.assetId.length > 0 && /^[a-f0-9]{64}$/.test(asset.sha256 ?? '') && asset.sha256 === deliveredSha &&
    Number.isSafeInteger(done?.missionBudget?.budgetMicroUsd) && done.missionBudget.budgetMicroUsd <= MAX_BUDGET_MICRO_USD);
  const verified = live && constructed && done.missionId === missionId && done.projectId === projectId &&
    done.deliveryStatus === 'verified' && done.outcomeVerification === 'passed' &&
    done.chainIntegrity === 'verified' && /^[a-f0-9]{64}$/.test(done.resultDigest ?? '') &&
    /^[a-f0-9]{64}$/.test(done.planDigest ?? '') && Boolean(done.independentReceiptId) &&
    Number.isSafeInteger(done?.missionBudget?.budgetMicroUsd) &&
    done.missionBudget.budgetMicroUsd > 0 &&
    done.missionBudget.budgetMicroUsd <= MAX_BUDGET_MICRO_USD &&
    Number.isSafeInteger(spent) && spent >= 0 && spent <= MAX_BUDGET_MICRO_USD;
  await writeReceipt({
    ...base,
    status: verified ? 'verified' : live ? 'not_verified' : 'blocked',
    liveModelAutonomy: verified ? 'verified_delivery' : done ? 'attempted' : 'not_run',
    httpStatus: first.response.status,
    continued,
    runId: done?.runId ?? null,
    turns,
    progress: done?.progress ?? null,
    spentMicroUsd: Number.isSafeInteger(spent) ? spent : null,
    ...(construction ? {
      observedTools,
      chatAsset: asset ? { assetId: asset.assetId ?? null, sha256: asset.sha256 ?? null } : null
    } : {}),
    answer: done?.answer ? redact(done.answer).slice(0, 2000) : null,
    reason: verified ? null : live ? (constructed ? 'VERIFIED_DELIVERY_EVIDENCE_MISSING' : 'CONSTRUCTION_EVIDENCE_MISSING') : (first.accessFailure || redact(done?.reason || first.stream).slice(0, 240)),
    elapsedMs: Date.now() - started
  });
  if (!verified) process.exitCode = 1;
}
