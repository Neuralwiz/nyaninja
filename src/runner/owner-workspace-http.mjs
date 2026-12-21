import {
  OWNER_WORKSPACE_DIRECTORY,
  ownerWorkspaceCookieHeader,
  ownerWorkspaceCoordinatorName,
  ownerWorkspaceSessionFromRequest
} from './owner-workspace.mjs';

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

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new Error('REPAIR_CONTROL_JSON_REQUIRED');
  }
  const text = await request.text();
  if (text.length > 64 * 1024) throw new Error('REPAIR_CONTROL_BODY_TOO_LARGE');
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { throw new Error('REPAIR_CONTROL_JSON_INVALID'); }
}

function statusFor(code) {
  if (code.endsWith('_DENIED') || code.endsWith('_REQUIRED')) return 401;
  if (code.endsWith('_CONFLICT')) return 409;
  if (code.endsWith('_INVALID') || code.endsWith('_UNKNOWN') || code.endsWith('_LIMIT')) return 400;
  if (code.endsWith('_UNAVAILABLE') || code.endsWith('_NOT_CONFIGURED')) return 503;
  return 503;
}

function errorResponse(error) {
  const code = typeof error?.message === 'string' && /^[A-Z0-9_]{3,80}$/.test(error.message)
    ? error.message : 'OWNER_WORKSPACE_FAILED';
  return json(statusFor(code), { ok: false, error: code });
}

async function requireSession(request, env) {
  const session = ownerWorkspaceSessionFromRequest(request);
  if (!session) return { response: json(401, { ok: false, error: 'OWNER_WORKSPACE_SESSION_REQUIRED' }) };
  const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
  const access = await workspace.authorizeOwnerWorkspace(session);
  if (!access?.authorized) return { response: json(401, { ok: false, error: 'OWNER_WORKSPACE_SESSION_DENIED' }) };
  return { session, workspace };
}

export async function resolveWorkspaceProjectKey(request, env, projectId) {
  const session = ownerWorkspaceSessionFromRequest(request);
  if (!session || !PROJECT_ID.test(projectId ?? '')) return null;
  try {
    const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
    const access = await workspace.authorizeOwnerWorkspace(session);
    if (!access?.authorized) return null;
    const projectKey = await workspace.ownerWorkspaceProjectKey({ session, projectId });
    if (!PROJECT_KEY.test(projectKey ?? '')) return null;
    const project = coordinator(env, projectId);
    const bound = await project.getProjectWorkspaceId({ projectId });
    if (bound && bound !== session.workspaceId) return null;
    const authorized = await project.authorizeProjectAccess({ projectId, projectKey });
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

async function rebindMergedProjects(env, fromWorkspaceId, toWorkspaceId, projects) {
  for (const item of projects) {
    const project = coordinator(env, item.projectId);
    await project.rebindProjectWorkspace({
      projectId: item.projectId,
      fromWorkspaceId,
      toWorkspaceId
    });
  }
}

export async function handleOwnerWorkspaceRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/v1/workspace')) return null;
  if (request.method !== 'GET' && !originAllowed(request)) {
    return json(403, { ok: false, error: 'OWNER_WORKSPACE_ORIGIN_REJECTED' });
  }
  try {
    if (url.pathname === '/v1/workspace/session' && request.method === 'POST') {
      const existing = ownerWorkspaceSessionFromRequest(request);
      if (existing) {
        try {
          const workspace = coordinator(env, ownerWorkspaceCoordinatorName(existing.workspaceId));
          const access = await workspace.authorizeOwnerWorkspace(existing);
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
      const body = await readJson(request);
      const projects = Array.isArray(body.projects) ? body.projects : null;
      if (!projects) return json(400, { ok: false, error: 'OWNER_WORKSPACE_CLAIM_INVALID' });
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
      const access = await requireSession(request, env);
      if (access.response) return access.response;
      const body = await readJson(request);
      const code = String(body.code ?? '').trim().toUpperCase();
      if (!PAIRING_CODE.test(code)) return json(400, { ok: false, error: 'OWNER_WORKSPACE_PAIRING_INVALID' });
      const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
      const targetId = await directory.consumeOwnerWorkspacePairing({ code });
      if (!targetId) return json(400, { ok: false, error: 'OWNER_WORKSPACE_PAIRING_EXPIRED_OR_UNKNOWN' });
      if (targetId === access.session.workspaceId) {
        const snapshot = await access.workspace.readOwnerWorkspace({ session: access.session, includeKeys: true });
        return json(200, { ok: true, merged: false, ...snapshot });
      }
      const incoming = await access.workspace.exportOwnerWorkspaceForMerge({ session: access.session });
      const target = coordinator(env, ownerWorkspaceCoordinatorName(targetId));
      const issued = await target.issueOwnerWorkspaceSession({ workspaceId: targetId });
      const targetSession = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
      const snapshot = await target.absorbOwnerWorkspace({ session: targetSession, incoming });
      await rebindMergedProjects(env, access.session.workspaceId, targetId, incoming.projects);
      await access.workspace.markOwnerWorkspaceMerged({
        session: access.session,
        survivingWorkspaceId: targetId
      });
      return json(200, { ok: true, merged: true, ...snapshot },
        ownerWorkspaceCookieHeader(issued.workspaceId, issued.sessionId, issued.sessionSecret));
    }

    if (url.pathname === '/v1/workspace/recover' && request.method === 'POST') {
      const body = await readJson(request);
      const recoveryKey = String(body.recoveryKey ?? '').trim().toLowerCase();
      if (!SECRET.test(recoveryKey)) return json(400, { ok: false, error: 'OWNER_WORKSPACE_RECOVERY_INVALID' });
      const directory = coordinator(env, OWNER_WORKSPACE_DIRECTORY);
      const workspaceId = await directory.lookupOwnerWorkspaceRecovery({ recoveryKey });
      if (!workspaceId) return json(401, { ok: false, error: 'OWNER_WORKSPACE_RECOVERY_DENIED' });
      const current = ownerWorkspaceSessionFromRequest(request);
      const target = coordinator(env, ownerWorkspaceCoordinatorName(workspaceId));
      if (current && current.workspaceId !== workspaceId) {
        try {
          const source = coordinator(env, ownerWorkspaceCoordinatorName(current.workspaceId));
          const sourceAccess = await source.authorizeOwnerWorkspace(current);
          if (sourceAccess?.authorized) {
            const incoming = await source.exportOwnerWorkspaceForMerge({ session: current });
            const issued = await target.issueOwnerWorkspaceSession({ workspaceId });
            const targetSession = { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret };
            const snapshot = await target.absorbOwnerWorkspace({ session: targetSession, incoming });
            await rebindMergedProjects(env, current.workspaceId, workspaceId, incoming.projects);
            await source.markOwnerWorkspaceMerged({ session: current, survivingWorkspaceId: workspaceId });
            return json(200, { ok: true, merged: true, ...snapshot },
              ownerWorkspaceCookieHeader(issued.workspaceId, issued.sessionId, issued.sessionSecret));
          }
        } catch {
          // Fall through to a fresh session on the recovered workspace.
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
