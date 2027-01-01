import { createOAuthMcpHandler } from '../src/runner/mcp-oauth-handler.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';

const projectId = 'c'.repeat(32);
const projectKey = 'b'.repeat(64);
const executionNamespaceId = 'exec-' + 'd'.repeat(64);

function memoryStorage() {
  const values = new Map();
  return { kv: { get: key => values.get(key), put: (key, value) => values.set(key, structuredClone(value)) }, transactionSync: fn => fn() };
}

function runtimeEnv() {
  const store = createDelegatedAgentGrantStore({ storage: memoryStorage() });
  const stub = {
    async authorizeProjectAccess({ projectKey: key }) { return { authorized: key === projectKey }; },
    mintDelegatedAgentGrant(input) { return store.mint(input); },
    authorizeDelegatedAgentGrant(input) { return store.authorize(input); },
    recordDelegatedAgentGrantSpend(input) { return store.recordSpend(input); },
    revokeDelegatedAgentGrant(input) { return store.revoke(input); },
    listDelegatedAgentGrants(input) { return store.list(input); },
    getProjectExecutionNamespaceId() { return executionNamespaceId; },
    async getMission() { return { projectId, missionId: 'grant-mission', state: 'accepted' }; },
    async listMissionEvents() { return []; },
    async listJournalEntries() { return []; },
    async listWorkspaceFiles() { return []; }
  };
  return {
    store,
    env: {
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      XAI_API_KEY: 'xai-test-secret',
      REPAIR_COORDINATOR: { getByName() { return stub; } }
    }
  };
}

async function parsed(response) {
  return { status: response.status, body: await response.json() };
}

test('owner can mint a scoped grant and the grant cannot mint another grant', async () => {
  const { env } = runtimeEnv();
  const denied = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/agent-grants',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ budgetUsd: 0.2, ttlMs: 60_000 }) }
  ), env));
  assert.equal(denied.status, 401);

  const minted = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/agent-grants',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': projectKey },
      body: JSON.stringify({ scopes: ['chat', 'mission.read', 'credits.read'], budgetUsd: 0.2, ttlMs: 60_000 })
    }
  ), env));
  assert.equal(minted.status, 200);
  assert.match(minted.body.grant.token, /^[a-f0-9]{64}$/);

  const nested = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/agent-grants',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': minted.body.grant.token },
      body: JSON.stringify({ budgetUsd: 0.1, ttlMs: 60_000 })
    }
  ), env));
  assert.equal(nested.status, 401);
});

test('delegated credits expose grant budget and hide owner account credits', async () => {
  const { env, store } = runtimeEnv();
  const minted = store.mint({ projectId, scopes: ['credits.read'], budgetUsd: 0.2, ttlMs: 60_000 });
  const credits = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/api/credits?projectId=' + projectId,
    { headers: { 'x-nyaninja-agent-grant': minted.token } }
  ), env));
  assert.equal(credits.status, 200);
  assert.equal(credits.body.source, 'delegated_agent_grant');
  assert.equal(credits.body.remainingUsd, 0.2);
  assert.equal(credits.body.spentTodayUsd, undefined);
});

test('revoked grants cannot read replay or start chat', async () => {
  const { env, store } = runtimeEnv();
  const minted = store.mint({ projectId, scopes: ['chat', 'mission.read'], budgetUsd: 0.2, ttlMs: 60_000 });
  store.revoke({ projectId, grantId: minted.grantId });
  const replay = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/grant-mission/replay',
    { headers: { 'x-nyaninja-agent-grant': minted.token } }
  ), env));
  assert.equal(replay.status, 403);
  assert.equal(replay.body.error, 'DELEGATED_AGENT_GRANT_REVOKED');

  const chat = await parsed(await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': minted.token },
    body: JSON.stringify({
      message: 'inspect health', projectId, missionId: 'grant-mission-0001', clientMessageId: 'grantclientmessage01'
    })
  }), env));
  assert.equal(chat.status, 403);
  assert.equal(chat.body.error, 'DELEGATED_AGENT_GRANT_REVOKED');
});

test('MCP tool calls fail closed without a grant or owner key', async () => {
  const { env } = runtimeEnv();
  const listed = await parsed(await handleRepairControlRequest(new Request('https://repair.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  }), env));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.result.tools.some(tool => tool.name === 'nyaninja.chat'), true);

  const denied = await parsed(await handleRepairControlRequest(new Request('https://repair.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'nyaninja.credits', arguments: { projectId } }
    })
  }), env));
  assert.equal(denied.body.error.message, 'PROJECT_ACCESS_KEY_REQUIRED');
});

