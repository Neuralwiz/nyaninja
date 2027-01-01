import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SHA = 'a'.repeat(40);
const PROJECT = 'b'.repeat(32);

async function run({ env = {}, budget = 2_000_000, delivery = 'verified', args = [], capSupported = true, extra = {} } = {}) {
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
    if (body.message === '') {
      response.statusCode = 400;
      return response.end(JSON.stringify({ ok: false, error: capSupported ? 'CHAT_MISSION_COST_CAP_INVALID' : 'CHAT_MESSAGE_INVALID' }));
    }
    paid.push(body);
    const done = {
      status: 'completed', answer: 'done', runId: 'chat-1', missionId: body.missionId, projectId: body.projectId,
      deliveryStatus: delivery, outcomeVerification: delivery === 'verified' ? 'passed' : 'not_run',
      chainIntegrity: 'verified', resultDigest: 'c'.repeat(64), planDigest: 'd'.repeat(64), independentReceiptId: 'r9',
      missionBudget: { budgetMicroUsd: budget, spentMicroUsd: 1000, remainingMicroUsd: budget - 1000 },
      ...extra
    };
    response.setHeader('content-type', 'text/event-stream');
    response.end('event: done\ndata: ' + JSON.stringify(done) + '\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const dir = mkdtempSync(join(tmpdir(), 'live-assignment-'));
  try {
    const out = join(dir, 'out.json');
    const child = spawn(process.execPath, ['scripts/run-live-autonomous-assignment.mjs', ...args], {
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

test('live assignment spends nothing without approval or the exact deployed revision', async () => {
  for (const [options, reason] of [
    [{ env: { NYANINJA_APPROVE_LIVE_SPEND: '' } }, 'LIVE_SPEND_NOT_APPROVED'],
    [{ env: { NYANINJA_EXPECTED_SHA: 'f'.repeat(40) } }, 'PRODUCTION_REVISION_MISMATCH']
  ]) {
    const result = await run(options);
    assert.equal(result.receipt.reason, reason);
    assert.equal(result.paid.length, 0);
    assert.equal(result.code, 2);
  }
});

test('owner mission always sends cap 2 and a server that exceeds it cannot pass acceptance', async () => {
  const result = await run({ budget: 5_000_000 });
  assert.equal(result.paid.length, 1);
  assert.equal(result.paid[0].maxMissionCostUsd, 2);
  assert.equal(result.receipt.status, 'not_verified');
  assert.equal(result.code, 1);
});

test('live assignment reports verified only with delivery evidence', async () => {
  const verified = await run();
  assert.equal(verified.receipt.status, 'verified');
  assert.equal(verified.code, 0);
  const unverified = await run({ delivery: 'completed_unverified' });
  assert.equal(unverified.receipt.status, 'not_verified');
  assert.equal(unverified.code, 1);
});

test('construction acceptance needs approval and a server-enforced cost cap', async () => {
  const args = ['--construction'];
  const idle = await run({ args, env: { NYANINJA_APPROVE_LIVE_SPEND: '' } });
  assert.equal(idle.receipt.status, 'not_run');
  assert.equal(idle.paid.length, 0);
  const unsupported = await run({ args, capSupported: false });
  assert.equal(unsupported.receipt.reason, 'MISSION_COST_CAP_CONTRACT_UNVERIFIED');
  assert.equal(unsupported.paid.length, 0);
  const started = await run({ args });
  assert.equal(started.paid[0].maxMissionCostUsd, 2);
  assert.match(started.paid[0].message, /Blender/);
});

test('construction acceptance is verified only with the construction chain and its delivered asset', async () => {
  const args = ['--construction'];
  const sha = '1'.repeat(64);
  const receipt = (name, outputStatus, more = {}) => ({ kind: 'tool', name, status: 'ok', outputStatus, ...more });
  const receipts = [receipt('algorithm_evaluate', 'passed'), receipt('application_invoke', 'ok'), receipt('application_visual_observe', 'ok'),
    receipt('chat_asset_import_engine_manifest', 'candidate_stored', { assetSha256: sha })];
  const chatAsset = { assetId: 'asset-1', sha256: sha };
  for (const extra of [{}, { receipts }, { chatAsset }, { receipts, chatAsset: { ...chatAsset, sha256: '2'.repeat(64) } },
    { receipts: receipts.map(row => row.name === 'application_invoke' ? { ...row, outputStatus: 'failed' } : row), chatAsset }]) {
    const result = await run({ args, extra });
    assert.equal(result.receipt.status, 'not_verified');
    assert.equal(result.receipt.reason, 'CONSTRUCTION_EVIDENCE_MISSING');
    assert.equal(result.code, 1);
  }
  const verified = await run({ args, extra: { receipts, chatAsset } });
  assert.equal(verified.receipt.status, 'verified');
  assert.equal(verified.code, 0);
});
