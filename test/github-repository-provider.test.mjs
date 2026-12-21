import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createGitHubPublicRepositoryProvider, createGitHubRepositoryProvider, exchangeGitHubUserCode, refreshGitHubUserToken } from '../src/runner/github-repository-provider.mjs';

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


test('GitHub snapshot materialization verifies every Git blob before one durable workspace commit', async () => {
  const source = Buffer.from(('export default "' + 'n'.repeat(70) + '";\n').repeat(8), 'utf8');
  const blobSha = createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
  const seen = [];
  const fetchImpl = fixtureFetch({
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
    '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
      truncated: false, tree: [{ path: 'src/index.mjs', mode: '100644', type: 'blob', sha: blobSha, size: source.length }]
    },
    ['/repos/Neuralwiz/NyaNinja/git/blobs/' + blobSha]: {
      sha: blobSha, encoding: 'base64', size: source.length, content: source.toString('base64').replace(/(.{60})/g, '$1\n')
    }
  }, seen);
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl });
  const snapshot = await provider.createSnapshot({ repository: repo });
  let committed;
  const result = await provider.materializeSnapshot({
    snapshot,
    writeFiles: async payload => {
      committed = payload;
      return { committed: true, durable: true };
    }
  });
  assert.equal(result.status, 'materialized');
  assert.equal(result.fileCount, 1);
  assert.equal(committed.commitSha, 'a'.repeat(40));
  assert.equal(Buffer.from(committed.files[0].contentBase64, 'base64').toString('utf8'), source.toString('utf8'));
  assert.equal(committed.files[0].gitBlobSha, blobSha);
  assert.match(result.receiptSha256, /^[a-f0-9]{64}$/);
  assert.ok(seen.some(item => item.url.endsWith('/git/blobs/' + blobSha)));
});

test('GitHub snapshot materialization refuses altered blob bytes before workspace commit', async () => {
  const expected = Buffer.from('safe source\n', 'utf8');
  const blobSha = createHash('sha1').update('blob ' + expected.length + '\0').update(expected).digest('hex');
  const fetchImpl = fixtureFetch({
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
    '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
      truncated: false, tree: [{ path: 'src/index.mjs', mode: '100644', type: 'blob', sha: blobSha, size: expected.length }]
    },
    ['/repos/Neuralwiz/NyaNinja/git/blobs/' + blobSha]: {
      sha: blobSha, encoding: 'base64', size: expected.length,
      content: Buffer.from('tampered source\n', 'utf8').toString('base64')
    }
  });
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl });
  const snapshot = await provider.createSnapshot({ repository: repo });
  let writerCalled = false;
  await assert.rejects(provider.materializeSnapshot({
    snapshot,
    writeFiles: async () => { writerCalled = true; return { committed: true, durable: true }; }
  }), /GITHUB_SNAPSHOT_BLOB_RESPONSE_INVALID|GITHUB_SNAPSHOT_BLOB_SIZE_OR_ENCODING_MISMATCH|GITHUB_SNAPSHOT_BLOB_DIGEST_MISMATCH/);
  assert.equal(writerCalled, false);
});


test('GitHub provider reads only a file bound to the exact verified snapshot manifest', async () => {
  const source = Buffer.from('export const answer = 42;\n', 'utf8');
  const sha = createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
  const seen = [];
  const provider = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
      '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
        { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
      ] },
      '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
      '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
      '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [
          { path: 'src/answer.mjs', mode: '100644', type: 'blob', sha, size: source.length },
          { path: '.env', mode: '100644', type: 'blob', sha: 'c'.repeat(40), size: 12 }
        ]
      },
      ['/repos/Neuralwiz/NyaNinja/git/blobs/' + sha]: {
        sha, encoding: 'base64', size: source.length, content: source.toString('base64')
      }
    }, seen)
  });
  const snapshot = await provider.createSnapshot({ repository: repo });
  const result = await provider.readSnapshotFile({ snapshot, path: 'src/answer.mjs' });
  assert.equal(result.verified, true);
  assert.equal(result.content, source.toString('utf8'));
  assert.equal(result.sha, sha);
  assert.equal(result.commitSha, 'a'.repeat(40));
  await assert.rejects(provider.readSnapshotFile({ snapshot, path: '.env' }), /GITHUB_REPOSITORY_FILE_PATH_DENIED/);
  await assert.rejects(provider.readSnapshotFile({ snapshot, path: 'src/not-in-manifest.mjs' }), /GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT/);
  assert.equal(seen.filter(item => item.url.endsWith('/git/blobs/' + sha)).length, 1);
});

