import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accessServiceAuthHeaders,
  classifyProductionHttpFailure,
  readAccessServiceAuth,
  readProductionResponse
} from '../src/runner/production-http.mjs';

test('Cloudflare Access redirects and login HTML fail closed', async () => {
  assert.equal(classifyProductionHttpFailure({
    status: 302,
    headers: { location: 'https://blue-paper-daba.cloudflareaccess.com/cdn-cgi/access/login/nyaninja.cryptchat.chat' }
  }), 'PRODUCTION_ACCESS_REQUIRED');
  assert.equal(classifyProductionHttpFailure({
    status: 200,
    headers: { 'content-type': 'text/html; charset=UTF-8' },
    bodyText: '<!DOCTYPE html><html><title>Sign in ・ Cloudflare Access</title>'
  }), 'PRODUCTION_ACCESS_REQUIRED');
  assert.equal(classifyProductionHttpFailure({
    status: 200,
    headers: { 'content-type': 'application/json' },
    bodyText: '{"ok":true}'
  }), null);

  const html = await readProductionResponse(new Response('<!DOCTYPE html><title>Sign in ・ Cloudflare Access</title>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=UTF-8' }
  }));
  assert.equal(html.failure, 'PRODUCTION_ACCESS_REQUIRED');
  assert.equal(html.body, null);

  const json = await readProductionResponse(new Response(JSON.stringify({ remainingUsd: 1 }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  }));
  assert.equal(json.ok, true);
  assert.equal(json.body.remainingUsd, 1);
});

test('Access service auth headers stay out of status receipts', () => {
  const missing = readAccessServiceAuth({});
  assert.equal(missing.configured, false);
  assert.deepEqual(accessServiceAuthHeaders({}), {});
  const env = {
    CF_ACCESS_CLIENT_ID: 'nyaninja-coevolution.access',
    CF_ACCESS_CLIENT_SECRET: 'a'.repeat(32)
  };
  const status = readAccessServiceAuth(env);
  assert.equal(status.configured, true);
  assert.equal(JSON.stringify(status).includes(env.CF_ACCESS_CLIENT_SECRET), false);
  const headers = accessServiceAuthHeaders(env);
  assert.equal(headers['CF-Access-Client-Id'], env.CF_ACCESS_CLIENT_ID);
  assert.equal(headers['CF-Access-Client-Secret'], env.CF_ACCESS_CLIENT_SECRET);
});
