import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyProductionHttpFailure, readProductionResponse } from '../src/runner/production-http.mjs';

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
