import test from 'node:test';
import assert from 'node:assert/strict';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';

test('ops observations flow into working set, causal hypotheses, and Operator tool focus', () => {
  const receiptsAfterWrite = [
    {
      id: 'rcpt-1',
      seq: 1,
      kind: 'tool',
      name: 'secrets_list',
      status: 'ok',
      output: {
        status: 'ok',
        count: 2,
        secrets: [{ name: 'CF_API_TOKEN' }, { name: 'CF_ACCOUNT_ID' }],
        observation: { kind: 'ops.secrets', count: 2, readyNames: ['CF_API_TOKEN', 'CF_ACCOUNT_ID'] }
      }
    },
    {
      id: 'rcpt-2',
      seq: 2,
      kind: 'tool',
      name: 'cloudflare_ops',
      status: 'ok',
      input: { action: 'attach_service_auth_policy', appId: 'app_12345678' },
      output: {
        ok: true,
        action: 'attach_service_auth_policy',
        appId: 'app_12345678',
        observation: { kind: 'ops.cloudflare', action: 'attach_service_auth_policy', ok: true, appId: 'app_12345678' }
      }
    }
  ];

  const ws1 = composeObservationWorkingSet({ receipts: receiptsAfterWrite });
  assert.ok(ws1.knowledgeGaps.includes('ops_mutation_unverified'));
  assert.ok(ws1.retained.some(o => o.kind === 'ops_secrets'));
  assert.ok(ws1.retained.some(o => o.kind === 'ops_cloudflare'));

  const hyp1 = composeCausalHypothesisSet({ receipts: receiptsAfterWrite });
  const changeHyp = hyp1.hypotheses.find(h => h.id === 'ops_change:attach_service_auth_policy');
  assert.equal(changeHyp?.status, 'investigating');

  const intel1 = composeMissionIntelligence({ receipts: receiptsAfterWrite });
  assert.equal(intel1.plan.nextAction, 'verify');

  const catalog = [
    { name: 'workspace_read_file', description: 'read workspace file', capabilities: ['workspace.read'] },
    { name: 'ops_http', description: 'verify live https endpoint', capabilities: ['ops.http.read'] },
    { name: 'cloudflare_ops', description: 'cloudflare ops', capabilities: ['ops.cloudflare.read'] }
  ];
  const focused = focusMissionTools(catalog, {
    goal: 'Verify Cloudflare Access service auth',
    receipts: receiptsAfterWrite
  });
  assert.ok(['ops_http', 'cloudflare_ops'].includes(focused[0].name));
  assert.equal(focused[2].name, 'workspace_read_file');

  const receiptsMismatch = [
    ...receiptsAfterWrite,
    {
      id: 'rcpt-3',
      seq: 3,
      kind: 'tool',
      name: 'ops_http',
      status: 'ok',
      input: { url: 'https://nyaninja.cryptchat.chat/health', expectedStatus: 200 },
      output: {
        ok: false,
        url: 'https://nyaninja.cryptchat.chat/health',
        method: 'GET',
        status: 302,
        expectedStatus: 200,
        matchedExpected: false,
        redirected: true,
        usedSecrets: ['CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET'],
        observation: {
          kind: 'ops.http',
          host: 'nyaninja.cryptchat.chat',
          path: '/health',
          method: 'GET',
          status: 302,
          expectedStatus: 200,
          matchedExpected: false,
          redirected: true,
          usedSecretsCount: 2
        }
      }
    }
  ];

  const ws2 = composeObservationWorkingSet({ receipts: receiptsMismatch });
  assert.ok(ws2.knowledgeGaps.includes('ops_http_status_mismatch'));
  assert.ok(!ws2.knowledgeGaps.includes('ops_mutation_unverified'));
  const intel2 = composeMissionIntelligence({ receipts: receiptsMismatch });
  assert.equal(intel2.plan.nextAction, 'diagnose');

  const receiptsVerified = [
    ...receiptsMismatch,
    {
      id: 'rcpt-4',
      seq: 4,
      kind: 'tool',
      name: 'ops_http',
      status: 'ok',
      input: { url: 'https://nyaninja.cryptchat.chat/health', expectedStatus: 200 },
      output: {
        ok: true,
        url: 'https://nyaninja.cryptchat.chat/health',
        method: 'GET',
        status: 200,
        expectedStatus: 200,
        matchedExpected: true,
        redirected: false,
        usedSecrets: ['CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET'],
        observation: {
          kind: 'ops.http',
          host: 'nyaninja.cryptchat.chat',
          path: '/health',
          method: 'GET',
          status: 200,
          expectedStatus: 200,
          matchedExpected: true,
          redirected: false,
          usedSecretsCount: 2
        }
      }
    }
  ];

  const ws3 = composeObservationWorkingSet({ receipts: receiptsVerified });
  assert.ok(!ws3.knowledgeGaps.includes('ops_http_status_mismatch'));
  assert.ok(!ws3.knowledgeGaps.includes('ops_mutation_unverified'));
  const hyp3 = composeCausalHypothesisSet({ receipts: receiptsVerified });
  assert.equal(hyp3.hypotheses.find(h => h.id === 'ops_state:nyaninja.cryptchat.chat/health')?.status, 'confirmed');
  assert.equal(hyp3.hypotheses.find(h => h.id === 'ops_change:attach_service_auth_policy')?.status, 'confirmed');
});
