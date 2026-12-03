import { timingSafeEqual } from 'node:crypto';

const encoder = new TextEncoder();
const MAX_BODY_BYTES = 64 * 1024;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const JOB_ID = /^[a-f0-9]{32}$/;

function response(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(request) {
  const match = /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') ?? '');
  return match?.[1] ?? null;
}

function requireSingleCredential(request, expected) {
  if (typeof expected !== 'string' || expected.length < 32) {
    throw new Error('REPAIR_CONTROL_CREDENTIAL_NOT_CONFIGURED');
  }
  if (!constantTimeEqual(bearer(request), expected)) throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
}

function parseCredentialMap(encoded, role) {
  if (typeof encoded !== 'string' || encoded.length > 16 * 1024) {
    throw new Error(role + '_CREDENTIALS_CONFIG_INVALID');
  }
  let credentials;
  try { credentials = JSON.parse(encoded); }
  catch { throw new Error(role + '_CREDENTIALS_CONFIG_INVALID'); }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials) ||
      Object.keys(credentials).length === 0) {
    throw new Error(role + '_CREDENTIALS_CONFIG_INVALID');
  }
  for (const [identity, credential] of Object.entries(credentials)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(identity) ||
        typeof credential !== 'string' || credential.length < 32) {
      throw new Error(role + '_CREDENTIALS_CONFIG_INVALID');
    }
  }
  return credentials;
}

/** Identities alone do not create independent trust domains: credentials must also be unique. */
function assertRoleCredentialSeparation(env) {
  if (typeof env.OPERATOR_API_TOKEN !== 'string' || env.OPERATOR_API_TOKEN.length < 32) {
    throw new Error('REPAIR_CONTROL_CREDENTIALS_CONFIG_INVALID');
  }
  const runners = parseCredentialMap(env.RUNNER_CREDENTIALS_JSON, 'RUNNER');
  const verifiers = parseCredentialMap(env.VERIFIER_CREDENTIALS_JSON, 'VERIFIER');
  const credentials = [env.OPERATOR_API_TOKEN, ...Object.values(runners), ...Object.values(verifiers)];
  if (new Set(credentials).size !== credentials.length) {
    throw new Error('REPAIR_CONTROL_ROLE_CREDENTIALS_CONFIG_INVALID');
  }
  return { runners, verifiers };
}

function requireMappedCredential(request, credentials, identityHeader, role) {
  const identity = request.headers.get(identityHeader) ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(identity)) {
    throw new Error(role + '_IDENTITY_INVALID');
  }
  const expected = Object.hasOwn(credentials, identity) ? credentials[identity] : null;
  if (typeof expected !== 'string' || !constantTimeEqual(bearer(request), expected)) {
    throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
  }
  return identity;
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new Error('REPAIR_CONTROL_JSON_REQUIRED');
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error('REPAIR_CONTROL_BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('REPAIR_CONTROL_JSON_OBJECT_REQUIRED');
    }
    return value;
  } catch (error) {
    if (error?.message?.startsWith('REPAIR_CONTROL_')) throw error;
    throw new Error('REPAIR_CONTROL_JSON_INVALID');
  }
}

function statusFor(code) {
  if (code === 'REPAIR_CONTROL_UNAUTHORIZED') return 401;
  if (code === 'REPAIR_CONTROL_CREDENTIAL_NOT_CONFIGURED' ||
      code === 'REPAIR_CONTROL_COORDINATOR_NOT_CONFIGURED' ||
      code === 'RUNNER_RECEIPT_SIGNING_KEY_INVALID' ||
      code === 'MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED' ||
      code === 'MISSION_CAPABILITY_PROFILES_CONFIG_INVALID' ||
      code.endsWith('_CREDENTIALS_CONFIG_INVALID')) return 503;
  if (code === 'REPAIR_CONTROL_INTERNAL_ERROR' || code === 'RUNNER_CAS_RETRY_EXHAUSTED') return 500;
  if (code === 'RUNNER_JOB_NOT_FOUND' || code === 'MISSION_NOT_FOUND') return 404;
  if (code.startsWith('RUNNER_') || code.startsWith('MISSION_') || code.startsWith('REPAIR_CONTROL_')) return 400;
  return 500;
}

function errorResponse(error) {
  const message = String(error?.message ?? '');
  const code = /^[A-Z0-9_:-]{1,120}$/.test(message) ? message : 'REPAIR_CONTROL_INTERNAL_ERROR';
  return response(statusFor(code), { ok: false, error: code });
}

function projectFromPath(value) {
  let projectId;
  try { projectId = decodeURIComponent(value); }
  catch { throw new Error('REPAIR_CONTROL_PROJECT_ID_INVALID'); }
  if (!PROJECT_ID.test(projectId)) throw new Error('REPAIR_CONTROL_PROJECT_ID_INVALID');
  return projectId;
}

