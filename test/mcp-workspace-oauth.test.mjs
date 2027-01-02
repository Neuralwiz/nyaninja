import test from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ACCESS_EMAIL } from '../src/runner/access-identity.mjs';
import { createOwnerWorkspaceStore, OWNER_WORKSPACE_DIRECTORY, ownerWorkspaceCoordinatorName,
  ownerWorkspaceCookieHeader } from '../src/runner/owner-workspace.mjs';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';
import { mcpConsentHandler } from '../src/runner/mcp-oauth-consent.mjs';
import { createOAuthMcpHandler } from '../src/runner/mcp-oauth-handler.mjs';

const workspaceId = 'a'.repeat(32), first = 'b'.repeat(32), second = 'c'.repeat(32);
const projectKey = '1'.repeat(64), origin = 'https://example.test';
function storage() {
  const values = new Map();
  return { transactionSync: fn => fn(), kv: { get: key => structuredClone(values.get(key)),
    put: (key, value) => values.set(key, structuredClone(value)) } };
}

function fixture(account = true) {
  const data = storage();
  const owner = createOwnerWorkspaceStore({ storage: data, encryptionKey: Buffer.alloc(32, 3).toString('base64') });
  const session = owner.create({ workspaceId });
  const grants = createDelegatedAgentGrantStore({ storage: data });
  const child = createDelegatedAgentGrantStore({ storage: storage() });
  const ctx = { auth: { scope: ['mcp:read'] } };
  const env = {
    verifyAccessIdentity: () => OWNER_ACCESS_EMAIL,
    OAUTH_PROVIDER: {
      parseAuthRequest: () => ({}), describeConsent: () => ({}),
      beginConsent: () => ({ headers: new Headers(), handle: 'h' }),
      approveConsent: () => ({ headers: new Headers(), request: {} }),
      completeAuthorization: ({ props }) => { ctx.props = props; return { redirectTo: origin }; }
    },
    REPAIR_COORDINATOR: { getByName(name) {
      if (name === OWNER_WORKSPACE_DIRECTORY) return { lookupOwnerWorkspaceAccount: () => account ? workspaceId : null };
      if (name === ownerWorkspaceCoordinatorName(workspaceId)) return {
        authorizeOwnerWorkspace: owner.authorize, readOwnerWorkspace: ({ session }) => owner.read(session),
        mintDelegatedAgentGrant: grants.mint, revokeDelegatedAgentGrant: grants.revoke,
        resolveMcpWorkspaceTarget: input => owner.mcpTarget(input, grants)
      };
      return { matchesProjectAccess: input => ({ authorized: input.projectKey === projectKey }),
        mintDelegatedAgentGrant: child.mint, revokeDelegatedAgentGrant: child.revoke };
    } }
  };
  const cookie = account ? '' : ownerWorkspaceCookieHeader(workspaceId, session.sessionId, session.sessionSecret).split(';')[0];
  const consent = form => mcpConsentHandler.fetch(new Request(origin + '/oauth/authorize', {
    headers: { origin, cookie }, method: form ? 'POST' : 'GET',
    body: form ? new URLSearchParams({ handle: 'h', decision: 'approve', projectId: 'workspace:' + workspaceId, ...form }) : undefined
  }), env);
  const handler = createOAuthMcpHandler({ dispatch: async request => {
    const body = await request.json();
    if (body.method === 'tools/list') return Response.json({ result: { tools: [
      { name: 'nyaninja.workspace.list', inputSchema: { required: ['projectId'] } }
    ] } });
    const projectId = body.params.arguments.projectId;
    const grantToken = request.headers.get('x-nyaninja-agent-grant');
    const scope = body.params.name === 'nyaninja.terminal.execute' ? 'terminal.execute'
      : body.params.name === 'nyaninja.missions.list' ? 'mission.read' : 'workspace.read';
    const access = child.authorize({ projectId, grantToken, scope });
    assert.equal(access.authorized, true);
    assert.deepEqual(access.grant.scopes, [scope]);
    assert.equal(request.headers.has('cookie'), false);
    return Response.json({ result: projectId });
  } });
  const call = async (name, args = {}) => (await handler.fetch(new Request(origin + '/mcp/oauth', {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list',
      params: { name, arguments: args } })
  }), env, ctx)).json();
  return { owner, session, child, grants, consent, call, ctx };
}

