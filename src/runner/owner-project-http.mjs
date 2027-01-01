import { retrieveContinuityContext } from '../core/cognitive-continuity.mjs';
import { runProjectFinanceReview } from '../tools/finance-review.mjs';
import { FINANCE_SYNTHETIC_SOURCES } from '../core/finance-fixtures.mjs';
import { isUserProjectWorkspacePath } from '../policy/project-workspace-paths.mjs';
import { PROJECT_MEMORY_KINDS } from '../core/project-memory.mjs';
import { errorResponse, readJson, response } from './repair-control-http.mjs';
import { authorizeProjectOrGrant, authorizeProjectPreview } from './project-preview-http.mjs';

export async function handleProjectFinanceRoutes(request, env, url, parts, projectId) {
  if (!['GET', 'POST'].includes(request.method)) return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  if (request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response(403, { ok: false, error: 'FINANCE_ORIGIN_REJECTED' });
  }
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const project = access.project;
  if (typeof project.getFinanceState !== 'function' || typeof project.runFinanceWatch !== 'function' ||
      typeof project.saveFinanceReview !== 'function' || typeof project.setFinanceWatch !== 'function') {
    return response(503, { ok: false, error: 'FINANCE_STORE_UNAVAILABLE' });
  }
  try {
    if (request.method === 'GET' && parts.length === 4) {
      if (typeof project.getWorkspaceRevision === 'function') await project.runFinanceWatch();
      const state = await project.getFinanceState();
      return response(200, { ok: true, projectId, finance: state });
    }
    if (request.method === 'POST' && parts[4] === 'review') {
      const revision = typeof project.getWorkspaceRevision === 'function' ? await project.getWorkspaceRevision() : null;
      const review = await runProjectFinanceReview(project, { workspaceRevision: revision });
      const state = await project.saveFinanceReview(review);
      return response(200, { ok: true, projectId, finance: state });
    }
    if (request.method === 'POST' && parts[4] === 'watch') {
      const body = await readJson(request, 4 * 1024);
      const state = await project.setFinanceWatch({ enabled: body.enabled === true, intervalMs: body.intervalMs ?? 900_000 });
      return response(200, { ok: true, projectId, finance: state });
    }
    if (request.method === 'POST' && parts[4] === 'sources') {
      if (typeof project.writeWorkspaceFile !== 'function' || typeof project.readWorkspaceFile !== 'function') {
        return response(503, { ok: false, error: 'PROJECT_WORKSPACE_UNAVAILABLE' });
      }
      const body = await readJson(request, 220 * 1024);
      const files = body.synthetic === true ? FINANCE_SYNTHETIC_SOURCES : [{ path: body.path, content: body.content }];
      const saved = [];
      for (const file of files) {
        if (typeof file?.path !== 'string' || !/^data\/finance\/[A-Za-z0-9._-]{1,80}$/.test(file.path) ||
            typeof file.content !== 'string' || file.content.length < 1 || file.content.length > 200_000) {
          return response(400, { ok: false, error: 'FINANCE_SOURCE_INVALID' });
        }
        let existing = null;
        try { existing = await project.readWorkspaceFile({ path: file.path, offset: 0, maxChars: 1 }); } catch { existing = null; }
        const result = await project.writeWorkspaceFile({
          path: file.path,
          content: file.content,
          mode: existing ? 'replace' : 'create',
          expectedSha256: existing?.sha256 ?? null
        });
        saved.push({ path: file.path, sha256: result.sha256, version: result.version });
      }
      const revision = typeof project.getWorkspaceRevision === 'function' ? await project.getWorkspaceRevision() : null;
      const review = await runProjectFinanceReview(project, { workspaceRevision: revision });
      const state = await project.saveFinanceReview(review);
      return response(200, { ok: true, projectId, saved, finance: state });
    }
    return response(404, { ok: false, error: 'FINANCE_ROUTE_NOT_FOUND' });
  } catch (error) {
    const code = typeof error?.message === 'string' && /^[A-Z0-9_:]{3,120}$/.test(error.message)
      ? error.message : 'FINANCE_REQUEST_FAILED';
    return response(code.endsWith('_INVALID') || code.endsWith('_STALE') ? 400 : 503, { ok: false, error: code });
  }
}

