import { createHash } from 'node:crypto';
import { OWNER_ACCESS_EMAIL, verifyAccessIdentity } from './access-identity.mjs';
import {
  OWNER_WORKSPACE_DIRECTORY,
  OWNER_WORKSPACE_PROJECT_LIMIT,
  ownerWorkspaceCookieClearHeader,
  ownerWorkspaceCookieHeader,
  ownerWorkspaceCoordinatorName,
  ownerWorkspaceSessionFromRequest
} from './owner-workspace.mjs';
import { clientKey } from './request-rate-limit.mjs';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const PROJECT_KEY = /^[a-f0-9]{64}$/;
const PAIRING_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const SECRET = /^[a-f0-9]{64}$/;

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
  if (code.endsWith('_CONFLICT')) return 409;
  if (code === 'RATE_LIMITED' || code.endsWith('_RATE_LIMITED')) return 429;
  if (code.endsWith('_INVALID') || code.endsWith('_UNKNOWN') || code.endsWith('_LIMIT') ||
      code.endsWith('_EXPIRED_OR_UNKNOWN') || code === 'OWNER_WORKSPACE_SESSION_INVALID') return 400;
  if (code.endsWith('_UNAVAILABLE') || code.endsWith('_NOT_CONFIGURED') || code.endsWith('_INCOMPLETE')) return 503;
  return 503;
}

function errorResponse(error) {
  const code = typeof error?.message === 'string' && /^[A-Z0-9_]{3,80}$/.test(error.message)
    ? error.message : 'OWNER_WORKSPACE_FAILED';
  const body = { ok: false, error: code };
  if (code === 'OWNER_WORKSPACE_PROJECT_LIMIT') body.projectLimit = OWNER_WORKSPACE_PROJECT_LIMIT;
  return json(statusFor(code), body);
}

async function requireSession(request, env, { allowMerged = false } = {}) {
  const session = ownerWorkspaceSessionFromRequest(request);
  if (!session) return { response: json(401, { ok: false, error: 'OWNER_WORKSPACE_SESSION_REQUIRED' }) };
  const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
  const access = await workspace.authorizeOwnerWorkspace(session);
  if (!access?.authorized) return { response: json(401, { ok: false, error: 'OWNER_WORKSPACE_SESSION_DENIED' }) };
  if (access.mergedInto && !allowMerged) {
    return { response: json(401, { ok: false, error: 'OWNER_WORKSPACE_SESSION_DENIED' }) };
  }
  if (typeof workspace.touchOwnerWorkspaceSession === 'function') {
    try { await workspace.touchOwnerWorkspaceSession({ session }); } catch {}
  }
  return { session, workspace, mergedInto: access.mergedInto || null };
}

export async function resolveWorkspaceProjectKey(
  request, env, projectId, { existingOnly = false } = {}
) {
  const session = ownerWorkspaceSessionFromRequest(request);
  if (!session || !PROJECT_ID.test(projectId ?? '')) return null;
  try {
    const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
    const access = await workspace.authorizeOwnerWorkspace(session);
    if (!access?.authorized) return null;
    const projectKey = await workspace.ownerWorkspaceProjectKey({ session, projectId });
    if (!PROJECT_KEY.test(projectKey ?? '')) return null;
    const project = coordinator(env, projectId);
    const binding = typeof project.getProjectWorkspaceBinding === 'function'
      ? await project.getProjectWorkspaceBinding({ projectId })
      : { workspaceId: await project.getProjectWorkspaceId({ projectId }), previousWorkspaceId: null };
    const bound = binding?.workspaceId ?? null;
    const previous = binding?.previousWorkspaceId ?? null;
    if (bound && bound !== session.workspaceId && previous !== session.workspaceId) return null;
    const authorized = existingOnly
      ? await project.matchesProjectAccess({ projectId, projectKey })
      : await project.authorizeProjectAccess({ projectId, projectKey });
    return authorized?.authorized ? projectKey : null;
  } catch {
    return null;
  }
}

async function bindClaimedProjects(env, workspaceId, projects) {
  const conflicts = [];
  for (const item of projects) {
    const project = coordinator(env, item.projectId);
    const bound = await project.bindProjectWorkspace({
      projectId: item.projectId,
      projectKey: item.projectKey,
      workspaceId
    });
    if (!bound?.bound) conflicts.push({ projectId: item.projectId, reason: bound?.reason || 'PROJECT_WORKSPACE_BIND_FAILED' });
  }
  return conflicts;
}