function jobFromPath(value) {
  let jobId;
  try { jobId = decodeURIComponent(value); }
  catch { throw new Error('REPAIR_CONTROL_JOB_ID_INVALID'); }
  if (!JOB_ID.test(jobId)) throw new Error('REPAIR_CONTROL_JOB_ID_INVALID');
  return jobId;
}

function coordinator(env, projectId) {
  if (typeof env.REPAIR_COORDINATOR?.getByName !== 'function') {
    throw new Error('REPAIR_CONTROL_COORDINATOR_NOT_CONFIGURED');
  }
  return env.REPAIR_COORDINATOR.getByName(projectId);
}


const chatRate = new Map();
let activeChatRequests = 0;

async function handleXaiChat(request, env) {
  if (request.method !== 'POST') return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return response(403, { ok: false, error: 'CHAT_ORIGIN_REJECTED' });
  }
  if (typeof env.XAI_API_KEY !== 'string' || !env.XAI_API_KEY.trim()) {
    return response(503, { ok: false, error: 'XAI_API_KEY_NOT_CONFIGURED' });
  }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = Date.now();
  const prior = chatRate.get(ip);
  if (prior && now - prior.startedAt < 60_000 && prior.count >= 6) {
    return response(429, { ok: false, error: 'CHAT_RATE_LIMITED' });
  }
  if (activeChatRequests >= 2) return response(429, { ok: false, error: 'CHAT_BUSY' });
  let body;
  try { body = await readJson(request); }
  catch (error) { return errorResponse(error); }
  if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 4000) {
    return response(400, { ok: false, error: 'CHAT_MESSAGE_INVALID' });
  }
  const history = Array.isArray(body.history) ? body.history.slice(-8) : [];
  if (history.length > 8 || history.some(item =>
    !item || !['user', 'assistant'].includes(item.role) ||
    typeof item.content !== 'string' || item.content.length > 4000
  )) {
    return response(400, { ok: false, error: 'CHAT_HISTORY_INVALID' });
  }
  chatRate.set(ip, prior && now - prior.startedAt < 60_000
    ? { startedAt: prior.startedAt, count: prior.count + 1 }
    : { startedAt: now, count: 1 });
  if (chatRate.size > 1000) {
    for (const [key, value] of chatRate) if (now - value.startedAt > 60_000) chatRate.delete(key);
  }

  activeChatRequests++;
  const input = [
    { role: 'system', content: 'You are NyaNinja, an autonomous software and game-building assistant. Be direct, honest, and precise. You are currently connected for conversation only: do not claim to have edited files, run commands, deployed code, or verified a game unless a connected tool has actually done so. Help the user turn ideas into concrete engineering work.' },
    ...history,
    { role: 'user', content: body.message.trim() }
  ];
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    let upstream;
    try {
      upstream = await fetch('https://api.x.ai/v1/responses', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + env.XAI_API_KEY,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: 'grok-4.7',
          input,
          max_output_tokens: 300,
          store: false
        }),
        signal: controller.signal
      });
    } finally { clearTimeout(timer); }
    if (!upstream.ok) {
      if (upstream.status === 429) return response(429, { ok: false, error: 'XAI_RATE_LIMITED' });
      if (upstream.status === 401 || upstream.status === 403) {
        return response(502, { ok: false, error: 'XAI_CREDENTIAL_REJECTED' });
      }
      return response(502, { ok: false, error: 'XAI_UPSTREAM_FAILED' });
    }
    const result = await upstream.json();
    const answer = typeof result.output_text === 'string' ? result.output_text :
      (Array.isArray(result.output) ? result.output.flatMap(item =>
        Array.isArray(item.content) ? item.content : []
      ).filter(item => item.type === 'output_text' || item.type === 'text')
       .map(item => item.text || '').join('\n') : '');
    if (!answer.trim()) return response(502, { ok: false, error: 'XAI_EMPTY_RESPONSE' });
    return response(200, { ok: true, model: result.model || 'grok-4.7', answer: answer.slice(0, 12000) });
  } catch (error) {
    return response(502, { ok: false, error: error?.name === 'AbortError' ? 'XAI_TIMEOUT' : 'XAI_CONNECTION_FAILED' });
  } finally {
    activeChatRequests--;
  }
}

/**
 * Authenticated HTTP edge for the project-scoped Durable Object coordinator.
 * Runner and verifier identities use distinct, pre-provisioned credentials.
 * The Worker never receives or forwards the receipt-signing key.
 */