test('GitHub provider accepts blob base64 wrapped the way the live API returns it', async () => {
  const source = Buffer.from(('export const line = "' + 'x'.repeat(80) + '";\n').repeat(40), 'utf8');
  const sha = createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
  const wrapped = source.toString('base64').replace(/(.{60})/g, '$1\n');
  assert.ok(wrapped.includes('\n'));
  const provider = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
      '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
        { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
      ] },
      '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
      '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
      '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [{ path: 'src/answer.mjs', mode: '100644', type: 'blob', sha, size: source.length }]
      },
      ['/repos/Neuralwiz/NyaNinja/git/blobs/' + sha]: {
        sha, encoding: 'base64', size: source.length, content: wrapped
      }
    })
  });
  const snapshot = await provider.createSnapshot({ repository: repo });
  const result = await provider.readSnapshotFile({ snapshot, path: 'src/answer.mjs' });
  assert.equal(result.verified, true);
  assert.equal(result.content, source.toString('utf8'));
});

test('GitHub provider rejects tampered and non-UTF-8 blobs from pinned snapshots', async () => {
  const expected = Buffer.from('safe source\n', 'utf8');
  const expectedSha = createHash('sha1').update('blob ' + expected.length + '\0').update(expected).digest('hex');
  const base = {
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } }
  };
  const altered = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      ...base,
      '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [{ path: 'src/app.mjs', mode: '100644', type: 'blob', sha: expectedSha, size: expected.length }]
      },
      ['/repos/Neuralwiz/NyaNinja/git/blobs/' + expectedSha]: {
        sha: expectedSha, encoding: 'base64', size: expected.length,
        content: Buffer.from('bad! source\n', 'utf8').toString('base64')
      }
    })
  });
  const alteredSnapshot = await altered.createSnapshot({ repository: repo });
  await assert.rejects(altered.readSnapshotFile({ snapshot: alteredSnapshot, path: 'src/app.mjs' }),
    /GITHUB_REPOSITORY_FILE_CONTENT_MISMATCH/);

  const binary = Buffer.from([0xff, 0xfe, 0xfd]);
  const binarySha = createHash('sha1').update('blob ' + binary.length + '\0').update(binary).digest('hex');
  const nonUtf8 = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      ...base,
      '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [{ path: 'src/binary.dat', mode: '100644', type: 'blob', sha: binarySha, size: binary.length }]
      },
      ['/repos/Neuralwiz/NyaNinja/git/blobs/' + binarySha]: {
        sha: binarySha, encoding: 'base64', size: binary.length, content: binary.toString('base64')
      }
    })
  });
  const binarySnapshot = await nonUtf8.createSnapshot({ repository: repo });
  await assert.rejects(nonUtf8.readSnapshotFile({ snapshot: binarySnapshot, path: 'src/binary.dat' }),
    /GITHUB_REPOSITORY_FILE_NOT_UTF8/);
});



test('GitHub snapshot materialization blocks workspace-incompatible manifests before fetching blobs', async () => {
  const base = {
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } }
  };
  const tooLarge = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      ...base,
      '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [{ path: 'src/large.mjs', mode: '100644', type: 'blob', sha: 'c'.repeat(40), size: 256 * 1024 + 1 }]
      }
    })
  });
  const oversizedSnapshot = await tooLarge.createSnapshot({ repository: repo });
  let writerCalled = false;
  await assert.rejects(tooLarge.materializeSnapshot({
    snapshot: oversizedSnapshot,
    writeFiles: async () => { writerCalled = true; return { committed: true, durable: true }; }
  }), /GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED/);
  assert.equal(writerCalled, false);

  const collision = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      ...base,
      '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [
          { path: 'src/App.mjs', mode: '100644', type: 'blob', sha: 'c'.repeat(40), size: 1 },
          { path: 'src/app.mjs', mode: '100644', type: 'blob', sha: 'd'.repeat(40), size: 1 }
        ]
      }
    })
  });
  const collisionSnapshot = await collision.createSnapshot({ repository: repo });
  await assert.rejects(collision.materializeSnapshot({
    snapshot: collisionSnapshot,
    writeFiles: async () => { writerCalled = true; return { committed: true, durable: true }; }
  }), /GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED/);
  assert.equal(writerCalled, false);
});