async function rebindMergedProjects(env, fromWorkspaceId, toWorkspaceId, projects, alreadyRebound = []) {
  const rebound = new Set(alreadyRebound);
  const failed = [];
  for (const item of projects) {
    if (rebound.has(item.projectId)) continue;
    const project = coordinator(env, item.projectId);
    const result = await project.rebindProjectWorkspace({
      projectId: item.projectId,
      fromWorkspaceId,
      toWorkspaceId
    });
    if (result?.bound) rebound.add(item.projectId);
    else failed.push({ projectId: item.projectId, reason: result?.reason || 'PROJECT_WORKSPACE_REBIND_FAILED' });
  }
  return { reboundProjectIds: [...rebound], failed };
}

async function settleMergedProjects(env, toWorkspaceId, projects) {
  for (const item of projects) {
    const project = coordinator(env, item.projectId);
    const settled = await project.settleProjectWorkspaceBinding({
      projectId: item.projectId,
      workspaceId: toWorkspaceId
    });
    if (!settled?.settled) throw new Error('OWNER_WORKSPACE_MERGE_INCOMPLETE');
  }
}

async function finishMerge({ env, sourceSession, source, targetId, merge, directory }) {
  const incoming = await source.exportOwnerWorkspaceForMerge({ session: sourceSession });
  await source.beginOwnerWorkspaceOutgoingMerge({
    session: sourceSession,
    mergeId: merge.mergeId,
    targetWorkspaceId: targetId
  });
  await directory.recordOwnerWorkspaceMergeProgress({
    mergeId: merge.mergeId,
    status: 'exported',
    projectIds: incoming.projects.map(item => item.projectId)
  });
  const target = coordinator(env, ownerWorkspaceCoordinatorName(targetId));
  const snapshot = await target.absorbOwnerWorkspace({
    incoming,
    mergeId: merge.mergeId
  });
  await directory.recordOwnerWorkspaceMergeProgress({ mergeId: merge.mergeId, status: 'absorbed' });
  const rebound = await rebindMergedProjects(
    env,
    sourceSession.workspaceId,
    targetId,
    incoming.projects,
    merge.reboundProjectIds
  );
  await directory.recordOwnerWorkspaceMergeProgress({
    mergeId: merge.mergeId,
    status: rebound.failed.length ? 'rebinding' : 'rebound',
    reboundProjectIds: rebound.reboundProjectIds
  });
  if (rebound.failed.length) {
    const error = new Error('OWNER_WORKSPACE_MERGE_INCOMPLETE');
    error.failed = rebound.failed;
    throw error;
  }
  await settleMergedProjects(env, targetId, incoming.projects);
  await source.markOwnerWorkspaceMerged({
    session: sourceSession,
    survivingWorkspaceId: targetId
  });
  await directory.settleOwnerWorkspaceMerge({ mergeId: merge.mergeId });
  const issued = await target.issueOwnerWorkspaceSession({ workspaceId: targetId });
  return { snapshot, issued };
}

function accessConfigured(env) {
  return typeof env?.ACCESS_AUD === 'string' && /^[a-f0-9]{64}$/.test(env.ACCESS_AUD) &&
    typeof env?.ACCESS_TEAM_DOMAIN === 'string' && env.ACCESS_TEAM_DOMAIN.endsWith('.cloudflareaccess.com');
}

export function accountHash(email) {
  return createHash('sha256').update('nyaninja:owner-access-email:v1:' + email).digest('hex');
}

export async function readAccessEmail(request, env) {
  if (typeof env.verifyAccessIdentity === 'function') {
    const email = await env.verifyAccessIdentity(request);
    if (email == null) return null;
    if (email !== OWNER_ACCESS_EMAIL) throw new Error('ACCESS_IDENTITY_DENIED');
    return email;
  }
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const identity = await verifyAccessIdentity(token, {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    audience: env.ACCESS_AUD
  });
  return identity.email;
}

async function accountSnapshot(workspace, session, { created, cookie = null, merged = false } = {}) {
  const snapshot = await workspace.readOwnerWorkspace({ session, includeKeys: true });
  return json(200, { ok: true, created, account: true, ...(merged ? { merged: true } : {}), ...snapshot }, cookie);
}