export async function handleProjectBotRoutes(request, env, url, parts, projectId) {
  if (!['GET', 'POST', 'DELETE'].includes(request.method)) {
    return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  }
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response(403, { ok: false, error: 'BOT_REGISTRY_ORIGIN_REJECTED' });
  }
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const project = access.project;
  if (typeof project.listBotProfiles !== 'function' ||
      typeof project.registerBotProfile !== 'function' ||
      typeof project.retireBotProfile !== 'function') {
    return response(503, { ok: false, error: 'BOT_REGISTRY_UNAVAILABLE' });
  }
  if (request.method === 'GET' && parts.length === 4) {
    const includeRetired = url.searchParams.get('includeRetired') === 'true';
    try {
      const profiles = await project.listBotProfiles({ includeRetired, limit: 100 });
      return response(200, { ok: true, projectId, profiles });
    } catch { return response(503, { ok: false, error: 'BOT_REGISTRY_READ_FAILED' }); }
  }
  if (request.method === 'GET' && parts.length === 5) {
    let id;
    try { id = decodeURIComponent(parts[4]); }
    catch { return response(400, { ok: false, error: 'MISSION_BOT_REGISTRY_QUERY_INVALID' }); }
    const version = url.searchParams.get('version');
    try {
      const profile = await project.getBotProfile({ id, ...(version ? { version } : {}) });
      return profile ? response(200, { ok: true, profile }) :
        response(404, { ok: false, error: 'BOT_PROFILE_NOT_FOUND' });
    } catch { return response(400, { ok: false, error: 'MISSION_BOT_REGISTRY_QUERY_INVALID' }); }
  }
  if (request.method === 'POST' && parts.length === 4) {
    let body;
    try { body = await readJson(request, 24 * 1024); }
    catch (error) { return errorResponse(error); }
    try {
      const profile = await project.registerBotProfile({
        profile: body.profile,
        expectedCurrentVersion: body.expectedCurrentVersion ?? null,
        actor: { kind: 'owner', id: projectId }
      });
      return response(201, { ok: true, profile });
    } catch (error) {
      const code = typeof error?.message === 'string' ? error.message : 'BOT_REGISTRY_WRITE_FAILED';
      const status = code === 'MISSION_BOT_REGISTRY_VERSION_CONFLICT' ||
        code === 'MISSION_BOT_REGISTRY_HISTORY_LIMIT' || code === 'MISSION_BOT_REGISTRY_ACTIVE_LIMIT' ||
        code === 'MISSION_BOT_PROFILE_VERSION_ALREADY_EXISTS' || code === 'MISSION_BOT_PROFILE_VERSION_CONFLICT' ? 409 :
        code === 'MISSION_BOT_PROFILE_INVALID' || code.startsWith('MISSION_BOT_PROFILE_') ? 400 : 503;
      return response(status, { ok: false, error: code });
    }
  }
  if (request.method === 'DELETE' && parts.length === 5) {
    let id;
    try { id = decodeURIComponent(parts[4]); }
    catch { return response(400, { ok: false, error: 'MISSION_BOT_REGISTRY_QUERY_INVALID' }); }
    let body;
    try { body = await readJson(request, 4 * 1024); }
    catch (error) { return errorResponse(error); }
    try {
      const retired = await project.retireBotProfile({
        id, expectedCurrentVersion: body.expectedCurrentVersion,
        actor: { kind: 'owner', id: projectId }
      });
      return response(200, { ok: true, profile: retired });
    } catch (error) {
      const code = typeof error?.message === 'string' ? error.message : 'BOT_REGISTRY_RETIRE_FAILED';
      const status = code === 'MISSION_BOT_REGISTRY_VERSION_CONFLICT' ? 409 :
        code.startsWith('MISSION_BOT_REGISTRY_') ? 400 : 503;
      return response(status, { ok: false, error: code });
    }
  }
  return response(404, { ok: false, error: 'BOT_REGISTRY_ROUTE_NOT_FOUND' });
}