test('only the owner key may lower a durable mission cost cap', async () => {
  const { env, store } = runtimeEnv();
  const stub = env.REPAIR_COORDINATOR.getByName();
  const caps = [];
  stub.capMissionModelCostBudget = async input => { caps.push(input); return { budgetMicroUsd: input.capMicroUsd + 1 }; };
  const minted = store.mint({ projectId, scopes: ['chat'], budgetUsd: 0.2, ttlMs: 60_000 });
  const send = headers => handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.140', ...headers },
    body: JSON.stringify({ message: 'inspect health', projectId, missionId: 'grant-mission-0001', clientMessageId: 'grantclientmessage02', maxMissionCostUsd: 0.01 })
  }), env).then(parsed);
  const delegated = await send({ 'x-nyaninja-agent-grant': minted.token });
  assert.equal(delegated.status, 403);
  assert.equal(delegated.body.error, 'CHAT_MISSION_COST_CAP_OWNER_REQUIRED');
  assert.equal(caps.length, 0);
  const owner = await send({ 'x-nyaninja-project-key': projectKey });
  assert.equal(caps.length, 1);
  assert.equal(owner.body.error, 'CHAT_MISSION_COST_CAP_UNAVAILABLE');
});

test('MCP negotiates supported protocol versions', async () => {
  const { env } = runtimeEnv();
  for (const version of ['2024-11-05', '2025-03-26']) {
    const result = await parsed(await handleRepairControlRequest(
      new Request('https://repair.example/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: version }
        })
      }), env));
    assert.equal(result.body.result.protocolVersion, version);
    assert.equal(result.body.id, 1);
  }
});

test('MCP initialized notification returns empty 202', async () => {
  const { env } = runtimeEnv();
  const result = await handleRepairControlRequest(
    new Request('https://repair.example/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized'
      })
    }), env);
  assert.equal(result.status, 202);
  assert.equal(await result.text(), '');
});

test('MCP ping preserves request identity', async () => {
  const { env } = runtimeEnv();
  const result = await parsed(await handleRepairControlRequest(
    new Request('https://repair.example/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 'probe', method: 'ping'
      })
    }), env));
  assert.equal(result.body.id, 'probe');
  assert.deepEqual(result.body.result, {});
});

test('MCP rejects invalid JSON-RPC versions', async () => {
  const { env } = runtimeEnv();
  const result = await parsed(await handleRepairControlRequest(
    new Request('https://repair.example/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '1.0', id: 1, method: 'ping'
      })
    }), env));
  assert.equal(result.body.error.code, -32600);
});

function workspaceMcpFixture(scopes = ['workspace.read']) {
  const { env, store } = runtimeEnv();
  const stub = env.REPAIR_COORDINATOR.getByName();
  const token = store.mint({
    projectId, scopes, budgetUsd: 0.2, ttlMs: 60_000
  });
  const calls = [];
  stub.readWorkspaceFile = async input => {
    calls.push(input);
    return {
      path: input.path,
      content: 'export const verified = true;',
      sha256: 'a'.repeat(64),
      version: 1,
      size: 29,
      nextOffset: null
    };
  };
  const send = async (args, grant = token.token) => {
    const result = await parsed(await handleRepairControlRequest(
      new Request('https://repair.example/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nyaninja-agent-grant': grant
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'nyaninja.workspace.read',
            arguments: args
          }
        })
      }), env));
    return result.body;
  };
  return { env, store, stub, token, calls, send };
}

test('MCP reads project source without model inference', async () => {
  const { env, send, calls } = workspaceMcpFixture();
  delete env.XAI_API_KEY;
  const result = await send({
    projectId, path: 'src/main.js'
  });
  assert.equal(result.result?.isError, false);
  const payload = JSON.parse(result.result.content[0].text);
  assert.equal(payload.file.content, 'export const verified = true;');
  assert.equal(payload.file.sha256, 'a'.repeat(64));
  assert.equal(payload.file.version, 1);
  assert.equal(calls.length, 1);
});

test('MCP denies file access outside grant scope', async () => {
  const { send, calls } = workspaceMcpFixture(['credits.read']);
  const result = await send({
    projectId, path: 'src/main.js'
  });
  assert.equal(result.result?.isError, true);
  assert.equal(calls.length, 0);
});

