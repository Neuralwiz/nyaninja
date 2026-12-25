/**
 * Mint a repository-scoped GitHub App installation token.
 * The token stays inside the trusted Worker/DO boundary and is never given to
 * untrusted repository code, Laboratory processes, or model prompts.
 */
import { Buffer } from 'node:buffer';
import { createSign } from 'node:crypto';
import { GITHUB_API_USER_AGENT } from './github-repository-provider.mjs';

function fail(code) { throw new Error(code); }

function base64url(value) {
  return Buffer.from(value).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function createGitHubAppJwt({ appId, privateKey, now = () => Math.floor(Date.now() / 1000) } = {}) {
  if ((typeof appId !== 'string' && typeof appId !== 'number') || String(appId).length < 1) {
    fail('GITHUB_APP_ID_INVALID');
  }
  if (typeof privateKey !== 'string' || !privateKey.includes('PRIVATE KEY')) fail('GITHUB_APP_PRIVATE_KEY_INVALID');
  const issued = now();
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iat: issued - 30, exp: issued + 540, iss: String(appId) }));
  const signer = createSign('RSA-SHA256');
  signer.update(header + '.' + payload);
  signer.end();
  return header + '.' + payload + '.' + base64url(signer.sign(privateKey));
}

export async function mintGitHubInstallationToken({
  appId, privateKey, installationId, repository, fetchImpl = fetch, now
} = {}) {
  if (!Number.isSafeInteger(installationId) || installationId < 1) fail('GITHUB_INSTALLATION_INVALID');
  if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(repository)) {
    fail('GITHUB_REPOSITORY_INVALID');
  }
  const jwt = createGitHubAppJwt({ appId, privateKey, now });
  const response = await fetchImpl('https://api.github.com/app/installations/' + installationId + '/access_tokens', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + jwt,
      accept: 'application/vnd.github+json',
      'user-agent': GITHUB_API_USER_AGENT,
      'x-github-api-version': '2022-11-28'
    },
    body: JSON.stringify({ repositories: [repository.split('/')[1]] })
  });
  if (!response.ok) fail('GITHUB_INSTALLATION_TOKEN_REJECTED');
  const body = await response.json();
  if (typeof body?.token !== 'string' || body.token.length < 20) fail('GITHUB_INSTALLATION_TOKEN_INVALID');
  return Object.freeze({
    token: body.token,
    expiresAt: body.expires_at ?? null,
    repository,
    installationId
  });
}
