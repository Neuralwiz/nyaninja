import test from 'node:test';
import assert from 'node:assert/strict';
import { enforceRateLimit, rateLimitClass } from '../src/runner/request-rate-limit.mjs';

const req = (method, path, ip = '203.0.113.7') => new Request('https://nyaninja.example' + path, { method, headers: { 'cf-connecting-ip': ip } });

test('only state-changing chat and project API requests are rate limited', () => {
  assert.equal(rateLimitClass(req('POST', '/api/chat')), 'chat');
  assert.equal(rateLimitClass(req('POST', '/v1/projects/abc/runs')), 'api');
  assert.equal(rateLimitClass(req('GET', '/health')), null);
  assert.equal(rateLimitClass(req('GET', '/v1/projects/abc/preview')), null);
});

test('a denied limiter answers 429 keyed per IP; a missing or failing limiter lets the request through', async () => {
  const keys = [];
  const env = { CHAT_RATE_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: false }; } } };
  const limited = await enforceRateLimit(req('POST', '/api/chat'), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.deepEqual(keys, ['chat:203.0.113.7']);
  assert.equal(await enforceRateLimit(req('POST', '/api/chat'), {}), null);
  assert.equal(await enforceRateLimit(req('POST', '/api/chat'), { CHAT_RATE_LIMITER: { limit: async () => { throw new Error('down'); } } }), null);
  assert.equal(await enforceRateLimit(req('POST', '/api/chat'), { CHAT_RATE_LIMITER: { limit: async () => ({ success: true }) } }), null);
});