export async function handleProjectWorkspaceReadRoutes(request, env, url, parts, projectId) {
  const access = await authorizeProjectOrGrant(request, projectId, env, 'workspace.read');
  if (access.response) return access.response;
  if (typeof access.project.listWorkspaceFiles !== 'function' || typeof access.project.readWorkspaceFile !== 'function') {
    return response(503, { ok: false, error: 'PROJECT_WORKSPACE_UNAVAILABLE' });
  }
  try {
    if (parts.length === 4) {
      const files = (await access.project.listWorkspaceFiles())
        .filter(file => typeof file?.path === 'string' && isUserProjectWorkspacePath(file.path))
        .map(file => ({ path: file.path, sha256: file.sha256, size: file.size, version: file.version, updatedAt: file.updatedAt ?? null }));
      const snapshot = typeof access.project.getWorkspaceSnapshot === 'function'
        ? await access.project.getWorkspaceSnapshot().catch(() => null) : null;
      const revision = Number.isSafeInteger(snapshot?.revision) && snapshot.revision >= 0 ? snapshot.revision : null;
      return response(200, { ok: true, revision, files });
    }
    if (parts.length === 5 && parts[4] === 'file') {
      const path = url.searchParams.get('path');
      if (typeof path !== 'string' || !isUserProjectWorkspacePath(path)) {
        return response(400, { ok: false, error: 'PROJECT_WORKSPACE_PATH_INVALID' });
      }
      const versionParam = url.searchParams.get('version');
      const version = versionParam == null || versionParam === '' ? null : Number(versionParam);
      if (version != null && (!Number.isSafeInteger(version) || version < 1)) {
        return response(400, { ok: false, error: 'PROJECT_WORKSPACE_VERSION_INVALID' });
      }
      const read = version == null
        ? await access.project.readWorkspaceFile({ path, offset: 0, maxChars: 24_000 })
        : typeof access.project.readWorkspaceFileVersion === 'function'
          ? await access.project.readWorkspaceFileVersion({ path, version, offset: 0, maxChars: 24_000 })
          : null;
      if (!read) return response(404, { ok: false, error: 'PROJECT_WORKSPACE_FILE_NOT_FOUND' });
      let content = read.content ?? '';
      let nextOffset = read.nextOffset;
      while (nextOffset != null && content.length < 80_000) {
        const more = version == null
          ? await access.project.readWorkspaceFile({ path, offset: nextOffset, maxChars: 24_000 })
          : await access.project.readWorkspaceFileVersion({ path, version, offset: nextOffset, maxChars: 24_000 });
        if (!more ||
            more.sha256 !== read.sha256 ||
            more.version !== read.version ||
            more.path !== read.path) {
          return response(409, {
            ok: false,
            error: 'PROJECT_WORKSPACE_FILE_CHANGED'
          });
        }
        if (more.nextOffset != null &&
            (!Number.isSafeInteger(more.nextOffset) ||
             more.nextOffset <= nextOffset)) {
          return response(503, {
            ok: false,
            error: 'PROJECT_WORKSPACE_OFFSET_INVALID'
          });
        }
        content += more.content ?? '';
        nextOffset = more.nextOffset;
      }
      return response(200, {
        ok: true,
        file: {
          path: read.path, sha256: read.sha256, size: read.size, version: read.version,
          content: content.slice(0, 80_000), truncated: nextOffset != null || content.length > 80_000
        }
      });
    }
    return response(404, { ok: false, error: 'PROJECT_WORKSPACE_ROUTE_NOT_FOUND' });
  } catch (error) {
    const code = typeof error?.message === 'string' && /^[A-Z0-9_]{3,80}$/.test(error.message)
      ? error.message : 'PROJECT_WORKSPACE_READ_FAILED';
    return response(code.endsWith('_INVALID') ? 400 : 503, { ok: false, error: code });
  }
}

