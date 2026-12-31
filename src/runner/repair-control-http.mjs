import { timingSafeEqual } from 'node:crypto';

const encoder = new TextEncoder();
export const MAX_BODY_BYTES = 64 * 1024;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const JOB_ID = /^[a-f0-9]{32}$/;

export function response(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

export function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bearer(request) {
  const match = /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') ?? '');
  return match?.[1] ?? null;
}

export function requireSingleCredential(request, expected) {
  if (typeof expected !== 'string' || expected.length < 32) {
    throw new Error('REPAIR_CONTROL_CREDENTIAL_NOT_CONFIGURED');
  }
  if (!constantTimeEqual(bearer(request), expected)) throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
}

export function parseCredentialMap(encoded, role) {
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
export function assertRoleCredentialSeparation(env) {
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

export function rejectMismatchedStaticRunnerIdentity(request, credentialMaps) {
  const identity = request.headers.get('x-runner-id') ?? '';
  const token = bearer(request);
  const staticIdentity = Object.entries(credentialMaps.runners)
    .find(([, credential]) => constantTimeEqual(token, credential))?.[0] ?? null;
  if (staticIdentity && staticIdentity !== identity) throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
}

export async function requireRunnerCredential(request, project, credentialMaps, env) {
  const identity = request.headers.get('x-runner-id') ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(identity)) throw new Error('RUNNER_IDENTITY_INVALID');
  const token = bearer(request);
  const staticIdentity = Object.entries(credentialMaps.runners)
    .find(([, credential]) => constantTimeEqual(token, credential))?.[0] ?? null;
  if (staticIdentity && staticIdentity !== identity) throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
  if (Object.hasOwn(credentialMaps.runners, identity)) {
    if (!constantTimeEqual(token, credentialMaps.runners[identity])) throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
    return identity;
  }
  if (constantTimeEqual(token, env.OPERATOR_API_TOKEN) ||
      Object.values(credentialMaps.verifiers).some(value => constantTimeEqual(token, value))) {
    throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
  }
  const device = await project.authenticateRunnerDevice({ runnerId: identity, credential: token });
  if (!device || device.status !== 'active' || device.runnerId !== identity) {
    throw new Error('REPAIR_CONTROL_UNAUTHORIZED');
  }
  return identity;
}

export function requireMappedCredential(request, credentials, identityHeader, role) {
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

export async function readJson(request, maxBytes = MAX_BODY_BYTES) {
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
      if (total > maxBytes) {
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

export function statusFor(code) {
  if (code === 'REPAIR_CONTROL_UNAUTHORIZED') return 401;
  if (code === 'GITHUB_TOKEN_REAUTH_REQUIRED' || code === 'GITHUB_OAUTH_STATE_INVALID' ||
      code === 'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN') return 401;
  if (code === 'GITHUB_REPOSITORY_NOT_GRANTED' || code === 'GITHUB_PERMISSION_DENIED' ||
      code === 'GITHUB_OAUTH_ORIGIN_REJECTED' || code === 'GITHUB_REPOSITORY_ORIGIN_REJECTED') return 403;
  if (code === 'GITHUB_RESOURCE_NOT_FOUND' || code === 'GITHUB_CONNECTION_NOT_FOUND' ||
      code === 'GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND' || code === 'GITHUB_CONNECTION_ROUTE_NOT_FOUND') return 404;
  if (code === 'GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED' || code === 'GITHUB_WORKSPACE_NOT_EMPTY') return 409;
  if (code === 'GITHUB_OAUTH_NOT_CONFIGURED' || code === 'GITHUB_REPOSITORY_SNAPSHOT_STORAGE_UNAVAILABLE' ||
      code === 'PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE' || code === 'PROJECT_SECRET_VAULT_KEY_UNAVAILABLE') return 503;
  if (code === 'PROJECT_SECRET_IDENTITY_INVALID' || code === 'PROJECT_SECRET_VALUE_INVALID' ||
      code === 'PROJECT_SECRET_DESCRIPTION_INVALID' || code === 'PROJECT_SECRET_SOURCE_INVALID' ||
      code === 'PROJECT_SECRET_EXPIRES_AT_INVALID') return 400;
  if (code.startsWith('GITHUB_')) return 400;
  if (code === 'REPAIR_CONTROL_CREDENTIAL_NOT_CONFIGURED' ||
      code === 'REPAIR_CONTROL_COORDINATOR_NOT_CONFIGURED' ||
      code === 'RUNNER_RECEIPT_SIGNING_KEY_INVALID' ||
      code === 'MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED' ||
      code === 'MISSION_CAPABILITY_PROFILES_CONFIG_INVALID' ||
      code.endsWith('_CREDENTIALS_CONFIG_INVALID')) return 503;
  if (code === 'REPAIR_CONTROL_INTERNAL_ERROR' || code === 'RUNNER_CAS_RETRY_EXHAUSTED') return 500;
  if (code === 'RUNNER_JOB_NOT_FOUND' || code === 'MISSION_NOT_FOUND') return 404;
  if (code.startsWith('RUNNER_') || code.startsWith('MISSION_') ||
      code.startsWith('PROJECT_WORKSPACE_') || code.startsWith('PROJECT_ASSET_') || code.startsWith('PROJECT_PREVIEW_READ_') || code.startsWith('CREATIVE_STUDIO_') || code.startsWith('REPAIR_CONTROL_')) return 400;
  return 500;
}

export function errorResponse(error) {
  const message = String(error?.message ?? '');
  const code = /^[A-Z0-9_:-]{1,120}$/.test(message) ? message : 'REPAIR_CONTROL_INTERNAL_ERROR';
  return response(statusFor(code), { ok: false, error: code });
}

export function projectFromPath(value) {
  let projectId;
  try { projectId = decodeURIComponent(value); }
  catch { throw new Error('REPAIR_CONTROL_PROJECT_ID_INVALID'); }
  if (!PROJECT_ID.test(projectId)) throw new Error('REPAIR_CONTROL_PROJECT_ID_INVALID');
  return projectId;
}

export function jobFromPath(value) {
  let jobId;
  try { jobId = decodeURIComponent(value); }
  catch { throw new Error('REPAIR_CONTROL_JOB_ID_INVALID'); }
  if (!JOB_ID.test(jobId)) throw new Error('REPAIR_CONTROL_JOB_ID_INVALID');
  return jobId;
}

export function coordinator(env, projectId) {
  if (typeof env.REPAIR_COORDINATOR?.getByName !== 'function') {
    throw new Error('REPAIR_CONTROL_COORDINATOR_NOT_CONFIGURED');
  }
  return env.REPAIR_COORDINATOR.getByName(projectId);
}
