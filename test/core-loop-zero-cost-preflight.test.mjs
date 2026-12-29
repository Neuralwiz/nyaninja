import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = 'a'.repeat(40);
const projectId = 'b'.repeat(32);
const projectKey = 'c'.repeat(64);
const script = fileURLToPath(new URL('../scripts/run-live-autonomous-assignment.mjs', import.meta.url));

async function withFakeProduction(fn, { incompleteStream = false } = {}) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    let parsed = null;
    try { parsed = JSON.parse(body); } catch {}
    calls.push({ method: req.method, url: req.url, body: parsed });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/health' && req.method === 'GET') {
      res.end(JSON.stringify({ ok: true, version: { tag: sha } }));
    } else if (req.url === '/v1/projects/' + projectId + '/missions/live-test/chat' && req.method === 'GET') {
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: 'MISSION_NOT_FOUND' }));
    } else if (req.url === '/api/chat' && req.method === 'POST' && parsed?.message === '' && parsed?.maxMissionCostUsd === 0) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: 'CHAT_MISSION_COST_CAP_INVALID' }));
    } else if (incompleteStream && req.url === '/api/chat' && req.method === 'POST' &&
      typeof parsed?.message === 'string' && parsed.message.trim() && parsed.maxMissionCostUsd === 2) {
      res.setHeader('content-type', 'text/event-stream');
      res.end('event: status\ndata: ' + JSON.stringify({
        status: 'completed', answer: 'Status text is not verified delivery', missionId: 'live-test'
      }) + '\n\n');
    } else {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: 'PAID_OR_UNEXPECTED_REQUEST' }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-core-preflight-'));
  const invoke = async (overrides = {}, { liveAttempt = false } = {}) => {
    const out = join(dir, 'receipt-' + calls.length + '.json');
    const env = {
      ...process.env,
      NYANINJA_CHAT_URL: 'http://127.0.0.1:' + port + '/api/chat',
      NYANINJA_HEALTH_URL: 'http://127.0.0.1:' + port + '/health',
      NYANINJA_PROJECT_ID: projectId,
      NYANINJA_PROJECT_KEY: projectKey,
      NYANINJA_EXPECTED_SHA: sha,
      NYANINJA_MISSION_ID: 'live-test',
      NYANINJA_ASSIGNMENT_OUT: out,
      ...overrides
    };
    if (!liveAttempt) delete env.NYANINJA_APPROVE_LIVE_SPEND;
    const child = spawn(process.execPath, liveAttempt ? [script] : [script, '--preflight-only'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => chunks.push(chunk));
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    const receipt = JSON.parse(await readFile(out, 'utf8'));
    return { code, receipt, output: Buffer.concat(chunks).toString('utf8') };
  };
  try { await fn({ calls, invoke }); }
  finally { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); }
}

test('live preflight is strictly zero-model and works without spend approval', async () => {
  await withFakeProduction(async ({ calls, invoke }) => {
    const { code, receipt } = await invoke();
    assert.equal(code, 0);
    assert.equal(receipt.status, 'ready_for_live');
    assert.equal(receipt.liveModelAutonomy, 'not_run');
    assert.equal(receipt.spendApproved, false);
    assert.equal(calls.filter(call => call.url === '/api/chat').length, 1);
    assert.ok(calls.filter(call => call.url === '/api/chat').every(call =>
      call.body?.message === '' && call.body?.maxMissionCostUsd === 0));
    assert.equal(calls.some(call => call.body?.message && call.body.message.trim()), false);
  });
});

test('wrong deployed SHA stops preflight before any chat request', async () => {
  await withFakeProduction(async ({ calls, invoke }) => {
    const { code, receipt } = await invoke({ NYANINJA_EXPECTED_SHA: 'd'.repeat(40) });
    assert.equal(code, 2);
    assert.equal(receipt.reason, 'PRODUCTION_REVISION_MISMATCH');
    assert.equal(calls.filter(call => call.url === '/api/chat').length, 0);
  });
});

test('a stream without an explicit done event is not treated as a finished Mission', async () => {
  await withFakeProduction(async ({ calls, invoke }) => {
    const { code, receipt } = await invoke({ NYANINJA_APPROVE_LIVE_SPEND: '2USD' }, { liveAttempt: true });
    assert.equal(code, 1);
    assert.equal(receipt.status, 'blocked');
    assert.equal(receipt.liveModelAutonomy, 'not_run');
    assert.equal(calls.filter(call => call.url === '/api/chat' && call.body?.message?.trim()).length, 1);
  }, { incompleteStream: true });
});
