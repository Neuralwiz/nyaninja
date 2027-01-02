import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { createDelegatedAgentGrantStore } from '../src/runner/delegated-agent-grant-store.mjs';

test('MCP returns bounded project Mission references without goals or other projects', async () => {
  const projectId = 'c'.repeat(32);
  const rows = new Map();
  const grants = createDelegatedAgentGrantStore({ storage: {
    kv: { get: key => rows.get(key), put: (key, value) => rows.set(key, structuredClone(value)) },
    transactionSync: fn => fn()
  } });
  const grant = grants.mint({ projectId, scopes: ['mission.read'] });
  const stub = {
    authorizeDelegatedAgentGrant: grants.authorize,
    async listRecentMissions() {
      return [
        { projectId: 'b'.repeat(32), missionId: 'b'.repeat(32) },
        { projectId, missionId: 'a'.repeat(32), goal: 'private', state: 'accepted' }
      ];
    }
  };
  const env = { RECEIPT_SIGNING_KEY_CONFIGURED: true, REPAIR_COORDINATOR: { getByName: () => stub } };
  const call = async args => (await handleRepairControlRequest(new Request('https://repair.example/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': grant.token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'nyaninja.missions.list', arguments: args } })
  }), env)).json();
  const result = await call({ projectId });
  assert.deepEqual(JSON.parse(result.result.content[0].text).missions,
    [{ missionId: 'a'.repeat(32), state: 'accepted', updatedAt: null }]);
  assert.ok((await call({ projectId, limit: 31 })).error);
  assert.ok((await call({ projectId: 'b'.repeat(32) })).error);
  grants.revoke({ projectId, grantId: grant.grantId });
  assert.ok((await call({ projectId })).error);
});
