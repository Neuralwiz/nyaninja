import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeterministicHealthObservation } from '../src/runner/deterministic-status-observation.mjs';

const SHA = 'a'.repeat(40);
const PROJECT = 'b'.repeat(32);

async function run({ env = {}, budget = 2_000_000, delivery = 'verified', construction = false, constructionEvidence = false } = {}) {
  const paid = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/health') return response.end(JSON.stringify({ ok: true, version: { tag: SHA, id: 'v' } }));
    if (request.method === 'GET') {
      response.statusCode = 404;
      return response.end(JSON.stringify({ ok: false, error: 'MISSION_NOT_FOUND' }));
    }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    if (body.maxMissionCostUsd === 0) { response.statusCode = 400; return response.end(JSON.stringify({ error: 'CHAT_MISSION_COST_CAP_INVALID' })); }
    const probe = isDeterministicHealthObservation(body.message);
    if (!probe) paid.push(body);
    const done = {
      status: 'completed', answer: 'done', runId: 'chat-1', missionId: body.missionId, projectId: body.projectId,
      deliveryStatus: delivery, outcomeVerification: delivery === 'verified' ? 'passed' : 'not_run',
      chainIntegrity: 'verified', resultDigest: 'c'.repeat(64), planDigest: 'd'.repeat(64), independentReceiptId: 'r9',
      missionBudget: { budgetMicroUsd: budget, spentMicroUsd: probe ? 0 : 1000, remainingMicroUsd: budget - 1000 },
      ...(constructionEvidence ? {
        receipts: ['algorithm_evaluate', 'application_invoke', 'application_visual_observe', 'chat_asset_import_engine_manifest']
          .map(name => ({ kind: 'tool', name, status: 'ok' })),
        chatAsset: { assetId: 'constructed-glb', sha256: 'e'.repeat(64) }
      } : {})
    };
    response.setHeader('content-type', 'text/event-stream');
    response.end('data: ' + JSON.stringify(done) + '\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const dir = mkdtempSync(join(tmpdir(), 'live-assignment-'));
  try {
    const out = join(dir, 'out.json');
    const child = spawn(process.execPath, ['scripts/run-live-autonomous-assignment.mjs', ...(construction ? ['--construction'] : [])], {
      cwd: new URL('..', import.meta.url),
      env: { PATH: process.env.PATH, NYANINJA_CHAT_URL: origin + '/api/chat', NYANINJA_HEALTH_URL: origin + '/health',
        NYANINJA_PROJECT_ID: PROJECT, NYANINJA_PROJECT_KEY: 'e'.repeat(64), NYANINJA_ASSIGNMENT_OUT: out,
        NYANINJA_EXPECTED_SHA: SHA, NYANINJA_APPROVE_LIVE_SPEND: '2USD', ...env },
      stdio: 'ignore'
    });
    const code = await new Promise(resolve => child.on('close', resolve));
    return { code, paid, receipt: JSON.parse(readFileSync(out, 'utf8')) };
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('live assignment spends nothing without approval, the expected revision and a 2 USD budget', async () => {
  for (const [options, reason] of [
    [{ env: { NYANINJA_APPROVE_LIVE_SPEND: '' } }, 'LIVE_SPEND_NOT_APPROVED'],
    [{ env: { NYANINJA_EXPECTED_SHA: 'f'.repeat(40) } }, 'PRODUCTION_REVISION_MISMATCH'],
    [{ budget: 5_000_000 }, 'MISSION_BUDGET_ABOVE_LIMIT']
  ]) {
    const result = await run(options);
    assert.equal(result.receipt.reason, reason);
    assert.equal(result.paid.length, 0);
    assert.equal(result.code, 2);
  }
});

test('live assignment reports verified only with delivery evidence', async () => {
  const verified = await run();
  assert.equal(verified.receipt.status, 'verified');
  assert.equal(verified.code, 0);
  const unverified = await run({ delivery: 'completed_unverified' });
  assert.equal(unverified.receipt.status, 'not_verified');
  assert.equal(unverified.code, 1);
});


test('construction acceptance refuses generic delivery without actual construction receipts', async () => {
  const missing = await run({ construction: true });
  assert.equal(missing.receipt.status, 'not_verified');
  assert.equal(missing.code, 1);
  assert.deepEqual(missing.receipt.observedTools, []);
  assert.equal(missing.receipt.chatAsset, null);
  const complete = await run({ construction: true, constructionEvidence: true });
  assert.equal(complete.receipt.status, 'verified');
  assert.equal(complete.code, 0);
  assert.equal(complete.receipt.observedTools.length, 4);
  assert.equal(complete.receipt.chatAsset.sha256, 'e'.repeat(64));
});
