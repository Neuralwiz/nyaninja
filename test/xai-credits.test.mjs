import test from 'node:test';
import assert from 'node:assert/strict';
import { createXaiCredits, modelCallCost, parsePrepaidBalance, parsePendingPrepaidUsed, parseUsageSum, CREDITS_SETUP } from '../src/core/xai-credits.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const KEY = 'xai-management-' + 'm'.repeat(30);
const TEAM = '65c1e471-205f-4566-9c5a-07198bcdf4ce';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake management API that records what it was asked. */
function managementApi({ balance = { total: { val: '-1250' } }, usage = null, validation = { scope: 'SCOPE_TEAM', scopeId: TEAM }, status = {} } = {}) {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    seen.push({ origin: new URL(url).origin, path, method: init.method ?? 'GET', auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (status[path]) return json({ code: 'x' }, status[path]);
    if (path === '/auth/management-keys/validation') return json(validation);
    if (path.endsWith('/prepaid/balance')) return json(balance);
    if (path.endsWith('/postpaid/invoice/preview')) return json({ coreInvoice: { prepaidCreditsUsed: { val: '116' } } });
    if (path.endsWith('/usage')) return json(usage ?? { timeSeries: [{ group: [], dataPoints: [{ timestamp: '2026-12-07T00:00:00Z', values: [0.4321] }] }], limitReached: false });
    return json({}, 404);
  };
  return { fetchImpl, seen };
}

test('prices: provider cost wins, otherwise tokens × the public price list, long context costs double', () => {
  assert.deepEqual(modelCallCost({ model: 'grok-4.7', usage: { cost_in_usd_ticks: 123_000_000, input_tokens: 5 } }), { costUsd: 0.0123, costSource: 'provider' });
  assert.deepEqual(modelCallCost({ model: 'grok-4.7', usage: { cost_in_usd_ticks: '123000000', input_tokens: 5 } }), { costUsd: 0.0123, costSource: 'provider' });
  const small = modelCallCost({ model: 'grok-4.7', usage: { input_tokens: 100_000, output_tokens: 10_000, input_tokens_details: { cached_tokens: 40_000 } } });
  // 60k uncached × $2 + 40k cached × $0.5 + 10k out × $6, per million
  assert.deepEqual(small, { costUsd: 0.2, costSource: 'estimate' });
  const long = modelCallCost({ model: 'grok-4.7', usage: { input_tokens: 250_000, output_tokens: 0 } });
  assert.equal(long.costUsd, 1, '250k tokens × $2/M × 2 for long context');
  assert.deepEqual(modelCallCost({ model: 'unknown-model', usage: { input_tokens: 10, output_tokens: 10 } }), { costUsd: null, costSource: null });
  assert.deepEqual(modelCallCost({ usage: null }), { costUsd: null, costSource: null });
});

test('balance and usage payloads are read as xAI documents them: purchases are negative cents', () => {
  assert.deepEqual(parsePrepaidBalance({ total: { val: '-1000' } }), { remainingUsd: 10, overdrawn: false });
  assert.deepEqual(parsePrepaidBalance({ total: { val: '0' } }), { remainingUsd: 0, overdrawn: false });
  assert.deepEqual(parsePrepaidBalance({ total: { val: '350' } }), { remainingUsd: 0, overdrawn: true });
  assert.equal(parsePrepaidBalance({}), null);
  assert.deepEqual(parsePrepaidBalance({ total: '-12834' }), { remainingUsd: 128.34, overdrawn: false });
  assert.equal(parsePendingPrepaidUsed({ coreInvoice: { prepaidCreditsUsed: { val: '116' } } }), 1.16);
  assert.equal(parsePendingPrepaidUsed({}), null);
  assert.deepEqual(parseUsageSum({ timeSeries: [
    { dataPoints: [{ values: [0.14] }, { values: [0] }] }, { dataPoints: [{ values: [0.0001037] }] }], limitReached: true }), { usd: 0.140104, incomplete: true });
  assert.equal(parseUsageSum({ nope: 1 }), null);
});

test('with a management key it reports remaining credits and today\'s spend, and asks xAI with the key only', async () => {
  const api = managementApi();
  const credits = createXaiCredits({ managementKey: KEY, fetchImpl: api.fetchImpl, now: () => Date.parse('2026-12-07T13:00:00Z') });
  const result = await credits.read();
  assert.equal(result.connected, true);
  assert.equal(result.remainingUsd, 12.5);
  assert.equal(result.pendingUsd, 1.16);
  assert.equal(result.availableUsd, 11.34);
  assert.equal(result.spentTodayUsd, 0.4321);
  assert.equal(result.day, '2026-12-07');
  assert.ok(api.seen.every(call => call.origin === 'https://management-api.x.ai' && call.auth === 'Bearer ' + KEY));
  assert.ok(api.seen.some(call => call.path === '/v1/billing/teams/' + TEAM + '/prepaid/balance'), 'the team id is discovered from the key');
  const usageCall = api.seen.find(call => call.path.endsWith('/usage'));
  assert.deepEqual(usageCall.body.analyticsRequest.timeRange, { startTime: '2026-12-07 00:00:00', endTime: '2026-12-08 00:00:00', timezone: 'Europe/Stockholm' });
  assert.deepEqual(usageCall.body.analyticsRequest.values, [{ name: 'usd', aggregation: 'AGGREGATION_SUM' }]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(KEY), 'the key is never part of a result');
  assert.doesNotMatch(JSON.stringify(result), new RegExp(TEAM), 'neither is the team id');
});

test('"today" follows Stockholm midnight, not UTC', async () => {
  const api = managementApi();
  const credits = createXaiCredits({ managementKey: KEY, teamId: TEAM, fetchImpl: api.fetchImpl, now: () => Date.parse('2026-12-07T23:30:00Z') });
  const result = await credits.read();
  assert.equal(result.day, '2026-12-08', '00:30 on the 8th in Stockholm');
  assert.equal(api.seen.some(call => call.path === '/auth/management-keys/validation'), false, 'a configured team id needs no discovery');
});

test('without a key it says "not connected" and what the owner must create, and never calls xAI', async () => {
  const api = managementApi();
  const credits = createXaiCredits({ fetchImpl: api.fetchImpl });
  const result = await credits.read();
  assert.equal(result.connected, false);
  assert.equal(result.reason, 'MANAGEMENT_KEY_MISSING');
  assert.deepEqual(result.setup, CREDITS_SETUP);
  assert.match(result.setup.where, /console\.x\.ai/);
  assert.equal(api.seen.length, 0);
});

test('a rejected key and an unreachable API are told apart, and neither is hammered', async () => {
  let now = 1_000_000;
  const rejected = managementApi({ status: { '/auth/management-keys/validation': 403 } });
  const a = createXaiCredits({ managementKey: KEY, fetchImpl: rejected.fetchImpl, now: () => now });
  assert.equal((await a.read()).reason, 'MANAGEMENT_KEY_REJECTED');
  const forbiddenBilling = managementApi({ status: { ['/v1/billing/teams/' + TEAM + '/prepaid/balance']: 403 } });
  assert.equal((await createXaiCredits({ managementKey: KEY, fetchImpl: forbiddenBilling.fetchImpl }).read()).reason, 'MANAGEMENT_KEY_REJECTED');
  const down = managementApi({ status: { ['/v1/billing/teams/' + TEAM + '/prepaid/balance']: 503, ['/v1/billing/teams/' + TEAM + '/usage']: 503 } });
  const b = createXaiCredits({ managementKey: KEY, fetchImpl: down.fetchImpl, now: () => now });
  assert.equal((await b.read()).reason, 'UNAVAILABLE');
  const before = down.seen.length;
  await b.read(); await b.read();
  assert.equal(down.seen.length, before, 'a failure is cached briefly: reloading the page is not a request storm');
});

test('results are cached for a minute and concurrent readers share one request', async () => {
  let now = 5_000_000;
  const api = managementApi();
  const credits = createXaiCredits({ managementKey: KEY, teamId: TEAM, fetchImpl: api.fetchImpl, now: () => now });
  const [x, y] = await Promise.all([credits.read(), credits.read()]);
  assert.equal(x.remainingUsd, y.remainingUsd);
  assert.equal(api.seen.length, 3, 'balance, usage and invoice preview for both readers');
  now += 30_000;
  assert.equal((await credits.read()).cached, true);
  assert.equal(api.seen.length, 3);
  now += 31_000;
  assert.equal((await credits.read()).cached, false);
  assert.equal(api.seen.length, 6);
});

// ── The Worker route ───────────────────────────────────────────────────────────
const projectId = 'a'.repeat(32), projectKey = 'b'.repeat(64);
const coordinatorStub = { async authorizeProjectAccess(input) { return { authorized: input.projectKey === projectKey }; } };
const baseEnv = extra => ({ REPAIR_COORDINATOR: { getByName() { return coordinatorStub; } }, ...extra });
const getCredits = (env, { id = projectId, key = projectKey } = {}) => handleRepairControlRequest(new Request('https://repair.example/api/credits?projectId=' + id, {
  headers: key ? { 'x-nyaninja-project-key': key } : {}
}), env);

test('/api/credits needs the project key, never sends the management key to the browser, and is not cached by it', async () => {
  const originalFetch = globalThis.fetch;
  const api = managementApi();
  globalThis.fetch = api.fetchImpl;
  try {
    assert.equal((await getCredits(baseEnv({ XAI_MANAGEMENT_KEY: KEY }), { key: null })).status, 401);
    assert.equal((await getCredits(baseEnv({ XAI_MANAGEMENT_KEY: KEY }), { key: 'c'.repeat(64) })).status, 403);
    assert.equal(api.seen.length, 0, 'unauthorized callers cause no request to xAI');
    const response = await getCredits(baseEnv({ XAI_MANAGEMENT_KEY: KEY + 'route' }));
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const body = JSON.parse(text);
    assert.equal(body.connected, true);
    assert.equal(body.remainingUsd, 12.5);
    assert.doesNotMatch(text, /m{30}route/);
    assert.doesNotMatch(text, new RegExp(TEAM));
  } finally { globalThis.fetch = originalFetch; }
});

test('/api/credits without the secret answers "not connected" with setup instructions', async () => {
  const response = await getCredits(baseEnv({}));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.connected, false);
  assert.equal(body.reason, 'MANAGEMENT_KEY_MISSING');
  assert.equal(body.setup.secret, 'XAI_MANAGEMENT_KEY');
});

test('booked credits are not displayed as available when invoice evidence is missing', async () => {
  const api = managementApi({ balance: { total: { val: '-15334' } }, status: { ['/v1/billing/teams/' + TEAM + '/postpaid/invoice/preview']: 503 } });
  const result = await createXaiCredits({ managementKey: KEY, fetchImpl: api.fetchImpl }).read();
  assert.equal(result.remainingUsd, 153.34);
  assert.equal(result.availableUsd, null);
  assert.equal(result.availability, 'unknown');
  assert.equal(parsePendingPrepaidUsed({ prepaidCreditsUsed: { val: '-116' } }), null);
  assert.equal(parseUsageSum({ timeSeries: [{ dataPoints: [{ values: ['unknown'] }] }] }), null);
});
