import { randomBytes } from 'node:crypto';
import {
  OWNER_WORKSPACE_DIRECTORY,
  ownerWorkspaceCookieHeader,
  ownerWorkspaceCoordinatorName,
  ownerWorkspaceSessionFromRequest
} from './owner-workspace.mjs';
import { finishOwnerWorkspaceMerge } from './owner-workspace-http.mjs';
import {
  relyingPartyFromRequest,
  verifyAuthentication,
  verifyRegistration
} from './webauthn.mjs';

function json(status, body, cookie = null) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (cookie) headers['set-cookie'] = cookie;
  return new Response(JSON.stringify(body), { status, headers });
}

function coordinator(env, name) {
  if (typeof env.REPAIR_COORDINATOR?.getByName !== 'function') {
    throw new Error('REPAIR_CONTROL_COORDINATOR_NOT_CONFIGURED');
  }
  return env.REPAIR_COORDINATOR.getByName(name);
}

function originAllowed(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return origin === new URL(request.url).origin; }
  catch { return false; }
}

async function readJson(request, { maxBytes = 64 * 1024 } = {}) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new Error('REPAIR_CONTROL_JSON_REQUIRED');
  }
  const text = await request.text();
  if (text.length > maxBytes) throw new Error('REPAIR_CONTROL_BODY_TOO_LARGE');
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { throw new Error('REPAIR_CONTROL_JSON_INVALID'); }
}

function statusFor(code) {
  if (code.endsWith('_DENIED') || code.endsWith('_REQUIRED')) return 401;
  if (code.endsWith('_CONFLICT') || code.endsWith('_ALREADY_ENROLLED')) return 409;
  if (code.endsWith('_INVALID') || code.endsWith('_UNKNOWN') || code.endsWith('_LIMIT') ||
      code.endsWith('_UNSUPPORTED') || code.endsWith('_NOT_ENROLLED')) return 400;
  if (code.endsWith('_UNAVAILABLE') || code.endsWith('_NOT_CONFIGURED') || code.endsWith('_INCOMPLETE')) return 503;
  return 503;
}

function errorResponse(error) {
  const code = typeof error?.message === 'string' && /^[A-Z0-9_]{3,80}$/.test(error.message)
    ? error.message : 'OWNER_ACCOUNT_FAILED';
  return json(statusFor(code), { ok: false, error: code });
}

function hex(bytes) {
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

async function currentSession(request, env) {
  const session = ownerWorkspaceSessionFromRequest(request);
  if (!session) return null;
  try {
    const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
    const access = await workspace.authorizeOwnerWorkspace(session);
    if (!access?.authorized) return null;
    return { session, workspace, mergedInto: access.mergedInto || null };
  } catch {
    return null;
  }
}

async function workspaceHasProjects(access) {
  if (!access) return false;
  const snapshot = await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: false });
  return Array.isArray(snapshot?.projects) && snapshot.projects.length > 0;
}

function publicAccount(account, { authenticated, canEnroll, canAddPasskey }) {
  return {
    ok: true,
    enrolled: account.enrolled === true,
    authenticated: authenticated === true,
    canEnroll: canEnroll === true,
    canAddPasskey: canAddPasskey === true,
    loginRequired: account.enrolled === true && authenticated !== true,
    passkeyCount: Array.isArray(account.passkeys) ? account.passkeys.length : 0
  };
}

async function issueOwnerSession(env, workspaceId) {
  const workspace = coordinator(env, ownerWorkspaceCoordinatorName(workspaceId));
  if (typeof workspace.bindOwnerWorkspaceTrusted === 'function') {
    await workspace.bindOwnerWorkspaceTrusted({ workspaceId });
  }
  const issued = await workspace.issueOwnerWorkspaceSession({ workspaceId });
  const session = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
  const snapshot = await workspace.readOwnerWorkspace({ session, includeKeys: true });
  return {
    snapshot,
    cookie: ownerWorkspaceCookieHeader(issued.workspaceId, issued.sessionId, issued.sessionSecret)
  };
}

async function mergePreviousWorkspace({ env, previous, ownerWorkspaceId, directory }) {
  if (!previous || previous.session.workspaceId === ownerWorkspaceId) return;
  if (previous.mergedInto === ownerWorkspaceId) return;
  const merge = await directory.beginOwnerWorkspaceRecoveryMerge({
    sourceWorkspaceId: previous.session.workspaceId,
    targetWorkspaceId: ownerWorkspaceId
  });
  if (!merge || merge.status === 'settled') return;
  await finishOwnerWorkspaceMerge({
    env,
    sourceSession: previous.session,
    source: previous.workspace,
    targetId: ownerWorkspaceId,
    merge,
    directory
  });
}

