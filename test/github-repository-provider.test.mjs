import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createGitHubRepositoryProvider, exchangeGitHubUserCode, refreshGitHubUserToken } from '../src/runner/github-repository-provider.mjs';

function response(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}
function fixtureFetch(routes, seen = []) {
  return async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers });
    const path = new URL(url).pathname + new URL(url).search;
    const item = routes[path];
    if (!item) return response(404, { message: 'not found' });
    return typeof item === 'function' ? item(url, init) : response(200, item);
  };
}
const repo = 'Neuralwiz/NyaNinja';

test('GitHub provider lists only repositories granted through the user installations', async () => {
  const seen = [];
  const fetchImpl = fixtureFetch({
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main', private: true, permissions: { contents: 'read' } }
    ] }
  }, seen);
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl });
  const result = await provider.listAccessibleRepositories();
  assert.equal(result.length, 1);
  assert.equal(result[0].fullName, repo);
  assert.equal(result[0].permissions.contents, 'read');
  assert.equal(seen.every(item => item.headers.authorization === 'Bearer ghu_test_token_123456'), true);
});

test('GitHub snapshot pins ref to immutable commit and canonical tree manifest', async () => {
  const seen = [];
  const fetchImpl = fixtureFetch({
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/feature%2Frepair': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
    '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': { truncated: false, tree: [
      { path: 'src/app.ts', mode: '100644', type: 'blob', sha: 'c'.repeat(40), size: 120 },
      { path: 'package.json', mode: '100644', type: 'blob', sha: 'd'.repeat(40), size: 80 },
      { path: '.env.production', mode: '100644', type: 'blob', sha: 'e'.repeat(40), size: 40 },
      { path: 'src', mode: '040000', type: 'tree', sha: 'f'.repeat(40) }
    ] }
  }, seen);
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl });
  const result = await provider.createSnapshot({ repository: repo, ref: 'feature/repair' });
  assert.equal(result.source.resolvedCommitSha, 'a'.repeat(40));
  assert.equal(result.source.upstreamTreeSha, 'b'.repeat(40));
  assert.equal(result.manifest.status, 'ready_with_protected_exclusions');
  assert.deepEqual(result.manifest.files.map(file => file.path), ['package.json', 'src/app.ts']);
  assert.deepEqual(result.manifest.excludedPaths, ['.env.production']);
  assert.match(result.manifestSha256, /^[a-f0-9]{64}$/);
  assert.ok(seen.some(item => item.url.endsWith('/commits/feature%2Frepair')));
});

test('GitHub provider refuses repositories outside installation grants', async () => {
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      '/user/installations?per_page=100&page=1': { installations: [] }
    }) });
  await assert.rejects(provider.createSnapshot({ repository: repo }), /GITHUB_REPOSITORY_NOT_GRANTED/);
});

test('GitHub provider refuses truncated trees and symlink/special entries', async () => {
  const base = {
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } }
  };
  const truncated = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({ ...base, '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': { truncated: true, tree: [] } }) });
  await assert.rejects(truncated.createSnapshot({ repository: repo }), /GITHUB_REPOSITORY_TREE_TRUNCATED/);
  const symlink = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({ ...base, '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
      truncated: false, tree: [{ path: 'link', mode: '120000', type: 'blob', sha: 'c'.repeat(40), size: 3 }]
    } }) });
  const result = await symlink.createSnapshot({ repository: repo });
  assert.equal(result.manifest.complete, false);
  assert.deepEqual(result.manifest.unsupportedPaths, ['link']);
});

test('GitHub provider validates repository and ref input before making requests', async () => {
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl: async () => { throw new Error('should not fetch'); } });
  await assert.rejects(provider.createSnapshot({ repository: '../private' }), /GITHUB_REPOSITORY_NAME_INVALID/);
  await assert.rejects(provider.createSnapshot({ repository: repo, ref: 'bad\nref' }), /GITHUB_REPOSITORY_REF_INVALID/);
});