async function switchToMergedWorkspace(env, survivingWorkspaceId, { account = false } = {}) {
  const target = coordinator(env, ownerWorkspaceCoordinatorName(survivingWorkspaceId));
  const issued = await target.issueOwnerWorkspaceSession({ workspaceId: survivingWorkspaceId });
  const session = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
  const snapshot = await target.readOwnerWorkspace({ session, includeKeys: true });
  return json(200, { ok: true, merged: true, ...(account ? { account: true } : {}), ...snapshot },
    ownerWorkspaceCookieHeader(issued.workspaceId, issued.sessionId, issued.sessionSecret));
}

async function openAccountSession(request, env, email) {
  const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
  const emailHash = accountHash(email);
  let bound = await directory.lookupOwnerWorkspaceAccount({ emailHash });
  const existing = ownerWorkspaceSessionFromRequest(request);
  let current = null;
  if (existing) {
    try {
      const workspace = coordinator(env, ownerWorkspaceCoordinatorName(existing.workspaceId));
      const access = await workspace.authorizeOwnerWorkspace(existing);
      if (access?.authorized) {
        current = {
          session: existing,
          workspace,
          workspaceId: access.mergedInto || existing.workspaceId,
          mergedInto: access.mergedInto || null
        };
      }
    } catch (error) {
      if (String(error?.message) === 'OWNER_WORKSPACE_VAULT_UNAVAILABLE') throw error;
    }
  }
  if (current?.mergedInto && (!bound || bound === current.mergedInto)) {
    if (!bound) bound = (await directory.bindOwnerWorkspaceAccount({ emailHash, workspaceId: current.mergedInto })).workspaceId;
    return switchToMergedWorkspace(env, bound, { account: true });
  }
  if (!bound && current) {
    bound = (await directory.bindOwnerWorkspaceAccount({ emailHash, workspaceId: current.workspaceId })).workspaceId;
    if (bound === current.workspaceId) return accountSnapshot(current.workspace, current.session, { created: false });
  }
  if (bound && current && current.workspaceId !== bound) {
    const merge = await directory.beginOwnerWorkspaceRecoveryMerge({
      sourceWorkspaceId: current.workspaceId,
      targetWorkspaceId: bound
    });
    if (!merge) throw new Error('OWNER_WORKSPACE_MERGE_INCOMPLETE');
    if (merge.status === 'settled') return switchToMergedWorkspace(env, bound, { account: true });
    const finished = await finishMerge({
      env,
      sourceSession: current.session,
      source: current.workspace,
      targetId: bound,
      merge,
      directory
    });
    return json(200, {
      ok: true, created: false, account: true, merged: true, ...finished.snapshot
    }, ownerWorkspaceCookieHeader(finished.issued.workspaceId, finished.issued.sessionId, finished.issued.sessionSecret));
  }
  // A validated session already bound to this account needs no new credential.
  if (bound && current && !current.mergedInto && current.workspaceId === bound) {
    return accountSnapshot(current.workspace, current.session, { created: false });
  }
  if (bound) {
    const target = coordinator(env, ownerWorkspaceCoordinatorName(bound));
    const issued = await target.issueOwnerWorkspaceSession({ workspaceId: bound });
    const session = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
    return accountSnapshot(target, session, {
      created: false,
      cookie: ownerWorkspaceCookieHeader(session.workspaceId, session.sessionId, session.sessionSecret)
    });
  }
  const workspaceId = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
  const workspace = coordinator(env, ownerWorkspaceCoordinatorName(workspaceId));
  const created = await workspace.createOwnerWorkspace({ workspaceId });
  const saved = await directory.bindOwnerWorkspaceAccount({ emailHash, workspaceId: created.workspaceId });
  if (saved.workspaceId !== created.workspaceId) {
    const target = coordinator(env, ownerWorkspaceCoordinatorName(saved.workspaceId));
    const issued = await target.issueOwnerWorkspaceSession({ workspaceId: saved.workspaceId });
    const session = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
    return accountSnapshot(target, session, {
      created: false,
      cookie: ownerWorkspaceCookieHeader(session.workspaceId, session.sessionId, session.sessionSecret)
    });
  }
  const session = { workspaceId: created.workspaceId, sessionId: created.sessionId, sessionSecret: created.sessionSecret };
  return accountSnapshot(workspace, session, {
    created: true,
    cookie: ownerWorkspaceCookieHeader(session.workspaceId, session.sessionId, session.sessionSecret)
  });
}

