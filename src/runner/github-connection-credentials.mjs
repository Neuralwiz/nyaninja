import { refreshGitHubUserToken } from './github-repository-provider.mjs';

export const GITHUB_ACCOUNT_ID = /^\d{1,20}$/;

export async function loadGitHubConnection(project, projectId, accountId, env) {
  if (!GITHUB_ACCOUNT_ID.test(accountId ?? '')) throw new Error('GITHUB_ACCOUNT_ID_INVALID');
  let loaded = await project.getProjectConnectionCredential({
    projectId, provider: 'github', accountId
  });
  if (!loaded) throw new Error('GITHUB_CONNECTION_NOT_FOUND');
  const expiresAt = loaded.credentials?.expiresAt;
  if (Number.isSafeInteger(expiresAt) && expiresAt <= Date.now() + 5 * 60 * 1000) {
    if (!loaded.credentials.refreshToken) throw new Error('GITHUB_TOKEN_REAUTH_REQUIRED');
    const refreshed = await refreshGitHubUserToken({
      refreshToken: loaded.credentials.refreshToken,
      clientId: env.GITHUB_APP_CLIENT_ID,
      clientSecret: env.GITHUB_APP_CLIENT_SECRET
    });
    await project.putProjectConnectionCredential({
      projectId, provider: 'github', accountId,
      credentials: {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? loaded.credentials.refreshToken,
        tokenType: refreshed.tokenType,
        ...(refreshed.expiresAt !== undefined ? { expiresAt: refreshed.expiresAt } : {})
      },
      scopes: refreshed.scopes.length ? refreshed.scopes : loaded.metadata.scopes,
      subject: loaded.metadata.subject
    });
    loaded = await project.getProjectConnectionCredential({ projectId, provider: 'github', accountId });
  }
  return loaded;
}
