import { randomBytes, randomUUID } from 'node:crypto';
import { GITHUB_ACCOUNT_ID, loadGitHubConnection } from './github-connection-credentials.mjs';
import { createGitHubRepositoryProvider } from './github-repository-provider.mjs';
import { assessRepositoryWorkspaceManifest } from './repository-workspace-preflight.mjs';
import { runStoredGitHubWorkspaceMaterialization } from './github-workspace-materialization.mjs';
import { materializeGitHubRepositoryWorkspace } from './github-repository-workspace-bridge.mjs';

const GITHUB_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export async function handleGitHubProjectRoutes(request, env, url, parts, projectId, { authorizeProjectPreview, response, readJson }) {
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const project = access.project;
  if (!(await project.projectConnectionVaultAvailable?.())) {
    return response(503, { ok: false, error: 'PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE' });
  }
  if (parts.length === 5 && request.method === 'GET') {
    const stored = (await project.listProjectConnections({ projectId }))
      .filter(item => item.provider === 'github');
    const connections = await Promise.all(stored.map(async item => {
      try {
        const loaded = await loadGitHubConnection(project, projectId, item.accountId, env);
        const identity = await createGitHubRepositoryProvider({
          accessToken: loaded.credentials.accessToken
        }).verifyConnection();
        if (identity.accountId !== item.accountId) return {
          ...item, status: 'identity_mismatch', error: 'GITHUB_ACCOUNT_IDENTITY_MISMATCH'
        };
        return {
          ...item, subject: identity.login, status: 'verified',
          installationCount: identity.installationCount,
          repositoryAccess: identity.installationCount > 0
        };
      } catch (error) {
        const code = String(error?.message ?? '').startsWith('GITHUB_')
          ? String(error.message) : 'GITHUB_CONNECTION_HEALTH_CHECK_FAILED';
        return {
          ...item, status: code === 'GITHUB_TOKEN_REAUTH_REQUIRED' ? 'reauth_required' : 'unavailable',
          error: code
        };
      }
    }));
    return response(200, { ok: true, connections });
  }
  if (parts.length === 6 && parts[5] === 'authorize' && request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response(403, { ok: false, error: 'GITHUB_OAUTH_ORIGIN_REJECTED' });
    if (typeof env.GITHUB_APP_CLIENT_ID !== 'string' || !env.GITHUB_APP_CLIENT_ID ||
        typeof env.GITHUB_APP_CLIENT_SECRET !== 'string' || !env.GITHUB_APP_CLIENT_SECRET) {
      return response(503, { ok: false, error: 'GITHUB_OAUTH_NOT_CONFIGURED' });
    }
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + GITHUB_OAUTH_STATE_TTL_MS;
    await project.createGitHubOAuthState({ projectId, nonce, expiresAt });
    const state = Buffer.from(JSON.stringify({ projectId, nonce })).toString('base64url');
    const redirectUri = new URL('/api/connections/github/callback', url.origin).toString();
    const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
    authorizeUrl.searchParams.set('client_id', env.GITHUB_APP_CLIENT_ID);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('allow_signup', 'false');
    return response(200, { ok: true, authorizeUrl: authorizeUrl.toString(), expiresAt });
  }
  if (parts.length === 6 && parts[5] === 'repositories' && request.method === 'GET') {
    const connections = (await project.listProjectConnections({ projectId }))
      .filter(item => item.provider === 'github');
    const accountId = url.searchParams.get('accountId') ??
      (connections.length === 1 ? connections[0].accountId : null);
    if (!accountId) return response(400, { ok: false, error: 'GITHUB_ACCOUNT_SELECTION_REQUIRED' });
    const loaded = await loadGitHubConnection(project, projectId, accountId, env);
    const provider = createGitHubRepositoryProvider({ accessToken: loaded.credentials.accessToken });
    return response(200, { ok: true, accountId, repositories: await provider.listAccessibleRepositories() });
  }
  if (parts.length === 6 && parts[5] === 'snapshot' && request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response(403, { ok: false, error: 'GITHUB_REPOSITORY_ORIGIN_REJECTED' });
    const body = await readJson(request, 8 * 1024);
    if (Object.keys(body ?? {}).some(key => !['accountId', 'repository', 'ref'].includes(key)) ||
        typeof body?.accountId !== 'string' || typeof body?.repository !== 'string' ||
        (body.ref !== undefined && typeof body.ref !== 'string')) {
      return response(400, { ok: false, error: 'GITHUB_REPOSITORY_SNAPSHOT_INPUT_INVALID' });
    }
    const loaded = await loadGitHubConnection(project, projectId, body.accountId, env);
    const provider = createGitHubRepositoryProvider({ accessToken: loaded.credentials.accessToken });
    const snapshot = await provider.createSnapshot({ repository: body.repository, ref: body.ref });
    const snapshotId = randomUUID();
    let stored;
    try {
      stored = await project.putGitHubRepositorySnapshot({
        projectId, snapshotId, manifest: snapshot.manifest, manifestSha256: snapshot.manifestSha256
      });
    } catch (error) {
      if (String(error?.message ?? '').startsWith('GITHUB_')) throw error;
      throw new Error('GITHUB_REPOSITORY_SNAPSHOT_STORAGE_UNAVAILABLE');
    }
    return response(201, { ok: true, snapshot: stored, manifest: snapshot.manifest,
      materialization: 'not_run',
      materializationPreflight: assessRepositoryWorkspaceManifest(snapshot.manifest) });
  }
  if (parts.length === 6 && parts[5] === 'snapshots' && request.method === 'GET') {
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null ? 20 : Number(rawLimit);
    if (rawLimit !== null && (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50)) {
      return response(400, { ok: false, error: 'GITHUB_SNAPSHOT_LIST_INPUT_INVALID' });
    }
    const snapshots = await project.listGitHubRepositorySnapshots({ projectId, limit });
    return response(200, {
      ok: true,
      snapshots: await Promise.all(snapshots.map(async snapshot => {
        const record = await project.getGitHubRepositorySnapshot({ projectId, snapshotId: snapshot.snapshotId });
        return {
          ...snapshot,
          materializationPreflight: record ? assessRepositoryWorkspaceManifest(record.manifest) : { status: 'blocked', ready: false, blockers: [{ code: 'GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND' }] }
        };
      }))
    });
  }
  if (parts.length === 8 && parts[5] === 'snapshots' && parts[7] === 'materialize' && request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response(403, { ok: false, error: 'GITHUB_REPOSITORY_ORIGIN_REJECTED' });
    const body = await readJson(request, 4 * 1024);
    if (Object.keys(body ?? {}).some(key => key !== 'accountId') ||
        (body?.accountId !== undefined && typeof body.accountId !== 'string')) {
      return response(400, { ok: false, error: 'GITHUB_SNAPSHOT_MATERIALIZATION_INPUT_INVALID' });
    }
    const snapshotId = parts[6];
    try {
      const materialization = await runStoredGitHubWorkspaceMaterialization({
        coordinator: project,
        projectId,
        snapshotId,
        accountId: body.accountId ?? null,
        loadConnection: accountId => loadGitHubConnection(project, projectId, accountId, env),
        providerFactory: createGitHubRepositoryProvider,
        materialize: input => materializeGitHubRepositoryWorkspace(input)
      });
      return response(materialization.replayed ? 200 : 201, materialization);
    } catch (error) {
      if (error?.message === 'GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED') {
        return response(409, { ok: false, error: error.message, preflight: error.preflight ?? null });
      }
      throw error;
    }
  }
  if (parts.length === 7 && parts[5] === 'snapshots' && request.method === 'GET') {
    const snapshotId = parts[6];
    const record = await project.getGitHubRepositorySnapshot({ projectId, snapshotId });
    if (!record) return response(404, { ok: false, error: 'GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND' });
    return response(200, {
      ok: true,
      snapshot: record,
      materializationPreflight: assessRepositoryWorkspaceManifest(record.manifest)
    });
  }
  if (parts.length === 6 && GITHUB_ACCOUNT_ID.test(parts[5]) && request.method === 'DELETE') {
    const result = await project.revokeProjectConnection({ projectId, provider: 'github', accountId: parts[5] });
    return response(200, { ok: true, ...result });
  }
  return response(404, { ok: false, error: 'GITHUB_CONNECTION_ROUTE_NOT_FOUND' });
}