export async function handleOwnerAccountRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/v1/account')) return null;
  if (request.method !== 'GET' && !originAllowed(request)) {
    return json(403, { ok: false, error: 'OWNER_ACCOUNT_ORIGIN_REJECTED' });
  }
  try {
    const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
    const account = await directory.readOwnerAccount();
    const access = await currentSession(request, env);
    const authenticated = Boolean(access && (!account.enrolled || access.session.workspaceId === account.workspaceId ||
      access.mergedInto === account.workspaceId));
    const canEnroll = !account.enrolled && await workspaceHasProjects(access);
    const canAddPasskey = account.enrolled && authenticated;
    const rp = relyingPartyFromRequest(request);

    if (url.pathname === '/v1/account' && request.method === 'GET') {
      return json(200, publicAccount(account, { authenticated, canEnroll, canAddPasskey }));
    }

    if (url.pathname === '/v1/account/passkey/register/options' && request.method === 'POST') {
      if (!account.enrolled && !canEnroll) return json(401, { ok: false, error: 'OWNER_ACCOUNT_ENROLL_REQUIRED' });
      if (account.enrolled && !authenticated) return json(401, { ok: false, error: 'OWNER_ACCOUNT_LOGIN_REQUIRED' });
      const challenge = await directory.beginOwnerAccountChallenge({
        purpose: 'register',
        workspaceId: access?.session.workspaceId ?? account.workspaceId
      });
      const identity = typeof directory.ensureOwnerAccountUserId === 'function'
        ? await directory.ensureOwnerAccountUserId()
        : { userId: account.userId };
      return json(200, {
        ok: true,
        publicKey: {
          rp: { name: 'NyaNinja', id: rp.rpId },
          user: {
            id: identity.userId || account.userId,
            name: 'owner',
            displayName: 'NyaNinja'
          },
          challenge: challenge.challenge,
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          timeout: 60_000,
          attestation: 'none',
          authenticatorSelection: {
            residentKey: 'required',
            requireResidentKey: true,
            userVerification: 'preferred'
          },
          excludeCredentials: (account.passkeys || []).map(item => ({
            type: 'public-key',
            id: item.credentialId
          }))
        }
      });
    }

    if (url.pathname === '/v1/account/passkey/register' && request.method === 'POST') {
      const body = await readJson(request);
      const pending = await directory.consumeOwnerAccountChallenge({
        challenge: body.challenge,
        purpose: 'register'
      });
      if (!pending) return json(401, { ok: false, error: 'OWNER_ACCOUNT_CHALLENGE_DENIED' });
      if (!account.enrolled && !canEnroll) return json(401, { ok: false, error: 'OWNER_ACCOUNT_ENROLL_REQUIRED' });
      if (account.enrolled && !authenticated) return json(401, { ok: false, error: 'OWNER_ACCOUNT_LOGIN_REQUIRED' });
      const verified = verifyRegistration({
        clientDataJSON: body.clientDataJSON,
        attestationObject: body.attestationObject,
        challenge: body.challenge,
        origin: rp.origin,
        rpId: rp.rpId
      });
      if (!account.enrolled) {
        const identity = typeof directory.ensureOwnerAccountUserId === 'function'
          ? await directory.ensureOwnerAccountUserId()
          : { userId: hex(randomBytes(32)) };
        await directory.enrollOwnerAccount({
          workspaceId: access.session.workspaceId,
          userId: identity.userId,
          passkey: verified
        });
        await access.workspace.bindOwnerWorkspace({ session: access.session });
        const snapshot = await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: true });
        return json(200, { ok: true, enrolled: true, authenticated: true, ...snapshot });
      }
      await directory.addOwnerPasskey({ passkey: verified });
      return json(200, { ok: true, enrolled: true, authenticated: true });
    }

    if (url.pathname === '/v1/account/passkey/login/options' && request.method === 'POST') {
      if (!account.enrolled) return json(400, { ok: false, error: 'OWNER_ACCOUNT_NOT_ENROLLED' });
      const challenge = await directory.beginOwnerAccountChallenge({ purpose: 'login' });
      return json(200, {
        ok: true,
        publicKey: {
          challenge: challenge.challenge,
          rpId: rp.rpId,
          timeout: 60_000,
          userVerification: 'preferred',
          allowCredentials: []
        }
      });
    }

    if (url.pathname === '/v1/account/passkey/login' && request.method === 'POST') {
      if (!account.enrolled) return json(400, { ok: false, error: 'OWNER_ACCOUNT_NOT_ENROLLED' });
      const body = await readJson(request);
      const pending = await directory.consumeOwnerAccountChallenge({
        challenge: body.challenge,
        purpose: 'login'
      });
      if (!pending) return json(401, { ok: false, error: 'OWNER_ACCOUNT_CHALLENGE_DENIED' });
      const passkey = await directory.findOwnerPasskey({ credentialId: body.credentialId });
      if (!passkey) return json(401, { ok: false, error: 'OWNER_ACCOUNT_PASSKEY_DENIED' });
      const verified = verifyAuthentication({
        clientDataJSON: body.clientDataJSON,
        authenticatorData: body.authenticatorData,
        signature: body.signature,
        challenge: body.challenge,
        origin: rp.origin,
        rpId: rp.rpId,
        publicKeyJwk: passkey.publicKeyJwk,
        signCount: passkey.signCount
      });
      await directory.updateOwnerPasskeySignCount({
        credentialId: passkey.credentialId,
        signCount: verified.signCount
      });
      await mergePreviousWorkspace({
        env,
        previous: access,
        ownerWorkspaceId: account.workspaceId,
        directory
      });
      const issued = await issueOwnerSession(env, account.workspaceId);
      return json(200, { ok: true, authenticated: true, ...issued.snapshot }, issued.cookie);
    }

    if (url.pathname === '/v1/account/logout' && request.method === 'POST') {
      if (!authenticated || !access) return json(401, { ok: false, error: 'OWNER_ACCOUNT_LOGIN_REQUIRED' });
      await access.workspace.revokeOwnerWorkspaceSession({
        session: access.session,
        sessionId: access.session.sessionId
      });
      return json(200, { ok: true, loggedOut: true },
        'nyaninja_workspace=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict');
    }

    return json(404, { ok: false, error: 'OWNER_ACCOUNT_ROUTE_NOT_FOUND' });
  } catch (error) {
    return errorResponse(error);
  }
}
