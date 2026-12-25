/**
 * Owner-level reusable connections. Secrets stay in the control plane.
 * Project policy and mission authorization still decide whether a run may use them.
 */
import { createGitHubRepositoryProvider } from './github-repository-provider.mjs';
import { GITHUB_ACCOUNT_ID, loadGitHubConnection } from './github-connection-credentials.mjs';
import { projectAllowsResource, readProjectAccessPolicy } from './project-access-policy.mjs';

export const OWNER_CONNECTION_COORDINATOR = 'owner-connections-v1';
export const OWNER_CONNECTION_PROJECT_ID = '0'.repeat(32);

const TOKEN = /^[\x21-\x7e]{8,16384}$/;

function textSecret(value) {
  return typeof value === 'string' && TOKEN.test(value) ? value : null;
}

export function ownerCoordinator(env) {
  if (typeof env?.REPAIR_COORDINATOR?.getByName !== 'function') return null;
  return env.REPAIR_COORDINATOR.getByName(OWNER_CONNECTION_COORDINATOR);
}

export function serverGitHubToken(env) {
  return textSecret(env?.GITHUB_TOKEN) ?? textSecret(env?.GITHUB_READ_TOKEN);
}

export function serverCloudflareCredentials(env) {
  const token = textSecret(env?.CF_API_TOKEN) ?? textSecret(env?.CLOUDFLARE_API_TOKEN);
  const accountId = typeof env?.CF_ACCOUNT_ID === 'string' && env.CF_ACCOUNT_ID.trim()
    ? env.CF_ACCOUNT_ID.trim()
    : (typeof env?.CLOUDFLARE_ACCOUNT_ID === 'string' && env.CLOUDFLARE_ACCOUNT_ID.trim()
      ? env.CLOUDFLARE_ACCOUNT_ID.trim() : null);
  return { token, accountId };
}

export async function persistOwnerGitHubConnection(env, record) {
  const owner = ownerCoordinator(env);
  if (!owner || typeof owner.putProjectConnectionCredential !== 'function') return false;
  if (!(await owner.projectConnectionVaultAvailable?.())) return false;
  await owner.putProjectConnectionCredential({
    projectId: OWNER_CONNECTION_PROJECT_ID,
    provider: 'github',
    accountId: record.accountId,
    credentials: record.credentials,
    scopes: record.scopes,
    subject: record.subject ?? null
  });
  return true;
}

async function listGitHubConnections(coordinator, projectId) {
  if (!coordinator || typeof coordinator.projectConnectionVaultAvailable !== 'function' ||
      typeof coordinator.listProjectConnections !== 'function') {
    return [];
  }
  if (!(await coordinator.projectConnectionVaultAvailable())) return [];
  return (await coordinator.listProjectConnections({ projectId }))
    .filter(item => item?.provider === 'github' && GITHUB_ACCOUNT_ID.test(item.accountId ?? ''));
}

async function providerFromConnection(coordinator, projectId, accountId, env) {
  const loaded = await loadGitHubConnection(coordinator, projectId, accountId, env);
  if (!loaded?.credentials?.accessToken) return null;
  return {
    provider: createGitHubRepositoryProvider({ accessToken: loaded.credentials.accessToken }),
    source: 'connection',
    accountId
  };
}

/**
 * Resolve an authenticated GitHub read identity without exposing the token.
 * Order: project connection → owner connection → server token.
 * Owner/server fallback requires ownerDirectAccess and project policy.
 */
export async function resolveAuthorizedGitHubRead({
  coordinator,
  projectId,
  env = {},
  ownerDirectAccess = false
} = {}) {
  const policy = await readProjectAccessPolicy(coordinator, projectId);
  if (!projectAllowsResource(policy, 'github')) {
    throw new Error('PROJECT_ACCESS_POLICY_DENIED');
  }

  const projectStored = await listGitHubConnections(coordinator, projectId);
  if (projectStored.length === 1) {
    try {
      const resolved = await providerFromConnection(coordinator, projectId, projectStored[0].accountId, env);
      if (resolved) return resolved;
    } catch {
      // Fall through to owner/server identity when the project credential cannot be used.
    }
  }

  if (ownerDirectAccess !== true) return null;

  const owner = ownerCoordinator(env);
  const ownerStored = await listGitHubConnections(owner, OWNER_CONNECTION_PROJECT_ID);
  if (ownerStored.length === 1) {
    try {
      const resolved = await providerFromConnection(owner, OWNER_CONNECTION_PROJECT_ID, ownerStored[0].accountId, env);
      if (resolved) return { ...resolved, source: 'owner_connection' };
    } catch {
      // Server token remains the last authenticated fallback.
    }
  }

  const token = serverGitHubToken(env);
  if (!token) return null;
  return {
    provider: createGitHubRepositoryProvider({ accessToken: token }),
    source: 'server_token',
    accountId: null
  };
}

export async function probeGitHubCommit({
  repository,
  commitSha = null,
  ref = null,
  authorized = null,
  publicProvider
} = {}) {
  const requestedRef = commitSha ?? ref ?? undefined;
  if (authorized?.provider) {
    if (typeof authorized.provider.confirmPublicRepository === 'function') {
      const confirmed = await authorized.provider.confirmPublicRepository({ repository });
      const snapshot = await authorized.provider.createSnapshot({
        repository: confirmed.repository,
        ...(requestedRef ? { ref: requestedRef } : {})
      });
      const resolved = snapshot?.manifest?.resolvedCommitSha ?? snapshot?.source?.resolvedCommitSha ?? commitSha;
      return { repository: confirmed.repository, commitSha: resolved, authenticated: true, source: authorized.source };
    }
  }
  const probe = await publicProvider.probePublicRepository({
    repository,
    ...(requestedRef ? { ref: requestedRef } : {})
  });
  return { repository: probe.repository, commitSha: probe.commitSha, authenticated: false, source: 'public' };
}