test('GitHub snapshot materialization rejects binary and non-UTF-8 blobs before workspace commit', async () => {
  const binary = Buffer.from([0xff, 0xfe, 0xfd]);
  const sha = createHash('sha1').update('blob ' + binary.length + '\0').update(binary).digest('hex');
  const fetchImpl = fixtureFetch({
    '/user/installations?per_page=100&page=1': { installations: [{ id: 7 }] },
    '/user/installations/7/repositories?per_page=100&page=1': { repositories: [
      { id: 42, full_name: repo, name: 'NyaNinja', owner: { login: 'Neuralwiz' }, default_branch: 'main' }
    ] },
    '/repos/Neuralwiz/NyaNinja': { id: 42, default_branch: 'main' },
    '/repos/Neuralwiz/NyaNinja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
    '/repos/Neuralwiz/NyaNinja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
      truncated: false, tree: [{ path: 'assets/binary.dat', mode: '100644', type: 'blob', sha, size: binary.length }]
    },
    ['/repos/Neuralwiz/NyaNinja/git/blobs/' + sha]: {
      sha, encoding: 'base64', size: binary.length, content: binary.toString('base64')
    }
  });
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_123456', fetchImpl });
  const snapshot = await provider.createSnapshot({ repository: repo });
  let writerCalled = false;
  await assert.rejects(provider.materializeSnapshot({
    snapshot,
    writeFiles: async () => { writerCalled = true; return { committed: true, durable: true }; }
  }), /GITHUB_SNAPSHOT_FILE_NOT_UTF8/);
  assert.equal(writerCalled, false);
});

