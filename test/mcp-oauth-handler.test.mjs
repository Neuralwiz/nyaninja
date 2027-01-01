import test from 'node:test';
import assert from 'node:assert/strict';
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