test('GitHub OAuth helpers exchange and rotate short-lived user tokens without exposing secrets', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return response(200, { access_token: 'ghu_access_secret', refresh_token: 'ghr_refresh_secret',
      token_type: 'bearer', expires_in: 28_800, scope: '' });
  };
  const exchanged = await exchangeGitHubUserCode({ code: 'oauth-code', clientId: 'client', clientSecret: 'secret',
    redirectUri: 'https://nyaninja.cryptchat.chat/api/connections/github/callback', fetchImpl });
  assert.equal(exchanged.accessToken, 'ghu_access_secret');
  assert.equal(exchanged.refreshToken, 'ghr_refresh_secret');
  assert.equal(calls[0].body.code, 'oauth-code');
  const refreshed = await refreshGitHubUserToken({ refreshToken: 'ghr_refresh_secret',
    clientId: 'client', clientSecret: 'secret', fetchImpl });
  assert.equal(refreshed.accessToken, 'ghu_access_secret');
  assert.equal(calls[1].body.grant_type, 'refresh_token');
});

test('GitHub provider maps revoked and rate-limited credentials to actionable errors', async () => {
  const unauthorized = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456',
    fetchImpl: async () => response(401, {}) });
  await assert.rejects(unauthorized.listAccessibleRepositories(), /GITHUB_TOKEN_REAUTH_REQUIRED/);
  const limited = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456',
    fetchImpl: async () => response(403, {}, { 'x-ratelimit-remaining': '0' }) });
  await assert.rejects(limited.listAccessibleRepositories(), /GITHUB_RATE_LIMITED/);
});

test('GitHub provider health-check verifies account identity and installed app visibility', async () => {
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      '/user': { id: 42, login: 'Neuralwiz' },
      '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }, { id: 8 }] }
    }) });
  assert.deepEqual(await provider.verifyConnection(), {
    accountId: '42', login: 'Neuralwiz', installationCount: 2
  });
});


function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function gitBlob(content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const sha = createHash('sha1').update('blob ' + bytes.byteLength + '\0').update(bytes).digest('hex');
  return { bytes, sha, sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') };
}
function materializationFixture(contents = ['{"name":"agent"}', 'export const ready = true;']) {
  const entries = [
    { path: 'package.json', ...gitBlob(contents[0]) },
    { path: 'src/app.ts', ...gitBlob(contents[1]) }
  ].map(file => ({ path: file.path, sha: file.sha, size: file.bytes.byteLength, mode: '100644', content: contents[file.path === 'package.json' ? 0 : 1], sha256: file.sha256, base64: file.base64 }));
  const manifest = {
    schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
    repository: 'Neuralwiz/NyaNinja', repositoryId: 42, requestedRef: 'main',
    resolvedCommitSha: 'a'.repeat(40), upstreamTreeSha: 'b'.repeat(40),
    defaultBranch: 'main', files: entries.map(({ path, sha, size, mode }) => ({ path, sha, size, mode })),
    fileCount: entries.length, totalBytes: entries.reduce((sum, file) => sum + file.size, 0),
    excludedPaths: [], unsupportedPaths: [], complete: true, status: 'ready'
  };
  const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
  const routes = {
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: 'Neuralwiz/NyaNinja', name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main', permissions: { contents: 'read' } }
    ] },
    '/repos/Neuralwiz/NyaNinja/commits/' + 'a'.repeat(40): { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } }
  };
  for (const file of entries) routes['/repos/Neuralwiz/NyaNinja/git/blobs/' + file.sha] = {
    sha: file.sha, size: file.size, encoding: 'base64', content: file.base64.match(/.{1,16}/g)?.join('\n') ?? ''
  };
  return { manifest, manifestSha256, entries, routes };
}


test('GitHub snapshot materialization fetches pinned blobs and verifies Git object hashes', async () => {
  const fixture = materializationFixture();
  const seen = [];
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl: fixtureFetch(fixture.routes, seen) });
  const result = await provider.materializeSnapshot({ manifest: fixture.manifest, manifestSha256: fixture.manifestSha256 });
  assert.equal(result.status, 'materialized');
  assert.equal(result.resolvedCommitSha, fixture.manifest.resolvedCommitSha);
  assert.equal(result.fileCount, 2);
  assert.equal(result.totalBytes, fixture.manifest.totalBytes);
  assert.deepEqual(result.files.map(file => file.path), ['package.json', 'src/app.ts']);
  assert.deepEqual(result.files.map(file => file.content), ['{"name":"agent"}', 'export const ready = true;']);
  assert.match(result.contentDigest, /^[a-f0-9]{64}$/);
  assert.equal(seen.filter(item => item.url.includes('/git/blobs/')).length, 2);
});