test('GitHub provider and OAuth helpers send a User-Agent header on every GitHub request', async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const userAgent = headers.get('user-agent');
    seen.push({ url: String(url), userAgent });
    if (!userAgent) return new Response('User-Agent required', { status: 403 });
    if (String(url).endsWith('/user')) {
      return new Response(JSON.stringify({ id: 7, login: 'Neuralwiz' }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
    if (String(url).includes('/user/installations')) {
      return new Response(JSON.stringify({ installations: [] }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
    if (String(url) === 'https://github.com/login/oauth/access_token') {
      return new Response(JSON.stringify({ access_token: 'ghu_test_token_999999', token_type: 'bearer' }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const provider = createGitHubRepositoryProvider({ accessToken: 'ghu_test_token_12345678', fetchImpl });
  const identity = await provider.verifyConnection();
  assert.equal(identity.login, 'Neuralwiz');
  const exchanged = await exchangeGitHubUserCode({
    code: 'abc123',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'https://nyaninja.cryptchat.chat/api/connections/github/callback',
    fetchImpl
  });
  assert.equal(exchanged.accessToken, 'ghu_test_token_999999');
  assert.equal(seen.length, 3);
  for (const call of seen) {
    assert.ok(call.userAgent && call.userAgent.startsWith('NyaNinja-Studio/'), 'missing User-Agent for ' + call.url);
  }
});

test('public GitHub inspection reads a confirmed-public repository without sending a token', async () => {
  const source = Buffer.from('export const answer = 42;\n', 'utf8');
  const sha = createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
  const seen = [];
  const provider = createGitHubPublicRepositoryProvider({
    fetchImpl: fixtureFetch({
      '/repos/Neuralwiz/nyaninja': { id: 42, full_name: 'Neuralwiz/nyaninja', default_branch: 'main', private: false, visibility: 'public' },
      '/repos/Neuralwiz/nyaninja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
      '/repos/Neuralwiz/nyaninja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [
          { path: 'src/answer.mjs', mode: '100644', type: 'blob', sha, size: source.length },
          { path: '.env', mode: '100644', type: 'blob', sha: 'c'.repeat(40), size: 12 }
        ]
      },
      ['/repos/Neuralwiz/nyaninja/git/blobs/' + sha]: {
        sha, encoding: 'base64', size: source.length, content: source.toString('base64')
      }
    }, seen)
  });
  const probe = await provider.probePublicRepository({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(probe.commitSha, 'a'.repeat(40));
  assert.equal(probe.private, false);
  const snapshot = await provider.createSnapshot({ repository: 'Neuralwiz/nyaninja' });
  const result = await provider.readSnapshotFile({ snapshot, path: 'src/answer.mjs' });
  assert.equal(result.content, source.toString('utf8'));
  assert.equal(result.commitSha, 'a'.repeat(40));
  assert.equal(seen.every(item => item.headers.authorization === undefined), true);
  await assert.rejects(provider.readSnapshotFile({ snapshot, path: '.env' }), /GITHUB_REPOSITORY_FILE_PATH_DENIED/);
});

test('authenticated GitHub identity can confirm a public repository without listing grants', async () => {
  const seen = [];
  const provider = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      '/repos/Neuralwiz/nyaninja': { id: 42, full_name: 'Neuralwiz/nyaninja', private: false, visibility: 'public' }
    }, seen)
  });
  const confirmed = await provider.confirmPublicRepository({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(confirmed.private, false);
  assert.equal(seen[0].headers.authorization, 'Bearer ghu_test_token_123456');
  const hidden = createGitHubRepositoryProvider({
    accessToken: 'ghu_test_token_123456',
    fetchImpl: fixtureFetch({
      '/repos/Neuralwiz/secret': { id: 9, full_name: 'Neuralwiz/secret', private: true, visibility: 'private' }
    })
  });
  await assert.rejects(hidden.confirmPublicRepository({ repository: 'Neuralwiz/secret' }), /GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE/);
});

test('public GitHub inspection fails closed for private or missing repositories', async () => {
  const missing = createGitHubPublicRepositoryProvider({ fetchImpl: fixtureFetch({}) });
  await assert.rejects(missing.createSnapshot({ repository: 'Neuralwiz/nyaninja' }), /GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE/);
  const hidden = createGitHubPublicRepositoryProvider({
    fetchImpl: fixtureFetch({
      '/repos/Neuralwiz/secret': { id: 9, full_name: 'Neuralwiz/secret', default_branch: 'main', private: true, visibility: 'private' }
    })
  });
  await assert.rejects(hidden.createSnapshot({ repository: 'Neuralwiz/secret' }), /GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE/);
  assert.throws(() => createGitHubRepositoryProvider({ publicAccess: true, accessToken: 'ghu_should_not_be_accepted' }),
    /GITHUB_PROVIDER_CONFIGURATION_INVALID/);
});

test('source inspection can read a listed file larger than the workspace import limit', async () => {
  const source = Buffer.alloc(256 * 1024 + 32, 97);
  const sha = createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
  const provider = createGitHubPublicRepositoryProvider({
    fetchImpl: fixtureFetch({
      '/repos/Neuralwiz/nyaninja': { id: 42, full_name: 'Neuralwiz/nyaninja', default_branch: 'main', private: false },
      '/repos/Neuralwiz/nyaninja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
      '/repos/Neuralwiz/nyaninja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree: [{ path: 'src/runner/worker-api.mjs', mode: '100644', type: 'blob', sha, size: source.length }]
      },
      ['/repos/Neuralwiz/nyaninja/git/blobs/' + sha]: {
        sha, encoding: 'base64', size: source.length, content: source.toString('base64')
      }
    })
  });
  const snapshot = await provider.createSnapshot({ repository: 'Neuralwiz/nyaninja' });
  const result = await provider.readSnapshotFile({ snapshot, path: 'src/runner/worker-api.mjs' });
  assert.equal(result.size, source.length);
  assert.equal(result.verified, true);
});

test('public inspect index can list a repository that exceeds the workspace import file limit', async () => {
  const source = Buffer.from('export const answer = 42;\n', 'utf8');
  const sha = createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
  const tree = Array.from({ length: 1001 }, (_, index) => ({
    path: 'src/file-' + String(index).padStart(4, '0') + '.mjs',
    mode: '100644', type: 'blob', sha, size: source.length
  }));
  tree[0] = { path: 'src/answer.mjs', mode: '100644', type: 'blob', sha, size: source.length };
  const provider = createGitHubPublicRepositoryProvider({
    fetchImpl: fixtureFetch({
      '/repos/Neuralwiz/nyaninja': { id: 42, full_name: 'Neuralwiz/nyaninja', default_branch: 'main', private: false },
      '/repos/Neuralwiz/nyaninja/commits/main': { sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } },
      '/repos/Neuralwiz/nyaninja/git/trees/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?recursive=1': {
        truncated: false, tree
      },
      ['/repos/Neuralwiz/nyaninja/git/blobs/' + sha]: {
        sha, encoding: 'base64', size: source.length, content: source.toString('base64')
      }
    })
  });
  await assert.rejects(provider.createSnapshot({ repository: 'Neuralwiz/nyaninja' }), /GITHUB_REPOSITORY_FILE_LIMIT_EXCEEDED/);
  const index = await provider.createInspectIndex({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(index.inspect, true);
  assert.equal(index.manifest.fileCount, 1001);
  const result = await provider.readSnapshotFile({ snapshot: index, path: 'src/answer.mjs' });
  assert.equal(result.content, source.toString('utf8'));
});
