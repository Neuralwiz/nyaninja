import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';
import { createOAuthMcpHandler } from '../src/runner/mcp-oauth-handler.mjs';

const projectId = 'a'.repeat(32);
const grantToken = 'b'.repeat(64);

function fixture() {
  const calls = [];
  const handler = createOAuthMcpHandler({
    dispatch: async request => {
      calls.push({
        headers: request.headers,
        body: await request.json()
      });
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { ok: true }
      });
    }
  });

  const ctx = {
    auth: { scope: ['mcp:read'] },
    props: { projectId, grantToken }
  };

  function invoke(tool, args, headers = {}, context = ctx) {
    return handler.fetch(new Request(
      'https://nyaninja.cryptchat.chat/mcp',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: tool, arguments: args }
        })
      }
    ), {}, context);
  }

  return { calls, invoke, ctx };
}

test('OAuth dispatch uses only its bound grant', async () => {
  const { calls, invoke } = fixture();

  const response = await invoke(
    'nyaninja.workspace.list',
    { projectId },
    {
      'x-nyaninja-project-key': 'spoofed',
      'x-nyaninja-agent-grant': 'spoofed'
    }
  );

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].headers.get('x-nyaninja-agent-grant'),
    grantToken
  );
  assert.equal(
    calls[0].headers.has('x-nyaninja-project-key'),
    false
  );
});

