import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectSecretVault } from '../src/runner/project-secret-vault.mjs';
import { createOpsAgentTools } from '../src/runner/ops-agent-tools.mjs';
import { TERMINAL_SESSION_WRAPPER } from '../src/runner/terminal-session.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

function memoryStorage() {
  const map = new Map();
  return {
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

function createMockCoordinator(encryptionKey) {
  const storage = memoryStorage();
  const vault = createProjectSecretVault({ storage, encryptionKey });
  return {
    vault,
    projectSecretVaultAvailable: async () => vault.available,
    listProjectSecrets: input => vault.list(input),
    getProjectSecret: input => vault.get(input),
    getProjectSecrets: input => vault.getMany(input),
    putProjectSecret: input => vault.put(input),
    deleteProjectSecret: input => vault.delete(input),
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
  };
}

const KEY = randomBytes(32).toString('base64');
const PROJECT_ID = '11111111111111111111111111111111';

test('secrets_list returns secret metadata only and never leaks values', async () => {
  const coordinator = createMockCoordinator(KEY);
  await coordinator.putProjectSecret({
    projectId: PROJECT_ID,
    name: 'CF_API_TOKEN',
    value: 'cf-api-token-very-secret-123456',
    description: 'CF token'
  });

  const tools = createOpsAgentTools({ coordinator, projectId: PROJECT_ID });
  const secretsList = tools.find(t => t.name === 'secrets_list');
  const result = await secretsList.execute({});

  assert.equal(result.status, 'ok');
  assert.equal(result.count, 1);
  assert.equal(result.secrets[0].name, 'CF_API_TOKEN');
  assert.doesNotMatch(JSON.stringify(result), /cf-api-token-very-secret-123456/);
});

test('ops_http injects vault headers below the model, blocks SSRF, and scrubs echoed secrets', async () => {
  const coordinator = createMockCoordinator(KEY);
  const clientSecret = 'csec-live-ultra-secret-value-9999';
  await coordinator.putProjectSecret({ projectId: PROJECT_ID, name: 'CF_ACCESS_CLIENT_ID', value: 'cid-abc.access', allowedHosts: ['nyaninja.cryptchat.chat'] });
  await coordinator.putProjectSecret({ projectId: PROJECT_ID, name: 'CF_ACCESS_CLIENT_SECRET', value: clientSecret, allowedHosts: ['nyaninja.cryptchat.chat'] });

  const fakeFetch = async (url, init) => {
    if (init.headers['CF-Access-Client-Secret'] === clientSecret) {
      return new Response('{"ok":true,"echo":"' + clientSecret + '"}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response('', {
      status: 302,
      headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }
    });
  };

  const tools = createOpsAgentTools({ coordinator, projectId: PROJECT_ID, fetchImpl: fakeFetch });
  const opsHttp = tools.find(t => t.name === 'ops_http');

  const unauth = await opsHttp.execute({ url: 'https://nyaninja.cryptchat.chat/health' });
  assert.equal(unauth.status, 302);
  assert.equal(unauth.redirected, true);
  assert.match(unauth.location, /cloudflareaccess\.com/);

  const auth = await opsHttp.execute({
    url: 'https://nyaninja.cryptchat.chat/health',
    secretHeaders: [
      { header: 'CF-Access-Client-Id', secretName: 'CF_ACCESS_CLIENT_ID' },
      { header: 'CF-Access-Client-Secret', secretName: 'CF_ACCESS_CLIENT_SECRET' }
    ]
  });
  assert.equal(auth.status, 200);
  assert.equal(auth.ok, true);
  assert.deepEqual(auth.usedSecrets, ['CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']);
  assert.ok(!auth.bodyExcerpt.includes(clientSecret), 'echoed secret must be scrubbed');
  assert.ok(auth.bodyExcerpt.includes('[REDACTED]'));

  await assert.rejects(() => opsHttp.execute({ url: 'http://nyaninja.cryptchat.chat/health' }), /OPS_HTTP_HTTPS_REQUIRED/);
  await assert.rejects(() => opsHttp.execute({ url: 'https://127.0.0.1/admin' }), /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/);
  await assert.rejects(() => opsHttp.execute({ url: 'https://169.254.169.254/latest/meta-data/' }), /OPS_HTTP_PRIVATE_HOST_FORBIDDEN/);
});

test('cloudflare_ops create_service_token stores client_secret straight to vault without returning it to the model', async () => {
  const coordinator = createMockCoordinator(KEY);
  const apiToken = 'cf-admin-token-secret-xyz987';
  const mintedSecret = 'cf-minted-client-secret-never-leak-777';
  await coordinator.putProjectSecret({ projectId: PROJECT_ID, name: 'CF_API_TOKEN', value: apiToken });
  await coordinator.putProjectSecret({ projectId: PROJECT_ID, name: 'CF_ACCOUNT_ID', value: 'acc_1234567890abcdef' });

  const fakeFetch = async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer ' + apiToken);
    return new Response(JSON.stringify({
      success: true,
      result: {
        id: 'tok_1234567890',
        name: 'nyaninja-coevolution',
        client_id: 'cid_123456.access',
        client_secret: mintedSecret,
        expires_at: '2027-12-22T00:00:00Z'
      }
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const tools = createOpsAgentTools({ coordinator, projectId: PROJECT_ID, fetchImpl: fakeFetch });
  const cfOps = tools.find(t => t.name === 'cloudflare_ops');

  const result = await cfOps.execute({
    action: 'create_service_token',
    name: 'nyaninja-coevolution',
    duration: '8760h'
  });

  assert.equal(result.ok, true);
  assert.equal(result.id, 'tok_1234567890');
  assert.equal(result.storedSecrets.clientId.name, 'CF_ACCESS_CLIENT_ID');
  assert.equal(result.storedSecrets.clientSecret.name, 'CF_ACCESS_CLIENT_SECRET');
  assert.ok(!JSON.stringify(result).includes(mintedSecret), 'client_secret must NEVER be returned to model');
  assert.ok(!JSON.stringify(result).includes(apiToken), 'CF_API_TOKEN must NEVER be returned to model');

  const storedSecret = await coordinator.getProjectSecret({ projectId: PROJECT_ID, name: 'CF_ACCESS_CLIENT_SECRET' });
  assert.equal(storedSecret.value, mintedSecret);
  const storedId = await coordinator.getProjectSecret({ projectId: PROJECT_ID, name: 'CF_ACCESS_CLIENT_ID' });
  assert.equal(storedId.value, 'cid_123456.access');
});

test('cloudflare_ops attach_service_auth_policy enforces additive-only guard and preserves existing OTP policies', async () => {
  const coordinator = createMockCoordinator(KEY);
  await coordinator.putProjectSecret({ projectId: PROJECT_ID, name: 'CF_API_TOKEN', value: 'cf-api-token-12345678' });
  await coordinator.putProjectSecret({ projectId: PROJECT_ID, name: 'CF_ACCOUNT_ID', value: 'acc_1234567890abcdef' });

  const policies = [
    {
      id: 'pol_otp_existing',
      name: 'Owner OTP Allow',
      decision: 'allow',
      precedence: 1,
      include: [{ email: { email: 'owner@example.com' } }]
    }
  ];
  const methods = [];

  const fakeFetch = async (url, init) => {
    methods.push(init.method);
    if (init.method === 'GET' && url.endsWith('/policies')) {
      return new Response(JSON.stringify({ success: true, result: policies }), { status: 200 });
    }
    if (init.method === 'POST' && url.endsWith('/policies')) {
      const body = JSON.parse(init.body);
      const created = { id: 'pol_service_auth_new', ...body };
      policies.push(created);
      return new Response(JSON.stringify({ success: true, result: created }), { status: 200 });
    }
    throw new Error('Unexpected HTTP method: ' + init.method);
  };

  const tools = createOpsAgentTools({ coordinator, projectId: PROJECT_ID, fetchImpl: fakeFetch });
  const cfOps = tools.find(t => t.name === 'cloudflare_ops');

  await assert.rejects(
    () => cfOps.execute({
      action: 'attach_service_auth_policy',
      appId: 'app_1234567890',
      serviceTokenId: 'tok_1234567890',
      policyName: 'Service Auth - test',
      precedence: 1
    }),
    /CLOUDFLARE_ACCESS_PRECEDENCE_CONFLICT/
  );

  const attached = await cfOps.execute({
    action: 'attach_service_auth_policy',
    appId: 'app_1234567890',
    serviceTokenId: 'tok_1234567890',
    policyName: 'Service Auth - test'
  });
  assert.equal(attached.ok, true);
  assert.equal(attached.alreadyAttached, false);
  assert.equal(attached.policy.decision, 'non_identity');
  assert.equal(attached.policy.precedence, 2);
  assert.equal(attached.preservedExistingPolicies, 1);
  assert.ok(!methods.includes('PUT') && !methods.includes('DELETE'), 'must never PUT or DELETE existing policies');
  assert.equal(policies[0].id, 'pol_otp_existing');

  const methodsBefore = methods.length;
  const second = await cfOps.execute({
    action: 'attach_service_auth_policy',
    appId: 'app_1234567890',
    serviceTokenId: 'tok_1234567890',
    policyName: 'Service Auth - test'
  });
  assert.equal(second.alreadyAttached, true);
  assert.deepEqual(methods.slice(methodsBefore), ['GET']);
});

test('TERMINAL_SESSION_WRAPPER excludes ephemeral injected secrets from persistent session env file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ny-term-secret-'));
  try {
    const out = execFileSync(
      'bash',
      ['-lc', TERMINAL_SESSION_WRAPPER, 'nyaninja', 'export NORMAL_VAR=keep_me; printf "HAS=%s" "${#MY_EPHEMERAL_SECRET}"', dir],
      {
        env: {
          ...process.env,
          NYANINJA_STATE: dir,
          MY_EPHEMERAL_SECRET: 'super-secret-ephemeral-12345',
          NYANINJA_EPHEMERAL_ENV_NAMES: 'MY_EPHEMERAL_SECRET'
        },
        encoding: 'utf8'
      }
    );
    assert.equal(out, 'HAS=28');
    const savedEnv = readFileSync(join(dir, 'session', 'env'), 'utf8');
    assert.ok(savedEnv.includes('NORMAL_VAR="keep_me"'));
    assert.ok(!savedEnv.includes('MY_EPHEMERAL_SECRET'), 'ephemeral secret name must not persist to $S/env');
    assert.ok(!savedEnv.includes('super-secret-ephemeral-12345'), 'ephemeral secret value must not persist to $S/env');
    assert.ok(!savedEnv.includes('NYANINJA_EPHEMERAL_ENV_NAMES'), 'ephemeral marker must not persist to $S/env');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ToolRegistry validates ops tools schemas and worker-api project secrets HTTP routes work end-to-end', async () => {
  const coordinator = createMockCoordinator(KEY);
  const registry = new ToolRegistry();
  for (const tool of createOpsAgentTools({ coordinator, projectId: PROJECT_ID })) {
    registry.register(tool);
  }
  assert.ok(registry.get('secrets_list'));
  assert.ok(registry.get('ops_http'));
  assert.ok(registry.get('cloudflare_ops'));

  const projectKey = 'b'.repeat(64);
  const stub = {
    ...coordinator,
    authorizeProjectAccess: async ({ projectKey: key }) => ({ authorized: key === projectKey, projectId: PROJECT_ID })
  };
  const env = {
    REPAIR_COORDINATOR: {
      getByName: () => stub
    }
  };
  const headers = { 'x-nyaninja-project-key': projectKey, 'content-type': 'application/json' };

  const putRes = await handleRepairControlRequest(
    new Request('https://nyaninja.cryptchat.chat/v1/projects/' + PROJECT_ID + '/secrets/CF_API_TOKEN', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ value: 'cf-route-secret-99999', description: 'Route token' })
    }),
    env
  );
  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.ok, true);
  assert.equal(putBody.secret.name, 'CF_API_TOKEN');
  assert.doesNotMatch(JSON.stringify(putBody), /cf-route-secret-99999/);

  const getRes = await handleRepairControlRequest(
    new Request('https://nyaninja.cryptchat.chat/v1/projects/' + PROJECT_ID + '/secrets', {
      method: 'GET',
      headers: { 'x-nyaninja-project-key': projectKey }
    }),
    env
  );
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.count, 1);
  assert.equal(getBody.secrets[0].name, 'CF_API_TOKEN');
  assert.doesNotMatch(JSON.stringify(getBody), /cf-route-secret-99999/);

  const delRes = await handleRepairControlRequest(
    new Request('https://nyaninja.cryptchat.chat/v1/projects/' + PROJECT_ID + '/secrets/CF_API_TOKEN', {
      method: 'DELETE',
      headers: { 'x-nyaninja-project-key': projectKey }
    }),
    env
  );
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).deleted, true);
});

test('project secret HTTP write failures keep the vault error code and mapped status', async () => {
  const coordinator = createMockCoordinator(KEY);
  const projectKey = 'b'.repeat(64);
  const stub = {
    ...coordinator,
    authorizeProjectAccess: async ({ projectKey: key }) => ({ authorized: key === projectKey, projectId: PROJECT_ID })
  };
  const env = { REPAIR_COORDINATOR: { getByName: () => stub } };
  const putRes = await handleRepairControlRequest(
    new Request('https://nyaninja.cryptchat.chat/v1/projects/' + PROJECT_ID + '/secrets/CF_API_TOKEN', {
      method: 'PUT',
      headers: { 'x-nyaninja-project-key': projectKey, 'content-type': 'application/json' },
      body: JSON.stringify({ value: '' })
    }),
    env
  );
  assert.equal(putRes.status, 400);
  assert.deepEqual(await putRes.json(), { ok: false, error: 'PROJECT_SECRET_VALUE_INVALID' });
});