test('MCP denies revoked workspace grants', async () => {
  const { send, calls, store, token } = workspaceMcpFixture();
  store.revoke({ projectId, grantId: token.grantId });
  const result = await send({
    projectId, path: 'src/main.js'
  });
  assert.equal(result.result?.isError, true);
  assert.equal(calls.length, 0);
});

test('MCP rejects traversal paths before reading', async () => {
  const { send, calls } = workspaceMcpFixture();
  const result = await send({
    projectId, path: '../secrets'
  });
  assert.equal(result.result?.isError, true);
  assert.equal(calls.length, 0);
});

test('MCP rejects invalid project identifiers', async () => {
  const { send, calls } = workspaceMcpFixture();
  const result = await send({
    projectId: '../other', path: 'src/main.js'
  });
  assert.equal(result.error?.code, -32602);
  assert.equal(calls.length, 0);
});

test('MCP rejects mixed workspace file revisions', async () => {
  const { send, stub } = workspaceMcpFixture();
  stub.readWorkspaceFile = async ({ path, offset }) => ({
    path,
    content: offset === 0 ? 'first' : 'second',
    sha256: (offset === 0 ? 'a' : 'b').repeat(64),
    version: offset === 0 ? 1 : 2,
    size: 11,
    nextOffset: offset === 0 ? 5 : null
  });
  const result = await send({
    projectId, path: 'src/main.js'
  });
  assert.equal(result.result?.isError, true);
  const payload = JSON.parse(result.result.content[0].text);
  assert.equal(payload.error, 'PROJECT_WORKSPACE_FILE_CHANGED');
});

async function callMcpContinuation(env, args, headers = {}) {
  const result = await parsed(await handleRepairControlRequest(
    new Request('https://repair.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'nyaninja.mission.continue',
          arguments: args
        }
      })
    }), env));
  return result.body;
}

test('MCP continuation requires authentication', async () => {
  const { env } = runtimeEnv();
  const result = await callMcpContinuation(env, {
    projectId, missionId: 'grant-mission'
  });
  assert.equal(result.error?.message, 'PROJECT_ACCESS_KEY_REQUIRED');
});

test('MCP continuation denies delegated grants', async () => {
  const { env, store } = runtimeEnv();
  const grant = store.mint({
    projectId,
    scopes: ['mission.read'],
    budgetUsd: 0.2,
    ttlMs: 60_000
  });
  const result = await callMcpContinuation(env, {
    projectId, missionId: 'grant-mission'
  }, {
    'x-nyaninja-agent-grant': grant.token
  });
  assert.equal(
    result.error?.message,
    'MISSION_CONTINUATION_OWNER_REQUIRED'
  );
});

test('MCP continuation rejects caller supplied authority', async () => {
  const { env } = runtimeEnv();
  const result = await callMcpContinuation(env, {
    projectId,
    missionId: 'grant-mission',
    autonomyLevel: 99,
    approved: true
  }, {
    'x-nyaninja-project-key': projectKey
  });
  assert.equal(result.error?.code, -32602);
});

test('MCP continuation rejects invalid mission paths', async () => {
  const { env } = runtimeEnv();
  const result = await callMcpContinuation(env, {
    projectId, missionId: '../other'
  }, {
    'x-nyaninja-project-key': projectKey
  });
  assert.equal(result.error?.code, -32602);
});

test('MCP continuation cannot bypass durable owner authorization', async () => {
  const { env } = runtimeEnv();
  const stub = env.REPAIR_COORDINATOR.getByName();
  stub.getMissionContinuationAuthorization = async () => null;
  let executions = 0;
  stub.claimMissionContinuation = async () => {
    executions++;
    throw new Error('UNAUTHORIZED_EXECUTION');
  };
  const result = await callMcpContinuation(env, {
    projectId, missionId: 'grant-mission'
  }, {
    'x-nyaninja-project-key': projectKey
  });
  assert.equal(result.result?.isError, true);
  const payload = JSON.parse(result.result.content[0].text);
  assert.equal(payload.error, 'MISSION_CONTINUATION_NOT_AUTHORIZED');
  assert.equal(executions, 0);
});