test('OAuth rejects malformed scope', async () => {
  const { calls, invoke, ctx } = fixture();
  const response = await invoke(
    'nyaninja.workspace.list',
    { projectId },
    {},
    { ...ctx, auth: { scope: 'mcp:read' } }
  );
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

test('OAuth rejects foreign origin', async () => {
  const { calls, invoke } = fixture();
  const response = await invoke(
    'nyaninja.workspace.list',
    { projectId },
    { origin: 'https://foreign.example' }
  );
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

test('OAuth rejects cross-project dispatch', async () => {
  const { calls, invoke } = fixture();
  const response = await invoke(
    'nyaninja.workspace.list',
    { projectId: 'c'.repeat(32) }
  );
  assert.ok((await response.json()).error);
  assert.equal(calls.length, 0);
});

test('OAuth rejects mission path injection', async () => {
  const { calls, invoke } = fixture();
  const response = await invoke(
    'nyaninja.replay',
    { projectId, missionId: '../../other' }
  );
  assert.ok((await response.json()).error);
  assert.equal(calls.length, 0);
});

test('OAuth read scope cannot start chat', async () => {
  const { calls, invoke } = fixture();
  const response = await invoke(
    'nyaninja.chat',
    { projectId }
  );
  assert.ok((await response.json()).error);
  assert.equal(calls.length, 0);
});

const uuid = '11111111-2222-4333-8444-555555555555';

test('OAuth supplies the consented project for list and versioned reads', async () => {
  const { calls, invoke } = fixture();
  await invoke('nyaninja.workspace.list');
  await invoke('nyaninja.workspace.read', { path: 'src/main.js', version: 3 });
  assert.deepEqual(calls.map(call => call.body.params.arguments), [
    { projectId }, { projectId, path: 'src/main.js', version: 3 }
  ]);
});

test('OAuth accepts Studio UUIDs and compact IDs for Mirror and replay', async () => {
  for (const name of ['nyaninja.mirror', 'nyaninja.replay']) {
    const { calls, invoke } = fixture();
    for (const missionId of [uuid, 'f'.repeat(32)]) {
      await invoke(name, { missionId });
      assert.deepEqual(calls.at(-1).body.params.arguments, { projectId, missionId });
    }
    assert.equal(calls.length, 2);
  }
});

test('OAuth rejects malformed arguments and never replaces an explicit invalid project', async () => {
  const { calls, invoke } = fixture();
  for (const args of [null, [], false, '', { projectId: null }, { projectId: '' }]) {
    assert.ok((await (await invoke('nyaninja.workspace.list', args)).json()).error);
  }
  for (const suffix of ['/other', '?query', '%2f', '#frag']) {
    assert.ok((await (await invoke('nyaninja.mirror', { missionId: uuid + suffix })).json()).error);
  }
  assert.equal(calls.length, 0);
});

test('OAuth discovery advertises bound read tools without requiring project IDs', async () => {
  const { ctx } = fixture();
  const tools = ['workspace.list', 'mirror', 'chat'].map(name => ({
    name: 'nyaninja.' + name,
    inputSchema: { type: 'object', required: name === 'mirror' ? ['projectId', 'missionId'] : ['projectId'] }
  }));
  const handler = createOAuthMcpHandler({
    dispatch: async () => Response.json({ jsonrpc: '2.0', id: 5, result: { tools } })
  });
  const result = await handler.fetch(new Request('https://nyaninja.cryptchat.chat/mcp/oauth', {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' })
  }), {}, ctx);
  const list = (await result.json()).result.tools;
  assert.deepEqual(list.map(t => t.name), ['nyaninja.workspace.list', 'nyaninja.mirror']);
  assert.ok(list.every(t => t.annotations.readOnlyHint));
  assert.deepEqual(list[0].inputSchema.required, []);
  assert.deepEqual(list[1].inputSchema.required, ['missionId']);
  assert.match(uuid, new RegExp(list[1].inputSchema.properties.missionId.pattern));
  assert.ok(!JSON.stringify(list).includes(grantToken));
});

test('Computer observation requires explicit consent on top of read scope', async () => {
  const { calls, invoke, ctx } = fixture();
  for (const computerObserve of [undefined, false, 'true', 1]) {
    const response = await invoke('nyaninja.computer.observe', {}, {}, {
      ...ctx, props: { ...ctx.props, computerObserve }
    });
    assert.ok((await response.json()).error);
  }
  assert.equal(calls.length, 0);
  ctx.props.computerObserve = true;
  await invoke('nyaninja.computer.observe', {}, {}, ctx);
  assert.deepEqual(calls[0].body.params.arguments, { projectId });
});

test('workspace consent resolves a sole project without manual selection, but never guesses among multiple projects', async () => {
  const workspaceId = 'c'.repeat(32);
  const projects = [{ projectId, title: 'Only project' }];
  const forwarded = [];
  let denied = false;
  let minted = 0, revoked = 0;
  const env = {
    REPAIR_COORDINATOR: {
      getByName(name) {
        if (name === 'owner-workspace-v1:' + workspaceId) return {
          async resolveMcpWorkspaceTarget({ projectId: target, scope, grantToken: token }) {
            assert.equal(token, grantToken);
            assert.equal(scope, 'terminal.execute');
            if (denied) return null;
            return target === null ? { projects } : projects.some(p => p.projectId === target)
              ? { projectKey: 'd'.repeat(64) } : null;
          }
        };
        assert.equal(name, projectId);
        return {
          async matchesProjectAccess() { return { authorized: true }; },
          async mintDelegatedAgentGrant({ scopes }) {
            assert.deepEqual(scopes, ['terminal.execute']);
            minted++; return { token: 'e'.repeat(64), grantId: 'f'.repeat(32) };
          },
          async revokeDelegatedAgentGrant() { revoked++; }
        };
      }
    }
  };
  const ctx = { auth: { scope: ['mcp:read'] }, props: { workspaceId, sessionId: null, grantToken, terminalExecute: true } };
  const handler = createOAuthMcpHandler({ dispatch: async request => {
    forwarded.push((await request.json()).params.arguments);
    return Response.json({ jsonrpc: '2.0', id: 1, result: { ok: true } });
  } });
  const invoke = async (args, context = ctx) => (await handler.fetch(new Request('https://nyaninja.cryptchat.chat/mcp/oauth', {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nyaninja.terminal.execute', arguments: args } })
  }), env, context)).json();

  assert.equal((await invoke({ command: 'pwd' })).result.ok, true);
  assert.deepEqual(forwarded, [{ command: 'pwd', projectId }]);
  assert.equal(minted, 1); assert.equal(revoked, 1);

  projects.push({ projectId: 'a1'.repeat(16), title: 'Other project' });
  const ambiguous = await invoke({ command: 'pwd' });
  assert.equal(ambiguous.error.message, 'MCP_PROJECT_BINDING_REQUIRED');
  assert.equal(ambiguous.error.data.projects.length, 2);
  assert.equal((await invoke({ command: 'pwd', projectId: null })).error.message, 'MCP_PROJECT_BINDING_REQUIRED');
  assert.equal((await invoke({ command: 'pwd', projectId: '0'.repeat(32) })).error.message, 'MCP_WORKSPACE_ACCESS_DENIED');
  assert.equal((await invoke({ command: 'pwd' }, { ...ctx, props: { ...ctx.props, terminalExecute: false } })).error.message, 'MCP_TOOL_NOT_AUTHORIZED');
  denied = true;
  assert.equal((await invoke({ command: 'pwd' })).error.message, 'MCP_WORKSPACE_ACCESS_DENIED');
  assert.equal(forwarded.length, 1);
  assert.equal(minted, 1);
});

test('OAuth refresh window does not truncate 30-day consent and grant expiry remains authoritative', async () => {
  const source = await readFile(new URL('../src/runner/mcp-oauth-server.mjs', import.meta.url), 'utf8');
  assert.match(source, /refreshTokenTTL: 30 \* 24 \* 60 \* 60/);
  const values = new Map();
  let now = 100000;
  const store = createDelegatedAgentGrantStore({
    storage: { kv: { get: key => values.get(key), put: (key, value) => values.set(key, value) }, transactionSync: f => f() },
    now: () => now
  });
  const scopes = ['workspace.read', 'terminal.execute'];
  const grant = store.mint({ projectId, scopes, ttlMs: 2592000000, oauthConsentDuration: '30d' });
  const access = () => store.authorize({ projectId, grantToken: grant.token, scope: 'terminal.execute' });
  now += 3600001;
  assert.equal(access().authorized, true);
  now = grant.expiresAt;
  assert.equal(access().reason, 'DELEGATED_AGENT_GRANT_EXPIRED');
  const next = store.mint({ projectId, scopes, ttlMs: 7200000 });
  store.revoke({ projectId, grantId: next.grantId });
  assert.equal(store.authorize({ projectId, grantToken: next.token, scope: 'terminal.execute' }).reason, 'DELEGATED_AGENT_GRANT_REVOKED');
});
