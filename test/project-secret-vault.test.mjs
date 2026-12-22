import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createProjectSecretVault } from '../src/runner/project-secret-vault.mjs';
import {
  buildSecretScrubList,
  redactWithSecrets,
  scrubSecretPayload,
  scrubSecretValues
} from '../src/core/secret-redaction.mjs';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : undefined; },
    async put(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { return map.delete(key); },
    async list({ prefix = '' } = {}) {
      const out = new Map();
      for (const [k, v] of map.entries()) {
        if (k.startsWith(prefix)) out.set(k, structuredClone(v));
      }
      return out;
    }
  };
}

const KEY = randomBytes(32).toString('base64');
const PROJECT_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PROJECT_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('project secret vault encrypts values at rest and exposes only metadata in put/list', async () => {
  const storage = memoryStorage();
  let tick = 1000;
  const vault = createProjectSecretVault({ storage, encryptionKey: KEY, now: () => ++tick });
  assert.equal(vault.available, true);

  const secretValue = 'cf-super-secret-token-value-987654321';
  const stored = await vault.put({
    projectId: PROJECT_A,
    name: 'CF_API_TOKEN',
    value: secretValue,
    description: 'Cloudflare API token',
    source: 'owner'
  });

  assert.equal(stored.stored, true);
  assert.equal(stored.name, 'CF_API_TOKEN');
  assert.equal(stored.value, undefined);
  assert.doesNotMatch(JSON.stringify(stored), new RegExp(secretValue));

  const rawRecords = [...storage.map.values()];
  assert.equal(rawRecords.length, 1);
  assert.doesNotMatch(JSON.stringify(rawRecords[0]), new RegExp(secretValue));

  const listed = await vault.list({ projectId: PROJECT_A });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'CF_API_TOKEN');
  assert.equal(listed[0].description, 'Cloudflare API token');
  assert.equal(listed[0].value, undefined);
  assert.doesNotMatch(JSON.stringify(listed), new RegExp(secretValue));

  const loaded = await vault.get({ projectId: PROJECT_A, name: 'CF_API_TOKEN' });
  assert.equal(loaded.value, secretValue);
  assert.equal(loaded.metadata.name, 'CF_API_TOKEN');

  assert.equal(await vault.get({ projectId: PROJECT_B, name: 'CF_API_TOKEN' }), null);
  assert.deepEqual(await vault.list({ projectId: PROJECT_B }), []);
});

test('project secret vault binds ciphertext AAD to projectId and name', async () => {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey: KEY });
  await vault.put({ projectId: PROJECT_A, name: 'SECRET_ONE', value: 'top-secret-alpha-12345' });

  const original = storage.map.get('nyaninja:secrets:v1:' + PROJECT_A + ':SECRET_ONE');
  storage.map.set('nyaninja:secrets:v1:' + PROJECT_A + ':SECRET_TWO', {
    ...structuredClone(original),
    name: 'SECRET_TWO'
  });
  await assert.rejects(
    () => vault.get({ projectId: PROJECT_A, name: 'SECRET_TWO' }),
    /PROJECT_SECRET_DECRYPTION_FAILED/
  );
});

test('project secret vault getMany resolves batches, rejects missing secrets, and deletes cleanly', async () => {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey: KEY });
  await vault.put({ projectId: PROJECT_A, name: 'CF_ACCESS_CLIENT_ID', value: 'cid-123456.access' });
  await vault.put({ projectId: PROJECT_A, name: 'CF_ACCESS_CLIENT_SECRET', value: 'csec-9876543210' });

  const batch = await vault.getMany({
    projectId: PROJECT_A,
    names: ['CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET', 'CF_ACCESS_CLIENT_ID']
  });
  assert.deepEqual(batch.env, {
    CF_ACCESS_CLIENT_ID: 'cid-123456.access',
    CF_ACCESS_CLIENT_SECRET: 'csec-9876543210'
  });
  assert.equal(batch.secretValues.length, 2);

  await assert.rejects(
    () => vault.getMany({ projectId: PROJECT_A, names: ['CF_ACCESS_CLIENT_ID', 'MISSING_KEY'] }),
    /PROJECT_SECRET_NOT_FOUND:MISSING_KEY/
  );

  const del = await vault.delete({ projectId: PROJECT_A, name: 'CF_ACCESS_CLIENT_SECRET' });
  assert.deepEqual(del, { deleted: true, name: 'CF_ACCESS_CLIENT_SECRET' });
  assert.equal(await vault.get({ projectId: PROJECT_A, name: 'CF_ACCESS_CLIENT_SECRET' }), null);
});

test('project secret vault refuses unavailable key and invalid names', async () => {
  const storage = memoryStorage();
  const vaultNoKey = createProjectSecretVault({ storage, encryptionKey: '' });
  assert.equal(vaultNoKey.available, false);
  await assert.rejects(
    () => vaultNoKey.put({ projectId: PROJECT_A, name: 'VALID_NAME', value: 'secret-val' }),
    /PROJECT_SECRET_VAULT_KEY_UNAVAILABLE/
  );

  const vault = createProjectSecretVault({ storage, encryptionKey: KEY });
  await assert.rejects(
    () => vault.put({ projectId: PROJECT_A, name: 'lowercase_bad', value: 'secret-val' }),
    /PROJECT_SECRET_IDENTITY_INVALID/
  );
});

test('deterministic secret scrubbing removes raw, URL-encoded, base64 and nested payload occurrences', () => {
  const raw = 's3cr3t+val/with=chars&more!';
  const urlEnc = encodeURIComponent(raw);
  const b64 = Buffer.from(raw, 'utf8').toString('base64');
  const b64url = Buffer.from(raw, 'utf8').toString('base64url');

  const needles = buildSecretScrubList([raw]);
  assert.ok(needles.includes(raw));
  assert.ok(needles.includes(urlEnc));
  assert.ok(needles.includes(b64));
  assert.ok(needles.includes(b64url));

  const text = 'raw=' + raw + ' url=' + urlEnc + ' b64=' + b64 + ' b64url=' + b64url + ' ok=hello';
  const scrubbed = scrubSecretValues(text, [raw]);
  assert.ok(!scrubbed.includes(raw));
  assert.ok(!scrubbed.includes(urlEnc));
  assert.ok(!scrubbed.includes(b64));
  assert.ok(!scrubbed.includes(b64url));
  assert.ok(scrubbed.includes('[REDACTED]'));
  assert.ok(scrubbed.includes('ok=hello'));

  const nested = scrubSecretPayload({
    stdout: 'leaked ' + raw,
    nested: [{ header: b64 }],
    err: new Error('failed with ' + urlEnc)
  }, [raw]);
  assert.equal(nested.stdout, 'leaked [REDACTED]');
  assert.equal(nested.nested[0].header, '[REDACTED]');
  assert.equal(nested.err.message, 'failed with [REDACTED]');

  const combined = redactWithSecrets('Bearer another-token ' + raw, [raw]);
  assert.ok(!combined.includes(raw));
  assert.ok(!combined.includes('another-token'));
});