test('Account consent without Studio cookies lists new projects and isolates each call', async () => {
  const { owner, session, child, consent, call, ctx, grants } = fixture();
  assert.match(await (await consent()).text(), /Hela NyaNinja/);
  assert.equal((await consent({ projectId: 'workspace:' + second })).status, 403);
  owner.claim(session, [{ projectId: first, projectKey, title: 'One' }]);
  assert.equal((await consent({})).status, 302);
  assert.equal(ctx.props.projectId, undefined);
  const tools = (await call()).result.tools;
  assert.equal(tools[0].name, 'nyaninja.projects.list');
  assert.deepEqual(tools[1].inputSchema.required, []);
  assert.deepEqual(JSON.parse((await call('nyaninja.workspace.list')).result.content[0].text).projects.map(p => p.projectId), [first]);
  assert.ok((await call('nyaninja.workspace.list', { projectId: second })).error);
  owner.claim(session, [{ projectId: second, projectKey, title: 'Two' }]);
  const list = JSON.parse((await call('nyaninja.projects.list')).result.content[0].text);
  assert.deepEqual(list.projects.map(p => p.projectId).sort(), [first, second]);
  assert.deepEqual(JSON.parse((await call('nyaninja.workspace.list')).result.content[0].text), list);
  assert.ok((await call('nyaninja.terminal.execute', { command: 'pwd' })).error);
  assert.deepEqual(Object.keys(list.projects[0]).sort(), ['active', 'projectId', 'title']);
  for (const projectId of [first, second]) {
    assert.equal((await call('nyaninja.workspace.list', { projectId })).result, projectId);
    assert.ok(child.list({ projectId })[0].revokedAt);
  }
  assert.ok((await call('nyaninja.terminal.execute', { projectId: first })).error);
  ctx.props.terminalExecute = true;
  assert.ok((await call('nyaninja.terminal.execute', { projectId: first })).error);
  grants.revoke({ projectId: workspaceId, grantId: grants.list({ projectId: workspaceId })[0].grantId });
  assert.ok((await call('nyaninja.projects.list')).error);
  assert.ok((await call('nyaninja.workspace.list')).error);
});

test('Cookie-bound workspace honors separate terminal consent and session revocation', async () => {
  const { owner, session, consent, call } = fixture(false);
  owner.claim(session, [{ projectId: first, projectKey }]);
  assert.equal((await consent({ terminalExecute: 'yes' })).status, 302);
  assert.equal((await call('nyaninja.terminal.execute', { projectId: first, command: 'pwd' })).result, first);
  owner.revokeSession(session, session.sessionId);
  assert.ok((await call('nyaninja.projects.list')).error);
});

test('only explicit OAuth durations can exceed two hours and remain revocable', async () => {
  for (const [duration, hours] of [[null, 2], ['24h', 24], ['30d', 720]]) {
    const { consent, grants, call } = fixture();
    assert.equal((await consent(duration ? { duration } : {})).status, 302);
    const [grant] = grants.list({ projectId: workspaceId });
    assert.equal(grant.expiresAt - Date.parse(grant.createdAt), hours * 3600000);
    assert.deepEqual(grant.scopes, ['mission.read', 'workspace.read']);
    grants.revoke({ projectId: workspaceId, grantId: grant.grantId });
    assert.ok((await call('nyaninja.projects.list')).error);
  }
  const { consent, grants } = fixture();
  assert.equal((await consent({ duration: 'forever' })).status, 400);
  const input = { projectId: workspaceId, scopes: ['workspace.read'], ttlMs: 86400000 };
  assert.throws(() => grants.mint(input), /TTL_INVALID/);
  assert.throws(() => grants.mint({ ...input, oauthConsentDuration: '30d' }), /TTL_INVALID/);
  assert.throws(() => grants.mint({ ...input, oauthConsentDuration: '24h', scopes: ['chat'] }), /SCOPE_INVALID/);
  assert.equal(grants.list({ projectId: workspaceId }).length, 0);
});

test('Mission discovery resolves a unique member project and only borrows mission.read', async () => {
  const { owner, session, child, consent, call } = fixture();
  owner.claim(session, [{ projectId: first, projectKey }]);
  assert.equal((await consent({})).status, 302);
  assert.equal((await call('nyaninja.missions.list')).result, first);
  assert.ok((await call('nyaninja.missions.list', { projectId: second })).error);
  assert.equal((await call('nyaninja.missions.list', { projectId: first })).result, first);
  assert.ok(child.list({ projectId: first })[0].revokedAt);
});