async function handleAccessSession(request, env) {
  let email = null;
  try {
    email = await readAccessEmail(request, env);
  } catch (error) {
    if (String(error?.message) === 'ACCESS_IDENTITY_UNAVAILABLE') throw error;
    return json(401, { ok: false, error: 'OWNER_WORKSPACE_ACCESS_DENIED' });
  }
  if (!email) {
    const existing = ownerWorkspaceSessionFromRequest(request);
    if (!existing) return json(401, { ok: false, error: 'OWNER_WORKSPACE_ACCESS_REQUIRED' });
    try {
      const workspace = coordinator(env, ownerWorkspaceCoordinatorName(existing.workspaceId));
      const access = await workspace.authorizeOwnerWorkspace(existing);
      if (access?.authorized && access.mergedInto) return switchToMergedWorkspace(env, access.mergedInto, { account: true });
      if (access?.authorized) {
        const snapshot = await workspace.readOwnerWorkspace({ session: existing, includeKeys: true });
        return json(200, { ok: true, created: false, account: true, ...snapshot });
      }
    } catch (error) {
      if (String(error?.message) === 'OWNER_WORKSPACE_VAULT_UNAVAILABLE') throw error;
    }
    return json(401, { ok: false, error: 'OWNER_WORKSPACE_ACCESS_REQUIRED' });
  }
  return openAccountSession(request, env, email);
}

export async function handleOwnerWorkspaceRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/v1/workspace')) return null;
  if (request.method !== 'GET' && !originAllowed(request)) {
    return json(403, { ok: false, error: 'OWNER_WORKSPACE_ORIGIN_REJECTED' });
  }
  try {
    if (url.pathname === '/v1/workspace/session' && request.method === 'POST') {
      if (accessConfigured(env)) return handleAccessSession(request, env);
      const existing = ownerWorkspaceSessionFromRequest(request);
      if (existing) {
        try {
          const workspace = coordinator(env, ownerWorkspaceCoordinatorName(existing.workspaceId));
          const access = await workspace.authorizeOwnerWorkspace(existing);
          if (access?.authorized && access.mergedInto) {
            return switchToMergedWorkspace(env, access.mergedInto);
          }
          if (access?.authorized) {
            const snapshot = await workspace.readOwnerWorkspace({ session: existing, includeKeys: true });
            return json(200, { ok: true, created: false, ...snapshot });
          }
        } catch (error) {
          if (String(error?.message) === 'OWNER_WORKSPACE_VAULT_UNAVAILABLE') throw error;
        }
      }
      const workspaceIdBytes = crypto.getRandomValues(new Uint8Array(16));
      const workspaceId = [...workspaceIdBytes].map(value => value.toString(16).padStart(2, '0')).join('');
      const workspace = coordinator(env, ownerWorkspaceCoordinatorName(workspaceId));
      const created = await workspace.createOwnerWorkspace({ workspaceId });
      const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
      await directory.rememberOwnerWorkspaceRecovery({
        recoverySha256: created.recoverySha256,
        workspaceId: created.workspaceId
      });
      return json(200, {
        ok: true,
        created: true,
        recoveryKey: created.recoveryKey,
        ...created.snapshot
      }, ownerWorkspaceCookieHeader(created.workspaceId, created.sessionId, created.sessionSecret));
    }

    if (url.pathname === '/v1/workspace' && request.method === 'GET') {
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const snapshot = await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: true });
      return json(200, { ok: true, ...snapshot });
    }

    if (url.pathname === '/v1/workspace/claim' && request.method === 'POST') {
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const body = await readJson(request, { maxBytes: 256 * 1024 });
      const projects = Array.isArray(body.projects) ? body.projects : null;
      if (!projects) return json(400, { ok: false, error: 'OWNER_WORKSPACE_CLAIM_INVALID' });
      if (projects.length > OWNER_WORKSPACE_PROJECT_LIMIT) {
        return json(400, {
          ok: false,
          error: 'OWNER_WORKSPACE_PROJECT_LIMIT',
          projectLimit: OWNER_WORKSPACE_PROJECT_LIMIT
        });
      }
      const current = await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: false });
      const known = new Set((current.projects || []).map(item => item.projectId));
      const accepted = [];
      const rejected = [];
      for (const item of projects) {
        if (!PROJECT_ID.test(item?.projectId ?? '') || !PROJECT_KEY.test(item?.projectKey ?? '')) {
          rejected.push({ projectId: item?.projectId ?? null, reason: 'OWNER_WORKSPACE_CLAIM_INVALID' });
          continue;
        }
        const project = coordinator(env, item.projectId);
        const authorized = await project.authorizeProjectAccess({ projectId: item.projectId, projectKey: item.projectKey });
        if (!authorized?.authorized) {
          rejected.push({ projectId: item.projectId, reason: authorized?.reason || 'PROJECT_ACCESS_DENIED' });
          continue;
        }
        accepted.push({
          projectId: item.projectId,
          projectKey: item.projectKey,
          title: typeof item.title === 'string' ? item.title : '',
          createdAt: item.createdAt,
          updatedAt: item.updatedAt
        });
      }
      const newcomers = accepted.filter(item => !known.has(item.projectId));
      if (known.size + newcomers.length > OWNER_WORKSPACE_PROJECT_LIMIT) {
        return json(400, {
          ok: false,
          error: 'OWNER_WORKSPACE_PROJECT_LIMIT',
          projectLimit: OWNER_WORKSPACE_PROJECT_LIMIT
        });
      }
      const conflicts = await bindClaimedProjects(env, access.session.workspaceId, accepted);
      const blocked = new Set(conflicts.map(item => item.projectId));
      const claimable = accepted.filter(item => !blocked.has(item.projectId));
      const claimed = claimable.length
        ? await access.workspace.claimOwnerWorkspaceProjects({ session: access.session, projects: claimable })
        : { snapshot: await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: true }) };
      return json(200, {
        ok: true,
        claimed: claimable.map(item => item.projectId),
        conflicts: [...conflicts, ...rejected],
        ...claimed.snapshot
      });
    }

    if (url.pathname === '/v1/workspace/settings' && request.method === 'PUT') {
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const body = await readJson(request);
      const snapshot = await access.workspace.updateOwnerWorkspaceSettings({
        session: access.session,
        railOpen: body.railOpen,
        expectedRevision: body.expectedRevision
      });
      return json(200, { ok: true, ...snapshot });
    }

    if (url.pathname === '/v1/workspace/devices' && request.method === 'GET') {
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const listed = await access.workspace.listOwnerWorkspaceSessions({ session: access.session });
      return json(200, { ok: true, ...listed });
    }

    if (url.pathname === '/v1/workspace/devices/revoke' && request.method === 'POST') {
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const body = await readJson(request);
      const revoked = await access.workspace.revokeOwnerWorkspaceSession({
        session: access.session,
        sessionId: body.sessionId
      });
      if (revoked.revokedCurrent) {
        return json(200, { ok: true, revoked: true, current: true }, ownerWorkspaceCookieClearHeader());
      }
      const listed = await access.workspace.listOwnerWorkspaceSessions({ session: access.session });
      return json(200, { ok: true, revoked: true, current: false, ...listed });
    }

    if (url.pathname === '/v1/workspace/active' && request.method === 'PUT') {
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const body = await readJson(request);
      const snapshot = await access.workspace.setOwnerWorkspaceActive({
        session: access.session,
        projectId: body.projectId ?? null,
        missionId: body.missionId ?? null,
        expectedRevision: body.expectedRevision
      });
      return json(200, { ok: true, ...snapshot });
    }

    if (url.pathname === '/v1/workspace/pair/start' && request.method === 'POST') {
      if (accessConfigured(env)) return json(410, { ok: false, error: 'OWNER_WORKSPACE_ACCESS_REQUIRED' });
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const pairing = await access.workspace.startOwnerWorkspacePairing({ session: access.session });
      const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
      await directory.rememberOwnerWorkspacePairing({
        code: pairing.code,
        workspaceId: pairing.workspaceId,
        expiresAt: pairing.expiresAt
      });
      return json(200, { ok: true, code: pairing.code, expiresAt: pairing.expiresAt });
    }

    if (url.pathname === '/v1/workspace/pair/complete' && request.method === 'POST') {
      if (accessConfigured(env)) return json(410, { ok: false, error: 'OWNER_WORKSPACE_ACCESS_REQUIRED' });
      const access = await requireSession(request, env, { allowMerged: true });
      if (access.response) return access.response;
      if (access.mergedInto) return switchToMergedWorkspace(env, access.mergedInto);
      const body = await readJson(request);
      const code = String(body.code ?? '').trim().toUpperCase();
      if (!PAIRING_CODE.test(code)) return json(400, { ok: false, error: 'OWNER_WORKSPACE_PAIRING_INVALID' });
      const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
      const client = clientKey(request.headers.get('cf-connecting-ip'));
      if (await directory.ownerWorkspacePairingBlocked({ clientKey: client })) {
        return json(429, { ok: false, error: 'OWNER_WORKSPACE_PAIRING_RATE_LIMITED', retryAfterSeconds: 600 });
      }
      const merge = await directory.beginOwnerWorkspacePairingMerge({
        code,
        sourceWorkspaceId: access.session.workspaceId
      });
      if (!merge) {
        await directory.noteOwnerWorkspacePairingFailure({ clientKey: client });
        return json(400, { ok: false, error: 'OWNER_WORKSPACE_PAIRING_EXPIRED_OR_UNKNOWN' });
      }
      if (merge.targetWorkspaceId === access.session.workspaceId) {
        const snapshot = await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: true });
        return json(200, { ok: true, merged: false, ...snapshot });
      }
      if (merge.status === 'settled') return switchToMergedWorkspace(env, merge.targetWorkspaceId);
      const finished = await finishMerge({
        env,
        sourceSession: access.session,
        source: access.workspace,
        targetId: merge.targetWorkspaceId,
        merge,
        directory
      });
      return json(200, { ok: true, merged: true, ...finished.snapshot },
        ownerWorkspaceCookieHeader(finished.issued.workspaceId, finished.issued.sessionId, finished.issued.sessionSecret));
    }

    if (url.pathname === '/v1/workspace/recover' && request.method === 'POST') {
      if (accessConfigured(env)) return json(410, { ok: false, error: 'OWNER_WORKSPACE_ACCESS_REQUIRED' });
      const body = await readJson(request);
      const recoveryKey = String(body.recoveryKey ?? '').trim().toLowerCase();
      if (!SECRET.test(recoveryKey)) return json(400, { ok: false, error: 'OWNER_WORKSPACE_RECOVERY_INVALID' });
      const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
      const workspaceId = await directory.lookupOwnerWorkspaceRecovery({ recoveryKey });
      if (!workspaceId) return json(401, { ok: false, error: 'OWNER_WORKSPACE_RECOVERY_DENIED' });
      const current = ownerWorkspaceSessionFromRequest(request);
      const target = coordinator(env, ownerWorkspaceCoordinatorName(workspaceId));
      if (current && current.workspaceId !== workspaceId) {
        const source = coordinator(env, ownerWorkspaceCoordinatorName(current.workspaceId));
        const sourceAccess = await source.authorizeOwnerWorkspace(current);
        if (sourceAccess?.authorized && sourceAccess.mergedInto === workspaceId) {
          return switchToMergedWorkspace(env, workspaceId);
        }
        if (sourceAccess?.authorized && !sourceAccess.mergedInto) {
          const merge = await directory.beginOwnerWorkspaceRecoveryMerge({
            sourceWorkspaceId: current.workspaceId,
            targetWorkspaceId: workspaceId
          });
          if (merge.status === 'settled') return switchToMergedWorkspace(env, workspaceId);
          const finished = await finishMerge({
            env,
            sourceSession: current,
            source,
            targetId: workspaceId,
            merge,
            directory
          });
          return json(200, { ok: true, merged: true, ...finished.snapshot },
            ownerWorkspaceCookieHeader(finished.issued.workspaceId, finished.issued.sessionId, finished.issued.sessionSecret));
        }
      }
      const issued = await target.issueOwnerWorkspaceSession({ workspaceId });
      const session = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
      const snapshot = await target.readOwnerWorkspace({ session, includeKeys: true });
      return json(200, { ok: true, merged: false, ...snapshot },
        ownerWorkspaceCookieHeader(issued.workspaceId, issued.sessionId, issued.sessionSecret));
    }

    return json(404, { ok: false, error: 'OWNER_WORKSPACE_ROUTE_NOT_FOUND' });
  } catch (error) {
    return errorResponse(error);
  }
}
