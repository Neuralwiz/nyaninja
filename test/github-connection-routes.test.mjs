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
