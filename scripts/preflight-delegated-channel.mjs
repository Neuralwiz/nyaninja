#!/usr/bin/env node
/**
 * Probe the existing delegated NyaNinja channel without printing secrets.
 * Access service authentication and a project grant/key are both required.
 * A missing owner configuration is blocked, never treated as a live mission.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  accessServiceAuthHeaders,
  classifyProductionHttpFailure,
  readAccessServiceAuth,
  readProductionResponse
} from '../src/runner/production-http.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/delegated-channel-preflight.json');
const origin = process.env.NYANINJA_ORIGIN || 'https://nyaninja.cryptchat.chat';
const projectId = process.env.NYANINJA_PROJECT_ID || '';
const projectKey = process.env.NYANINJA_PROJECT_KEY || '';
const agentGrant = process.env.NYANINJA_AGENT_GRANT || '';
const access = readAccessServiceAuth();
const projectIdPresent = /^[a-f0-9]{32}$/.test(projectId);
const projectKeyPresent = /^[a-f0-9]{64}$/.test(projectKey);
const grantPresent = /^[a-f0-9]{64}$/.test(agentGrant);

async function readHealth() {
  try {
    const response = await fetch(origin + '/health');
    const body = await response.json();
    return { ok: response.ok && body?.ok === true, tag: body?.version?.tag ?? null };
  } catch (error) {
    return { ok: false, tag: null, reason: String(error?.message ?? 'HEALTH_UNAVAILABLE').slice(0, 160) };
  }
}

async function probeCredits() {
  if (!projectIdPresent || !(grantPresent || projectKeyPresent)) {
    return { attempted: false, status: 'blocked', reason: 'PRODUCTION_PROJECT_ACCESS_UNAVAILABLE' };
  }
  const headers = {
    accept: 'application/json',
    ...accessServiceAuthHeaders(),
    ...(grantPresent ? { 'x-nyaninja-agent-grant': agentGrant } : { 'x-nyaninja-project-key': projectKey })
  };
  const response = await fetch(origin + '/api/credits?projectId=' + projectId, {
    headers, redirect: 'manual'
  });
  const parsed = await readProductionResponse(response);
  const accessFailure = parsed.failure || classifyProductionHttpFailure({
    status: response.status, headers: response.headers, bodyText: parsed.bodyText
  });
  if (accessFailure) {
    return {
      attempted: true,
      status: 'blocked',
      httpStatus: response.status,
      reason: access.configured ? accessFailure : 'ACCESS_SERVICE_TOKEN_REQUIRED'
    };
  }
  if (parsed.status !== 200) {
    return {
      attempted: true,
      status: 'blocked',
      httpStatus: parsed.status,
      reason: parsed.body?.error || 'CREDITS_UNAVAILABLE'
    };
  }
  return {
    attempted: true,
    status: 'ready',
    httpStatus: parsed.status,
    remainingUsd: typeof parsed.body?.remainingUsd === 'number' ? parsed.body.remainingUsd : null
  };
}

const health = await readHealth();
const credits = await probeCredits();
const ownerConfig = {
  accessServiceToken: access.configured,
  projectId: projectIdPresent,
  projectKeyOrGrant: projectKeyPresent || grantPresent,
  minimumOwnerSteps: [
    'Create one Access service token dedicated to NyaNinja co-evolution. Do not reuse tokens from other apps.',
    'Add a Service Auth policy on the NyaNinja Access application that includes only that token. Do not use any-valid-service-token.',
    'Provide CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET to this environment without pasting them into chat or Git.',
    'Provide NYANINJA_PROJECT_ID plus NYANINJA_PROJECT_KEY or a short-lived NYANINJA_AGENT_GRANT for one isolated project.',
    'Keep NYANINJA_MAX_SPEND_USD at or below 0.25 for the first live investigation.'
  ]
};

const ready = health.ok === true && credits.status === 'ready';
const receipt = {
  schema: 'nyaninja/delegated-channel-preflight/v1',
  origin,
  health,
  accessServiceAuth: {
    configured: access.configured,
    clientIdPresent: access.clientIdPresent,
    clientSecretPresent: access.clientSecretPresent
  },
  projectCredentials: { projectIdPresent, projectKeyPresent, grantPresent },
  credits,
  liveModelAutonomy: ready ? 'ready' : 'not_run',
  status: ready ? 'ready' : 'blocked',
  reason: ready ? null : (!access.configured
    ? 'ACCESS_SERVICE_TOKEN_REQUIRED'
    : (credits.reason || 'PRODUCTION_PROJECT_ACCESS_UNAVAILABLE')),
  ownerConfig
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
process.stdout.write(JSON.stringify({
  status: receipt.status,
  reason: receipt.reason,
  liveModelAutonomy: receipt.liveModelAutonomy,
  healthTag: health.tag,
  accessServiceAuth: access.configured,
  out: OUT
}) + '\n');
if (!ready) process.exitCode = 2;
