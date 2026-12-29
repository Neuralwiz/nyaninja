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
const OUT = resolve(ROOT, 'artifacts/live-autonomous-assignment.json');
const chatUrl = process.env.NYANINJA_CHAT_URL || 'https://nyaninja.cryptchat.chat/api/chat';
const healthUrl = process.env.NYANINJA_HEALTH_URL || 'https://nyaninja.cryptchat.chat/health';
const projectId = process.env.NYANINJA_PROJECT_ID || '';
const projectKey = process.env.NYANINJA_PROJECT_KEY || '';
const construction = process.argv.includes('--construction');
const missionId = process.env.NYANINJA_MISSION_ID || ((construction ? 'live-construction-' : 'live-self-') + randomUUID());
// The construction acceptance is one owner turn on a fresh Mission whose
// durable model budget the server caps at this amount.
const CONSTRUCTION_BUDGET_USD = 2;
const CONSTRUCTION_MESSAGE = 'Build a 3D model in Blender of a base and a bracket. The bracket must be connected to the base. ' +
  'Develop and verify an algorithm for the deflection of a 0.4 m aluminium bracket carrying 30 N, store the method, ' +
  'search for the lightest cross-section with at most 4 mm deflection, construct exactly that candidate, ' +
  'inspect the rendered views, repair any measured defect, and deliver the GLB.';
const CONSTRUCTION_CHECKS = ['algorithm_evaluate', 'application_invoke', 'application_visual_observe', 'chat_asset_import_engine_manifest'];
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
  return [...String(stream).matchAll(/^data: (.+)$/gm)].map(([, value]) => {
    try { return JSON.parse(value); } catch { return null; }
  }).find(item => item && typeof item.answer === 'string');
}

async function readHealth() {
  try {
    const response = await fetch(healthUrl);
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
  startedAt: new Date(started).toISOString()
};

if (construction && process.env.NYANINJA_APPROVE_PAID_RUN !== 'construction-2usd') {
  await writeReceipt({
    ...base,
    status: 'not_run',
    liveModelAutonomy: 'not_run',
    reason: 'PAID_RUN_NOT_APPROVED',
    budgetUsd: CONSTRUCTION_BUDGET_USD,
    message,
    expectedTools: CONSTRUCTION_CHECKS,
    command: 'NYANINJA_APPROVE_PAID_RUN=construction-2usd NYANINJA_PROJECT_ID=... NYANINJA_PROJECT_KEY=... node scripts/run-live-autonomous-assignment.mjs --construction',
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
      command: 'NYANINJA_PROJECT_ID=... NYANINJA_PROJECT_KEY=... npm run mission:live-assignment'
    },
    elapsedMs: Date.now() - started
  });
  process.exitCode = 2;
} else if (construction && !(await serverEnforcesCostCap())) {
  await writeReceipt({ ...base, status: 'blocked', liveModelAutonomy: 'not_run', reason: 'MISSION_COST_CAP_UNSUPPORTED', budgetUsd: CONSTRUCTION_BUDGET_USD, elapsedMs: Date.now() - started });
  process.exitCode = 2;
} else {
  const first = await postChat({
    message,
    missionId,
    clientMessageId: 'live-assignment-' + randomUUID(),
    ...(construction ? { maxMissionCostUsd: CONSTRUCTION_BUDGET_USD } : {})
  });
  let done = first.done;
  let continued = false;
  if (!construction && first.response.ok && done?.status === 'completed_with_caveat' && done.missionId) {
    continued = true;
    const second = await postChat({
      message: 'fortsätt',
      missionId: done.missionId,
      clientMessageId: 'live-assignment-continue-' + randomUUID()
    });
    done = second.done ?? done;
  }
  const live = Boolean(done && ['completed', 'completed_with_caveat'].includes(done.status));
  await writeReceipt({
    ...base,
    status: live ? done.status : 'blocked',
    liveModelAutonomy: live ? 'attempted' : 'not_run',
    httpStatus: first.response.status,
    continued,
    runId: done?.runId ?? null,
    missionId: done?.missionId ?? missionId,
    progress: done?.progress ?? null,
    ...(construction ? {
      budgetUsd: CONSTRUCTION_BUDGET_USD,
      missionBudget: done?.missionBudget ?? null,
      withinBudget: Number.isSafeInteger(done?.missionBudget?.budgetMicroUsd) ? done.missionBudget.budgetMicroUsd <= CONSTRUCTION_BUDGET_USD * 1e6 : null,
      observedTools: CONSTRUCTION_CHECKS.filter(name => (done?.receipts ?? []).some(item => item.kind === 'tool' && item.name === name && item.status === 'ok')),
      chatAsset: done?.chatAsset ? { assetId: done.chatAsset.assetId ?? null, sha256: done.chatAsset.sha256 ?? null } : null,
      deliveryStatus: done?.deliveryStatus ?? null
    } : {}),
    runCostUsd: Number.isFinite(done?.runCostUsd) ? done.runCostUsd : done?.progress?.costUsd ?? null,
    answer: done?.answer ? redact(done.answer).slice(0, 2000) : null,
    reason: live ? null : (first.accessFailure || redact(done?.reason || first.stream).slice(0, 240)),
    elapsedMs: Date.now() - started
  });
  if (!live) process.exitCode = 1;
}
