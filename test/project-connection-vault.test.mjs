import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createProjectConnectionVault } from '../src/runner/project-connection-vault.mjs';

function storageAdapter() {
  const values = new Map();
  return {
    async get(key) { return structuredClone(values.get(key) ?? null); },
    async put(key, value) { values.set(key, structuredClone(value)); },
    async delete(key) { return values.delete(key); },
    async list({ prefix = '' } = {}) {
      return new Map([...values.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)]));
    },
    values
  };
}
const projectId = 'a'.repeat(32);
const encryptionKey = Buffer.alloc(32, 7).toString('base64');

test('project connection vault encrypts credentials and exposes only metadata in list', async () => {
  const storage = storageAdapter();
  const vault = createProjectConnectionVault({ storage, encryptionKey, now: () => 1000 });
  const result = await vault.put({
    projectId, provider: 'github', accountId: 'installation-42',
    credentials: { accessToken: 'ghs_super_secret', refreshToken: 'refresh_secret', expiresAt: 5000 },
    scopes: ['contents:read', 'metadata:read'], subject: 'Neuralwiz'
  });
  assert.equal(result.connected, true);
  const [stored] = storage.values.values();
  assert.equal(JSON.stringify(stored).includes('ghs_super_secret'), false);
  assert.equal(JSON.stringify(stored).includes('refresh_secret'), false);
  assert.deepEqual((await vault.list({ projectId }))[0], {
    provider: 'github', accountId: 'installation-42', subject: 'Neuralwiz',
    scopes: ['contents:read', 'metadata:read'], expiresAt: 5000, updatedAt: 1000
  });
  const loaded = await vault.get({ projectId, provider: 'github', accountId: 'installation-42' });
  assert.equal(loaded.credentials.accessToken, 'ghs_super_secret');
  assert.equal(loaded.credentials.refreshToken, 'refresh_secret');
});

test('project connection vault binds ciphertext to project, provider and account identity', async () => {
  const storage = storageAdapter();
  const vault = createProjectConnectionVault({ storage, encryptionKey });
  await vault.put({ projectId, provider: 'github', accountId: 'installation-42', credentials: { accessToken: 'secret' } });
  const [recordKey, stored] = [...storage.values.entries()][0];
  const cloudflareKey = recordKey.replace(':github:', ':cloudflare:');
  storage.values.set(cloudflareKey, { ...stored, provider: 'cloudflare' });
  await assert.rejects(
    vault.get({ projectId, provider: 'cloudflare', accountId: 'installation-42' }),
    /PROJECT_CONNECTION_DECRYPTION_FAILED/
  );
  const otherProject = 'b'.repeat(32);
  storage.values.set(recordKey.replace(projectId, otherProject), { ...stored, projectId: otherProject });
  await assert.rejects(
    vault.get({ projectId: otherProject, provider: 'github', accountId: 'installation-42' }),
    /PROJECT_CONNECTION_DECRYPTION_FAILED/
  );
});

test('project connection vault refuses missing keys and malformed credential metadata', async () => {
  const storage = storageAdapter();
  const unavailable = createProjectConnectionVault({ storage });
  assert.equal(unavailable.available, false);
  await assert.rejects(
    unavailable.put({ projectId, provider: 'github', accountId: 'one', credentials: { accessToken: 'secret' } }),
    /PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE/
  );
  const vault = createProjectConnectionVault({ storage, encryptionKey });
  await assert.rejects(
    vault.put({ projectId, provider: 'github', accountId: 'one', credentials: { accessToken: '' } }),
    /PROJECT_CONNECTION_CREDENTIALS_INVALID/
  );
  await assert.rejects(
    vault.put({ projectId, provider: 'github', accountId: 'one', credentials: { accessToken: 'secret' }, scopes: [''] }),
    /PROJECT_CONNECTION_SCOPES_INVALID/
  );
});

test('project connection vault revokes credentials and keeps project records isolated', async () => {
  const storage = storageAdapter();
  const vault = createProjectConnectionVault({ storage, encryptionKey });
  await vault.put({ projectId, provider: 'cloudflare', accountId: 'account-1', credentials: { accessToken: 'secret' } });
  assert.deepEqual(await vault.revoke({ projectId, provider: 'cloudflare', accountId: 'account-1' }), {
    revoked: true, provider: 'cloudflare', accountId: 'account-1'
  });
  assert.equal(await vault.get({ projectId, provider: 'cloudflare', accountId: 'account-1' }), null);
  assert.deepEqual(await vault.revoke({ projectId, provider: 'cloudflare', accountId: 'account-1' }), { revoked: false });
});
