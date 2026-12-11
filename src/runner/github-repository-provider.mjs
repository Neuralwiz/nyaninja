import { createHash } from 'node:crypto';

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_REPOSITORIES = 500;
const MAX_TREE_ENTRIES = 12_000;
const MAX_FILES = 1_000;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_PATH_BYTES = 512;
const MAX_READ_FILE_BYTES = 2 * 1024 * 1024;
const MAX_RETURN_BYTES = 40 * 1024;
const MAX_RETURN_LINES = 400;

function fail(code) { throw new Error(code); }
function validRepository(value) {
  return typeof value === 'string' && REPOSITORY.test(value) &&
    !value.split('/').some(part => part === '.' || part === '..');
}
function validRef(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 &&
    !/[\u0000-\u001f\u007f]/.test(value);
}
function safePath(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_PATH_BYTES ||
      value.startsWith('/') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return false;
  const parts = value.split('/');
  return parts.every(part => part && part !== '.' && part !== '..' && part.length <= 255);
}
function isSensitivePath(path) {
  const name = path.split('/').at(-1).toLowerCase();
  return name === '.env' || name.startsWith('.env.') || name === '.npmrc' ||
    name === 'id_rsa' || name === 'id_ed25519' || name === 'credentials.json' ||
    name === 'service-account.json' || name === 'secrets.json' ||
    /\.(?:pem|key|p8|p12|pfx|keystore|jks|tfstate)$/i.test(name) ||
    /(^|\/)(?:secrets?|credentials?)(?:\/|$)/i.test(path);
}
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function createGitHubRepositoryProvider({ accessToken, fetchImpl = fetch } = {}) {
  if (typeof accessToken !== 'string' || accessToken.length < 8 || accessToken.length > 16_384 ||
      typeof fetchImpl !== 'function') throw new Error('GITHUB_PROVIDER_CONFIGURATION_INVALID');

  async function api(path) {
    const response = await fetchImpl(API + path, {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + accessToken,
        accept: 'application/vnd.github+json',
        'x-github-api-version': API_VERSION
      }
    });
    if (response.status === 401) fail('GITHUB_TOKEN_REAUTH_REQUIRED');
    if (response.status === 403) {
      if (response.headers.get('x-ratelimit-remaining') === '0') fail('GITHUB_RATE_LIMITED');
      fail('GITHUB_PERMISSION_DENIED');
    }
    if (response.status === 404) fail('GITHUB_RESOURCE_NOT_FOUND');
    if (!response.ok) fail('GITHUB_API_REQUEST_FAILED');
    try { return await response.json(); }
    catch { fail('GITHUB_API_RESPONSE_INVALID'); }
  }

  async function verifyConnection() {
    const profile = await api('/user');
    if (!Number.isSafeInteger(profile?.id) || profile.id < 1 ||
        typeof profile.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(profile.login)) {
      fail('GITHUB_PROFILE_RESPONSE_INVALID');
    }
    const result = await api('/user/installations?per_page=100&page=1');
    const installations = Array.isArray(result?.installations) ? result.installations : [];
    return { accountId: String(profile.id), login: profile.login, installationCount: installations.length };
  }
  async function listAccessibleRepositories() {
    const installations = [];
    for (let page = 1; page <= 5; page += 1) {
      const result = await api('/user/installations?per_page=100&page=' + page);
      const batch = Array.isArray(result?.installations) ? result.installations : [];
      installations.push(...batch);
      if (batch.length < 100) break;
    }
    const repositories = new Map();
    for (const installation of installations) {
      if (!Number.isSafeInteger(installation?.id) || installation.id < 1) continue;
      for (let page = 1; page <= 5; page += 1) {
        const result = await api('/user/installations/' + installation.id +
          '/repositories?per_page=100&page=' + page);
        const batch = Array.isArray(result?.repositories) ? result.repositories : [];
        for (const repo of batch) {
          if (!validRepository(repo?.full_name)) continue;
          repositories.set(repo.full_name.toLowerCase(), {
            id: repo.id, fullName: repo.full_name, name: repo.name,
            owner: repo.owner?.login ?? repo.full_name.split('/')[0],
            defaultBranch: repo.default_branch ?? 'main',
            private: repo.private === true,
            permissions: {
              contents: repo.permissions?.contents ?? null,
              metadata: repo.permissions?.metadata ?? null
            }
          });
          if (repositories.size > MAX_REPOSITORIES) fail('GITHUB_REPOSITORY_LIMIT_EXCEEDED');
        }
        if (batch.length < 100) break;
      }
    }
    return [...repositories.values()].sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async function readFile({ repository, ref, path, expectedSha, startLine, endLine } = {}) {
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    if (!validRef(ref)) fail('GITHUB_REPOSITORY_REF_INVALID');
    if (!safePath(path) || isSensitivePath(path)) fail('GITHUB_REPOSITORY_FILE_PATH_INVALID');
    if (!/^[a-f0-9]{40,64}$/i.test(expectedSha ?? '')) fail('GITHUB_REPOSITORY_FILE_EXPECTED_SHA_INVALID');
    if ((startLine === undefined) !== (endLine === undefined) ||
        (startLine !== undefined && (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
          startLine < 1 || endLine < startLine || endLine - startLine + 1 > MAX_RETURN_LINES))) {
      fail('GITHUB_REPOSITORY_FILE_RANGE_INVALID');
    }
    const [owner, name] = repository.split('/');
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const file = await api('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) +
      '/contents/' + encodedPath + '?ref=' + encodeURIComponent(ref));
    if (file?.type !== 'file' || file.encoding !== 'base64' ||
        !/^[a-f0-9]{40,64}$/i.test(file.sha ?? '') ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_READ_FILE_BYTES ||
        typeof file.content !== 'string') fail('GITHUB_REPOSITORY_FILE_RESPONSE_INVALID');
    if (file.sha.toLowerCase() !== expectedSha.toLowerCase()) fail('GITHUB_REPOSITORY_FILE_SOURCE_CHANGED');
    let bytes;
    try {
      const binary = atob(file.content.replace(/\\s/g, ''));
      bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    } catch { fail('GITHUB_REPOSITORY_FILE_ENCODING_INVALID'); }
    if (bytes.byteLength !== file.size) fail('GITHUB_REPOSITORY_FILE_SIZE_MISMATCH');
    const gitHeader = new TextEncoder().encode('blob ' + bytes.byteLength + '\\0');
    const gitBlob = new Uint8Array(gitHeader.byteLength + bytes.byteLength);
    gitBlob.set(gitHeader, 0);
    gitBlob.set(bytes, gitHeader.byteLength);
    const gitBlobSha = createHash('sha1').update(gitBlob).digest('hex');
    if (gitBlobSha !== file.sha.toLowerCase()) fail('GITHUB_REPOSITORY_FILE_BLOB_HASH_MISMATCH');
    let content;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { fail('GITHUB_REPOSITORY_FILE_NOT_UTF8'); }
    const lines = content.split('\\n');
    const selectedStart = startLine ?? 1;
    const selectedEnd = endLine ?? lines.length;
    if (startLine === undefined && bytes.byteLength > MAX_RETURN_BYTES) fail('GITHUB_REPOSITORY_FILE_RANGE_REQUIRED');
    if (selectedEnd > lines.length) fail('GITHUB_REPOSITORY_FILE_RANGE_INVALID');
    const selectedContent = lines.slice(selectedStart - 1, selectedEnd).join('\\n');
    if (new TextEncoder().encode(selectedContent).byteLength > MAX_RETURN_BYTES) fail('GITHUB_REPOSITORY_FILE_RANGE_TOO_LARGE');
    return Object.freeze({
      repository, ref, path, gitBlobSha, sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.byteLength, lineCount: lines.length, startLine: selectedStart, endLine: selectedEnd,
      complete: selectedStart === 1 && selectedEnd === lines.length, content: selectedContent
    });
  }

  async function createSnapshot({ repository, ref } = {}) {
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    if (ref !== undefined && !validRef(ref)) fail('GITHUB_REPOSITORY_REF_INVALID');
    const accessible = await listAccessibleRepositories();
    const grant = accessible.find(item => item.fullName.toLowerCase() === repository.toLowerCase());
    if (!grant) fail('GITHUB_REPOSITORY_NOT_GRANTED');

    const [owner, name] = grant.fullName.split('/');
    const base = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name);
    const metadata = await api(base);
    const requestedRef = ref ?? metadata.default_branch ?? grant.defaultBranch;
    const commit = await api(base + '/commits/' + encodeURIComponent(requestedRef));
    const commitSha = commit?.sha;
    const treeSha = commit?.commit?.tree?.sha;
    if (!/^[a-f0-9]{40,64}$/i.test(commitSha ?? '') || !/^[a-f0-9]{40,64}$/i.test(treeSha ?? '')) {
      fail('GITHUB_REPOSITORY_COMMIT_INVALID');
    }
    const tree = await api(base + '/git/trees/' + encodeURIComponent(treeSha) + '?recursive=1');
    if (tree?.truncated === true) fail('GITHUB_REPOSITORY_TREE_TRUNCATED');
    if (!Array.isArray(tree?.tree) || tree.tree.length > MAX_TREE_ENTRIES) fail('GITHUB_REPOSITORY_TREE_INVALID');

    const files = [];
    const excludedPaths = [];
    const unsupportedPaths = [];
    let totalBytes = 0;
    for (const entry of tree.tree) {
      if (entry?.type === 'tree') continue;
      if (entry?.type !== 'blob' || entry?.mode === '120000' || !safePath(entry?.path)) {
        unsupportedPaths.push(typeof entry?.path === 'string' ? entry.path.slice(0, MAX_PATH_BYTES) : '[unknown]');
        continue;
      }
      if (!/^[a-f0-9]{40,64}$/i.test(entry.sha ?? '') ||
          !Number.isSafeInteger(entry.size) || entry.size < 0) fail('GITHUB_REPOSITORY_TREE_ENTRY_INVALID');
      totalBytes += entry.size;
      if (totalBytes > MAX_TOTAL_BYTES) fail('GITHUB_REPOSITORY_SIZE_LIMIT_EXCEEDED');
      if (isSensitivePath(entry.path)) {
        excludedPaths.push(entry.path);
        continue;
      }
      files.push({ path: entry.path, sha: entry.sha, size: entry.size, mode: entry.mode ?? '100644' });
      if (files.length > MAX_FILES) fail('GITHUB_REPOSITORY_FILE_LIMIT_EXCEEDED');
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    excludedPaths.sort();
    unsupportedPaths.sort();
    const manifest = {
      schema: 'nyaninja/github-repository-manifest/v1',
      provider: 'github',
      repository: grant.fullName,
      repositoryId: grant.id,
      requestedRef,
      resolvedCommitSha: commitSha,
      upstreamTreeSha: treeSha,
      defaultBranch: metadata.default_branch ?? grant.defaultBranch,
      files,
      fileCount: files.length,
      totalBytes,
      excludedPaths,
      unsupportedPaths,
      complete: unsupportedPaths.length === 0,
      status: unsupportedPaths.length ? 'incomplete_unsupported_entries' :
        excludedPaths.length ? 'ready_with_protected_exclusions' : 'ready'
    };
    const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
    return Object.freeze({
      manifest,
      manifestSha256,
      source: Object.freeze({
        provider: 'github', repository: grant.fullName,
        requestedRef, resolvedCommitSha: commitSha, upstreamTreeSha: treeSha
      })
    });
  }

  return Object.freeze({ verifyConnection, listAccessibleRepositories, createSnapshot, readFile });
}