export async function handleProjectMemoryRoutes(request, env, url, parts, projectId) {
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  if (typeof access.project.listProjectMemory !== 'function') return response(503, { ok: false, error: 'PROJECT_MEMORY_UNAVAILABLE' });
  const memoryId = parts[4] ?? null;
  if (memoryId !== null && !/^mem_[a-z0-9]{12}$/.test(memoryId)) return response(400, { ok: false, error: 'PROJECT_MEMORY_ID_INVALID' });
  const failure = error => {
    const code = /^PROJECT_MEMORY_[A-Z_]+$/.test(String(error?.message)) ? error.message : 'PROJECT_MEMORY_FAILED';
    return response(code === 'PROJECT_MEMORY_NOT_FOUND' ? 404 : code === 'PROJECT_MEMORY_FAILED' ? 503 : 400, { ok: false, error: code });
  };
  try {
    if (parts.length === 4 && request.method === 'GET') {
      const records = await access.project.listProjectMemory({ projectId, includeArchived: url.searchParams.get('archived') === '1' });
      return response(200, { ok: true, kinds: PROJECT_MEMORY_KINDS, records });
    }
    if (parts.length === 4 && request.method === 'POST') {
      let body;
      try { body = await readJson(request, 8 * 1024); } catch { return response(400, { ok: false, error: 'PROJECT_MEMORY_BODY_INVALID' }); }
      const result = await access.project.rememberProjectMemory({
        projectId, kind: body?.kind, text: body?.text, by: 'owner', pinned: body?.pinned === true, source: {}
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }
    if (parts.length === 6 && request.method === 'POST') {
      let body;
      try { body = await readJson(request, 8 * 1024); } catch { return response(400, { ok: false, error: 'PROJECT_MEMORY_BODY_INVALID' }); }
      return response(200, { ok: true, record: await access.project.pinProjectMemory({ projectId, id: memoryId, pinned: body?.pinned === true, by: 'owner' }) });
    }
    if (parts.length === 5 && request.method === 'DELETE') {
      return response(200, { ok: true, ...(await access.project.forgetProjectMemory({ projectId, id: memoryId, by: 'owner' })) });
    }
  } catch (error) { return failure(error); }
  return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
}


export async function handleProjectContinuityRoutes(request, env, url, parts, projectId) {
  if (request.method !== 'GET' || parts.length !== 4) return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const project = access.project;
  try {
    const query = url.searchParams.get('q') ?? '';
    const missionId = url.searchParams.get('missionId') ?? null;
    const [records, checkpoints, recentMissions, workspaceSnapshot, projectAssets] = await Promise.all([
      typeof project.listProjectMemory === 'function' ? project.listProjectMemory({ projectId }).catch(() => []) : Promise.resolve([]),
      typeof project.listContinuityCheckpoints === 'function' ? project.listContinuityCheckpoints({ projectId, excludeMissionId: missionId, limit: 40 }).catch(() => []) : Promise.resolve([]),
      typeof project.listRecentMissions === 'function' ? project.listRecentMissions({ projectId, limit: 12, excludeMissionId: missionId }).catch(() => []) : Promise.resolve([]),
      typeof project.getWorkspaceSnapshot === 'function' ? project.getWorkspaceSnapshot().catch(() => null) : Promise.resolve(null),
      typeof project.listProjectAssets === 'function' ? project.listProjectAssets({ projectId }).catch(() => []) : Promise.resolve([])
    ]);
    const missions = Array.isArray(recentMissions) ? recentMissions : Array.isArray(recentMissions?.missions) ? recentMissions.missions : [];
    const packet = retrieveContinuityContext({
      projectId,
      currentMissionId: missionId,
      message: query,
      projectMemoryRecords: records,
      checkpoints,
      missions,
      workspaceSnapshot,
      projectAssets
    });
    return response(200, { ok: true, projectId, continuity: packet });
  } catch {
    return response(503, { ok: false, error: 'PROJECT_CONTINUITY_UNAVAILABLE' });
  }
}