test('GitHub snapshot materialization rejects blob bytes that do not match the pinned Git SHA', async () => {
  const fixture = materializationFixture(['{"name":"agent"}', 'export const ready = true;']);
  const file = fixture.entries[0];
  fixture.routes['/repos/Neuralwiz/NyaNinja/git/blobs/' + file.sha] = {
    sha: file.sha, size: file.size, encoding: 'base64', content: Buffer.from('{"name":"other"}').toString('base64')
  };
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl: fixtureFetch(fixture.routes) });
  await assert.rejects(provider.materializeSnapshot({ manifest: fixture.manifest, manifestSha256: fixture.manifestSha256 }), /GITHUB_REPOSITORY_BLOB_HASH_MISMATCH/);
});

test('GitHub snapshot materialization refuses binary source files in the text-only repair profile', async () => {
  const binary = gitBlob(Buffer.from([0, 255, 1, 2]));
  const manifest = {
    schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
    repository: 'Neuralwiz/NyaNinja', repositoryId: 42, requestedRef: 'main',
    resolvedCommitSha: 'a'.repeat(40), upstreamTreeSha: 'b'.repeat(40), defaultBranch: 'main',
    files: [{ path: 'src/image.bin', sha: binary.sha, size: binary.bytes.length, mode: '100644' }],
    fileCount: 1, totalBytes: binary.bytes.length, excludedPaths: [], unsupportedPaths: [],
    complete: true, status: 'ready'
  };
  const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
  const routes = {
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: 'Neuralwiz/NyaNinja', name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main', permissions: { contents: 'read' } }
    ] },
    ['/repos/Neuralwiz/NyaNinja/commits/' + 'a'.repeat(40)]: { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
    ['/repos/Neuralwiz/NyaNinja/git/blobs/' + binary.sha]: { sha: binary.sha, size: binary.bytes.length, encoding: 'base64', content: binary.base64 }
  };
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl: fixtureFetch(routes) });
  await assert.rejects(provider.materializeSnapshot({ manifest, manifestSha256 }), /GITHUB_REPOSITORY_BINARY_FILE_UNSUPPORTED/);
});

test('GitHub snapshot materialization rejects a manifest whose stored digest does not match before network access', async () => {
  const fixture = materializationFixture();
  const seen = [];
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl: fixtureFetch(fixture.routes, seen) });
  await assert.rejects(provider.materializeSnapshot({ manifest: fixture.manifest, manifestSha256: 'f'.repeat(64) }), /GITHUB_REPOSITORY_MANIFEST_HASH_MISMATCH/);
  assert.equal(seen.length, 0);
});


test('GitHub snapshot materialization enforces file, total-size and path-collision limits before network access', async () => {
  let calls = 0;
  const provider = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: async () => { calls += 1; throw new Error('network should not be reached'); }
  });
  const oversized = {
    schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
    repository: 'Neuralwiz/NyaNinja', resolvedCommitSha: 'a'.repeat(40),
    upstreamTreeSha: 'b'.repeat(40), complete: true, fileCount: 1,
    files: [{ path: 'src/large.txt', sha: 'c'.repeat(40), size: 256 * 1024 + 1, mode: '100644' }]
  };
  const oversizedSha = createHash('sha256').update(canonicalJson(oversized)).digest('hex');
  await assert.rejects(provider.materializeSnapshot({ manifest: oversized, manifestSha256: oversizedSha }),
    /GITHUB_REPOSITORY_MATERIALIZATION_FILE_SIZE_LIMIT_EXCEEDED/);
  const collision = {
    ...oversized, fileCount: 2,
    files: [
      { path: 'src/Readme.ts', sha: 'd'.repeat(40), size: 1, mode: '100644' },
      { path: 'src/readme.ts', sha: 'e'.repeat(40), size: 1, mode: '100644' }
    ]
  };
  const collisionSha = createHash('sha256').update(canonicalJson(collision)).digest('hex');
  await assert.rejects(provider.materializeSnapshot({ manifest: collision, manifestSha256: collisionSha }),
    /GITHUB_REPOSITORY_PATH_COLLISION/);
  assert.equal(calls, 0);
});