export async function handleRepairControlRequest(request, env) {
  try {
    const url = new URL(request.url);
    if (url.pathname === '/api/chat') return await handleXaiChat(request, env);
    if (url.pathname === '/health' && request.method === 'GET') {
      return response(200, { ok: true, service: 'nyaninja-repair-control' });
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'v1' || parts[1] !== 'projects' || !parts[2]) {
      return response(404, { ok: false, error: 'NOT_FOUND' });
    }
    const projectId = projectFromPath(parts[2]);

    if (parts.length === 4 && parts[3] === 'jobs' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const result = await coordinator(env, projectId).enqueue({ ...body, projectId });
      return response(202, { ok: true, ...result });
    }

    if (parts.length === 5 && parts[3] === 'runner' && parts[4] === 'claim' && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      const runnerId = requireMappedCredential(
        request, credentialMaps.runners, 'x-runner-id', 'RUNNER'
      );
      const body = await readJson(request);
      const claim = await coordinator(env, projectId).claimNext({
        runnerId, supportedKinds: body.supportedKinds ?? []
      });
      return response(200, claim ? { ok: true, ...claim } : { ok: true, claim: null });
    }

    if (parts.length === 4 && parts[3] === 'missions' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId: body.missionId,
        type: 'mission.accepted',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? body.missionId,
        causationId: null,
        idempotencyKey: body.idempotencyKey,
        payload: { goal: body.goal }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'messages' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.message_received',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: { message: body.message }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'understanding' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.understanding_started',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: {}
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'plan' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.plan_committed',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: { plan: body.plan, planDigest: body.planDigest ?? null }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'execution' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.execution_started',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: { planDigest: body.planDigest }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 5 && parts[3] === 'missions' && request.method === 'GET') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const missionId = projectFromPath(parts[4]);
      const query = { projectId, missionId };
      const mission = await coordinator(env, projectId).getMission(query);
      if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
      const events = await coordinator(env, projectId).listMissionEvents(query);
      return response(200, { ok: true, mission, events });
    }

    const runnerAction = /^\/v1\/projects\/[^/]+\/runner\/jobs\/([^/]+)\/(heartbeat|result)$/.exec(url.pathname);
    if (runnerAction && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      const runnerId = requireMappedCredential(
        request, credentialMaps.runners, 'x-runner-id', 'RUNNER'
      );
      const jobId = jobFromPath(runnerAction[1]);
      const body = await readJson(request);
      if (runnerAction[2] === 'heartbeat') {
        return response(200, { ok: true, job: await coordinator(env, projectId).heartbeat({
          jobId, runnerId, leaseToken: body.leaseToken
        }) });
      }
      return response(202, { ok: true, job: await coordinator(env, projectId).submitResult({
        jobId, runnerId, leaseToken: body.leaseToken, result: body.result
      }) });
    }

    const verifierAction = /^\/v1\/projects\/[^/]+\/verifier\/jobs\/([^/]+)\/(start|complete)$/.exec(url.pathname);
    if (verifierAction && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      const verifierId = requireMappedCredential(
        request, credentialMaps.verifiers, 'x-verifier-id', 'VERIFIER'
      );
      const jobId = jobFromPath(verifierAction[1]);
      const body = await readJson(request);
      if (verifierAction[2] === 'start') {
        return response(200, { ok: true, job: await coordinator(env, projectId).beginVerification({
          jobId, verifierId
        }) });
      }
      return response(200, { ok: true, job: await coordinator(env, projectId).completeVerification({
        jobId, verifierId, status: body.status,
        evaluatorSha256: body.evaluatorSha256,
        evidenceDigest: body.evidenceDigest
      }) });
    }

    if (parts.length === 5 && parts[3] === 'jobs' && request.method === 'GET') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const jobId = jobFromPath(parts[4]);
      const job = await coordinator(env, projectId).getJob(jobId);
      return job ? response(200, { ok: true, job }) : response(404, { ok: false, error: 'RUNNER_JOB_NOT_FOUND' });
    }

    return response(404, { ok: false, error: 'NOT_FOUND' });
  } catch (error) {
    return errorResponse(error);
  }
}


/** Pass only the HTTP edge's allowlisted bindings; keep the receipt key in the DO constructor path. */
export function publicRepairControlEnvironment(env) {
  return Object.freeze({
    OPERATOR_API_TOKEN: env.OPERATOR_API_TOKEN,
    RUNNER_CREDENTIALS_JSON: env.RUNNER_CREDENTIALS_JSON,
    VERIFIER_CREDENTIALS_JSON: env.VERIFIER_CREDENTIALS_JSON,
    REPAIR_COORDINATOR: env.REPAIR_COORDINATOR,
    XAI_API_KEY: env.XAI_API_KEY
  });
}