test('OAuth binds real workspace reads and marks revoked reads as MCP errors', async () => {
  const { env, store, token, calls } = workspaceMcpFixture(['workspace.read', 'mission.read']);
  delete env.XAI_API_KEY;
  const handler = createOAuthMcpHandler({ dispatch: handleRepairControlRequest });
  const ctx = { auth: { scope: ['mcp:read'] }, props: { projectId, grantToken: token.token } };
  async function call(name, args) {
    const response = await handler.fetch(new Request('https://repair.example/mcp/oauth', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'nyaninja.' + name, arguments: args } })
    }), env, ctx);
    return (await response.json()).result;
  }
  const read = await call('workspace.read', { path: 'src/main.js' });
  assert.equal(read.isError, false);
  assert.equal(JSON.parse(read.content[0].text).file.content, 'export const verified = true;');
  store.revoke({ projectId, grantId: token.grantId });
  const missionId = '11111111-2222-4333-8444-555555555555';
  for (const [name, args] of [
    ['workspace.list', {}], ['workspace.read', { path: 'src/main.js' }],
    ['mirror', { missionId }], ['replay', { missionId }]
  ]) {
    const denied = await call(name, args);
    assert.equal(denied.isError, true, name);
    assert.doesNotMatch(JSON.stringify(denied), /export const verified/);
  }
  assert.equal(calls.length, 1);
});

test('Computer telemetry uses a distinct revocable grant and server-owned namespace', async () => {
  const { env, store } = runtimeEnv();
  delete env.XAI_API_KEY;
  const samples = [];
  env.NYANINJA_EXECUTION = {
    getByName(id) {
      samples.push(id);
      return { readRunningComputerCapacity: async () => ({ status: 'stopped', observedAtMs: 42 }) };
    }
  };
  const mint = scope => store.mint({ projectId, scopes: [scope], budgetUsd: 0.01, ttlMs: 60_000 });
  const call = async (grant, extra = {}) => (await handleRepairControlRequest(
    new Request('https://repair.example/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': grant.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'nyaninja.computer.observe', arguments: { projectId, ...extra } } })
    }), env)).json();
  assert.ok((await call(mint('mission.read'))).error);
  assert.ok((await call(mint('workspace.read'))).error);
  const grant = mint('computer.observe');
  assert.ok((await call(grant, { command: 'pwd' })).error);
  assert.ok((await call(grant, { namespace: executionNamespaceId })).error);
  assert.equal(samples.length, 0);
  const result = await call(grant);
  assert.equal(JSON.parse(result.result.content[0].text).status, 'stopped');
  store.revoke({ projectId, grantId: grant.grantId });
  assert.ok((await call(grant)).error);
  assert.deepEqual(samples, [executionNamespaceId]);
});

test('Terminal execute uses revocable grant, server namespace and real agent method', async () => {
  const { env, store } = runtimeEnv();
  delete env.XAI_API_KEY;
  const calls = [];
  env.NYANINJA_EXECUTION = {
    getByName(id) {
      calls.push(id);
      return {
        executeDelegatedTerminal: async (input) => ({
          exitCode: 0,
          stdout: { text: 'ok\\n', truncated: false },
          stderr: { text: '', truncated: false },
          sessionCwd: '/workspace',
          workspacePersistent: true,
          received: input
        })
      };
    }
  };
  const mint = scopes => store.mint({ projectId, scopes, budgetUsd: 0.01, ttlMs: 60_000 });
  const call = async (grant, args = {}) => (await handleRepairControlRequest(
    new Request('https://repair.example/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': grant.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'nyaninja.terminal.execute', arguments: { projectId, ...args } } })
    }), env)).json();
  assert.ok((await call(mint(['mission.read']), { command: 'echo hi' })).error);
  assert.ok((await call(mint(['computer.observe']), { command: 'echo hi' })).error);
  const grant = mint(['terminal.execute']);
  assert.ok((await call(grant, { command: '' })).error);
  assert.ok((await call(grant, { command: 'echo', timeoutSeconds: 999 })).error);
  const result = await call(grant, { command: 'echo verified && blender --version', timeoutSeconds: 30 });
  const payload = JSON.parse(result.result.content[0].text);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.workspacePersistent, true);
  assert.equal(payload.received.command, 'echo verified && blender --version');
  store.revoke({ projectId, grantId: grant.grantId });
  assert.ok((await call(grant, { command: 'echo after' })).error);
  assert.deepEqual(calls, [executionNamespaceId]);
});
