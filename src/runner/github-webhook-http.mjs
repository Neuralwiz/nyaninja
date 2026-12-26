/**
 * Read-only GitHub webhook edge.
 * Verify the original body, durably admit the observation, then acknowledge.
 * This handler never invokes a model, mutates a repository, or creates a Mission.
 */
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { observeGitHubWebhook, SUPPORTED_GITHUB_EVENTS } from '../core/github-event-observation.mjs';
import { coordinator, response } from './repair-control-http.mjs';

export const GITHUB_WEBHOOK_BODY_LIMIT = 1024 * 1024;
const PROJECT_ID = /^[a-f0-9]{32}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

function parseBindings(encoded) {
  if (encoded == null || encoded === '') return [];
  if (typeof encoded !== 'string' || encoded.length > 16 * 1024) throw new Error('GITHUB_STEWARDSHIP_BINDINGS_INVALID');
  let rows;
  try { rows = JSON.parse(encoded); }
  catch { throw new Error('GITHUB_STEWARDSHIP_BINDINGS_INVALID'); }
  if (!Array.isArray(rows) || rows.length > 50) throw new Error('GITHUB_STEWARDSHIP_BINDINGS_INVALID');
  return rows.map(row => {
    if (!row || typeof row !== 'object' || !PROJECT_ID.test(row.projectId ?? '') ||
        !Number.isSafeInteger(row.installationId) || row.installationId < 1 ||
        typeof row.repository !== 'string' || !REPOSITORY.test(row.repository)) {
      throw new Error('GITHUB_STEWARDSHIP_BINDINGS_INVALID');
    }
    return {
      projectId: row.projectId,
      installationId: row.installationId,
      repository: row.repository,
      appId: Number.isSafeInteger(row.appId) && row.appId > 0 ? row.appId : null,
      appLogin: typeof row.appLogin === 'string' ? row.appLogin : null
    };
  });
}

export function resolveStewardshipBinding(bindings, { installationId, repository }) {
  return bindings.find(row => row.installationId === installationId && row.repository === repository) ?? null;
}

async function readRawBody(request, limit = GITHUB_WEBHOOK_BODY_LIMIT) {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > limit) throw new Error('GITHUB_WEBHOOK_BODY_TOO_LARGE');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > limit) throw new Error('GITHUB_WEBHOOK_BODY_TOO_LARGE');
  return bytes;
}

export function verifyGitHubWebhookSignature({ secret, rawBody, signatureHeader }) {
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('GITHUB_WEBHOOK_SECRET_NOT_CONFIGURED');
  if (typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=')) {
    throw new Error('GITHUB_WEBHOOK_SIGNATURE_INVALID');
  }
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const actual = signatureHeader.slice('sha256='.length);
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(actual, 'utf8');
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new Error('GITHUB_WEBHOOK_SIGNATURE_INVALID');
  }
  return true;
}

export async function handleGitHubWebhookRequest(request, env) {
  if (request.method !== 'POST') return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  if (typeof env.GITHUB_WEBHOOK_SECRET !== 'string' || env.GITHUB_WEBHOOK_SECRET.length < 16) {
    return response(503, { ok: false, error: 'GITHUB_WEBHOOK_SECRET_NOT_CONFIGURED' });
  }
  let rawBody;
  try { rawBody = await readRawBody(request); }
  catch (error) {
    return response(413, { ok: false, error: error.message || 'GITHUB_WEBHOOK_BODY_TOO_LARGE' });
  }
  try {
    verifyGitHubWebhookSignature({
      secret: env.GITHUB_WEBHOOK_SECRET,
      rawBody,
      signatureHeader: request.headers.get('x-hub-signature-256')
    });
  } catch (error) {
    const code = error.message === 'GITHUB_WEBHOOK_SECRET_NOT_CONFIGURED'
      ? 'GITHUB_WEBHOOK_SECRET_NOT_CONFIGURED' : 'GITHUB_WEBHOOK_SIGNATURE_INVALID';
    return response(code === 'GITHUB_WEBHOOK_SECRET_NOT_CONFIGURED' ? 503 : 401, { ok: false, error: code });
  }

  const event = request.headers.get('x-github-event');
  const deliveryId = request.headers.get('x-github-delivery');
  if (!SUPPORTED_GITHUB_EVENTS.includes(event)) {
    return response(202, { ok: true, accepted: false, reason: 'GITHUB_EVENT_UNSUPPORTED' });
  }

  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(rawBody)); }
  catch { return response(400, { ok: false, error: 'GITHUB_EVENT_PAYLOAD_INVALID' }); }

  const receivedAt = Date.now();
  let observation;
  try {
    observation = observeGitHubWebhook({ event, deliveryId, payload, receivedAt });
  } catch (error) {
    return response(400, { ok: false, error: String(error.message || 'GITHUB_EVENT_OBSERVATION_INVALID') });
  }

  if (event === 'ping') {
    return response(202, { ok: true, accepted: true, event: 'ping', deliveryId });
  }

  let bindings;
  try { bindings = parseBindings(env.GITHUB_STEWARDSHIP_BINDINGS_JSON); }
  catch { return response(503, { ok: false, error: 'GITHUB_STEWARDSHIP_BINDINGS_INVALID' }); }
  const binding = resolveStewardshipBinding(bindings, {
    installationId: observation.installationId,
    repository: observation.repository
  });
  if (!binding) {
    return response(202, { ok: true, accepted: false, reason: 'GITHUB_INSTALLATION_UNBOUND' });
  }
  try {
    observation = observeGitHubWebhook({
      event, deliveryId, payload, receivedAt,
      trustedApp: {
        appId: binding.appId,
        logins: binding.appLogin ? [binding.appLogin] : []
      }
    });
  } catch (error) {
    return response(400, { ok: false, error: String(error.message || 'GITHUB_EVENT_OBSERVATION_INVALID') });
  }

  const project = coordinator(env, binding.projectId);
  if (typeof project.admitGitHubEvent !== 'function') {
    return response(503, { ok: false, error: 'GITHUB_EVENT_ADMISSION_UNAVAILABLE' });
  }
  const admitted = await project.admitGitHubEvent({
    projectId: binding.projectId,
    deliveryId,
    observation
  });
  if (admitted?.accepted !== true) {
    return response(503, { ok: false, error: 'GITHUB_EVENT_ADMISSION_FAILED' });
  }
  return response(202, {
    ok: true,
    accepted: true,
    duplicate: admitted.duplicate === true,
    deliveryId,
    observationId: admitted.observationId,
    stage: 'observation'
  });
}