async function tokenRequest({ clientId, clientSecret, body, fetchImpl = fetch } = {}) {
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret ||
      typeof fetchImpl !== 'function') fail('GITHUB_OAUTH_NOT_CONFIGURED');
  const response = await fetchImpl('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...body })
  });
  if (!response.ok) fail('GITHUB_OAUTH_TOKEN_EXCHANGE_FAILED');
  let result;
  try { result = await response.json(); } catch { fail('GITHUB_OAUTH_RESPONSE_INVALID'); }
  if (result?.error || typeof result?.access_token !== 'string') fail('GITHUB_OAUTH_TOKEN_EXCHANGE_FAILED');
  return {
    accessToken: result.access_token,
    ...(typeof result.refresh_token === 'string' ? { refreshToken: result.refresh_token } : {}),
    tokenType: typeof result.token_type === 'string' ? result.token_type : 'bearer',
    expiresAt: Number.isSafeInteger(result.expires_in) ? Date.now() + result.expires_in * 1000 : undefined,
    scopes: typeof result.scope === 'string' ? result.scope.split(/[ ,]+/).filter(Boolean) : []
  };
}

export function exchangeGitHubUserCode({ code, clientId, clientSecret, redirectUri, fetchImpl = fetch } = {}) {
  if (typeof code !== 'string' || code.length < 1 || code.length > 1024 ||
      typeof redirectUri !== 'string' || !redirectUri.startsWith('https://')) {
    fail('GITHUB_OAUTH_CALLBACK_INVALID');
  }
  return tokenRequest({ clientId, clientSecret, body: { code, redirect_uri: redirectUri }, fetchImpl });
}

export function refreshGitHubUserToken({ refreshToken, clientId, clientSecret, fetchImpl = fetch } = {}) {
  if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 16_384) {
    fail('GITHUB_TOKEN_REAUTH_REQUIRED');
  }
  return tokenRequest({ clientId, clientSecret, body: {
    grant_type: 'refresh_token', refresh_token: refreshToken
  }, fetchImpl });
}
