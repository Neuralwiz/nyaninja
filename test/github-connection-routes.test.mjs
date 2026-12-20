import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const projectId = 'c'.repeat(32);
const projectKey = 'b'.repeat(64);

function githubEnv({ vaultAvailable = true, snapshots = [], githubConfigured = false } = {}) {
  const stub = {
    async authorizeProjectAccess({ projectKey: key }) {
      return { authorized: key === projectKey };
    },
    async projectConnectionVaultAvailable() { return vaultAvailable; },
    async listProjectConnections() { return []; },
    async listGitHubRepositorySnapshots({ limit }) {
      return snapshots.slice(0, limit);
    }
  };
  return {
    REPAIR_COORDINATOR: { getByName() { return stub; } },
    ...(githubConfigured ? {
      GITHUB_APP_CLIENT_ID: 'github-client-id',
      GITHUB_APP_CLIENT_SECRET: 'github-client-secret'
    } : {})
  };
}

function githubRequest(path, { method = 'GET' } = {}) {
  return new Request('https://nyaninja.cryptchat.chat' + path, {
    method,
    headers: {
      accept: 'application/json',
      'x-nyaninja-project-key': projectKey,
      ...(method === 'POST' ? { origin: 'https://nyaninja.cryptchat.chat' } : {})
    }
  });
}

test('GitHub connection listing fails closed when the project vault key is unavailable', async () => {
  const response = await handleRepairControlRequest(
    githubRequest(`/v1/projects/${projectId}/connections/github`),
    githubEnv({ vaultAvailable: false })
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: 'PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE' });
});

test('GitHub snapshot listing accepts the default limit and numeric query limits', async () => {
  const snapshots = [{ snapshotId: '12345678-1234-4234-8234-123456789abc', repository: 'Neuralwiz/nyaninja' }];
  const env = githubEnv({ snapshots });
  const defaultList = await handleRepairControlRequest(
    githubRequest(`/v1/projects/${projectId}/connections/github/snapshots`),
    env
  );
  assert.equal(defaultList.status, 200);
  assert.deepEqual(await defaultList.json(), { ok: true, snapshots });

  const limited = await handleRepairControlRequest(
    githubRequest(`/v1/projects/${projectId}/connections/github/snapshots?limit=20`),
    env
  );
  assert.equal(limited.status, 200);
  assert.deepEqual(await limited.json(), { ok: true, snapshots });

  const invalid = await handleRepairControlRequest(
    githubRequest(`/v1/projects/${projectId}/connections/github/snapshots?limit=99`),
    env
  );
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { ok: false, error: 'GITHUB_SNAPSHOT_LIST_INPUT_INVALID' });
});

test('GitHub authorize stays blocked until App client credentials are configured', async () => {
  const response = await handleRepairControlRequest(
    githubRequest(`/v1/projects/${projectId}/connections/github/authorize`, { method: 'POST' }),
    githubEnv()
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: 'GITHUB_OAUTH_NOT_CONFIGURED' });
});

test('GitHub OAuth callback sends User-Agent to GitHub API and stores verified credentials', async () => {
  const nonce = 'A'.repeat(43);
  const state = Buffer.from(JSON.stringify({ projectId, nonce })).toString('base64url');
  const stored = [];
  const stub = {
    async consumeGitHubOAuthState(input) {
      assert.deepEqual(input, { projectId, nonce });
      return { valid: true };
    },
    async putProjectConnectionCredential(input) {
      stored.push(input);
    }
  };
  const env = {
    REPAIR_COORDINATOR: { getByName() { return stub; } },
    GITHUB_APP_CLIENT_ID: 'github-client-id',
    GITHUB_APP_CLIENT_SECRET: 'github-client-secret'
  };
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const userAgent = headers.get('user-agent');
    seen.push({ url: String(url), userAgent });
    if (String(url) === 'https://github.com/login/oauth/access_token') {
      assert.ok(userAgent && userAgent.length > 0, 'token exchange must include User-Agent');
      return new Response(JSON.stringify({
        access_token: 'ghu_test_token_12345678',
        token_type: 'bearer',
        scope: ''
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url) === 'https://api.github.com/user') {
      if (!userAgent) return new Response('User-Agent required', { status: 403 });
      return new Response(JSON.stringify({ id: 4242, login: 'Neuralwiz' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  try {
    const response = await handleRepairControlRequest(
      new Request(`https://nyaninja.cryptchat.chat/api/connections/github/callback?code=oauth-code-123&state=${state}`),
      env
    );
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get('location'));
    assert.equal(location.pathname, '/connections.html');
    assert.equal(location.searchParams.get('github'), 'connected');
    assert.equal(location.searchParams.get('projectId'), projectId);
    assert.equal(location.searchParams.get('reason'), null);
    assert.equal(seen.length, 2);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].accountId, '4242');
    assert.equal(stored[0].subject, 'Neuralwiz');
    assert.equal(stored[0].credentials.accessToken, 'ghu_test_token_12345678');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
