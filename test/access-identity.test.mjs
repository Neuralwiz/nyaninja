import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { nonCanonicalWorkerHostResponse, verifyAccessIdentity } from '../src/runner/access-identity.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { ownerWorkspaceCookieHeader } from '../src/runner/owner-workspace.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' });
jwk.kid = 'test-key';
jwk.alg = 'RS256';
const team = 'blue-paper-daba.cloudflareaccess.com';
const audience = 'b'.repeat(64);
const certs = { keys: [jwk] };

function token(payload, { kid = 'test-key' } = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = sign('RSA-SHA256', Buffer.from(header + '.' + body), privateKey).toString('base64url');
  return header + '.' + body + '.' + signature;
}

function payload(overrides = {}) {
  return {
    iss: 'https://' + team,
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 600,
    email: 'neuralviz@outlook.com',
    ...overrides
  };
}

test('the workspace cookie survives the top-level return from Access', () => {
  const header = ownerWorkspaceCookieHeader('a'.repeat(32), 'b'.repeat(16), 'c'.repeat(64));
  assert.match(header, /Secure; HttpOnly; SameSite=Lax/);
  assert.equal(header.includes('SameSite=Strict'), false);
});

test('a workers.dev host is refused and is not redirected', async () => {
  const direct = nonCanonicalWorkerHostResponse(new Request('https://nyaninja-repair-control.planka.workers.dev/health'));
  assert.equal(direct.status, 421);
  assert.equal(direct.headers.get('location'), null);
  const callback = await handleRepairControlRequest(
    new Request('https://nyaninja-repair-control.planka.workers.dev/api/connections/github/callback?code=abc&state=abc'),
    {}
  );
  assert.equal(callback.status, 421);
  assert.equal(callback.headers.get('location'), null);
  assert.equal((await callback.json()).error, 'WORKER_HOST_NOT_CANONICAL');
  assert.equal(nonCanonicalWorkerHostResponse(new Request('https://nyaninja.cryptchat.chat/')), null);
});

test('Access identity accepts the owner PIN assertion and rejects every other claim', async () => {
  const identity = await verifyAccessIdentity(token(payload()), { teamDomain: team, audience, certs });
  assert.deepEqual(identity, { email: 'neuralviz@outlook.com' });
  await assert.rejects(
    verifyAccessIdentity(token(payload({ email: 'other@outlook.com' })), { teamDomain: team, audience, certs }),
    /ACCESS_IDENTITY_DENIED/
  );
  await assert.rejects(
    verifyAccessIdentity(token(payload({ aud: 'c'.repeat(64) })), { teamDomain: team, audience, certs }),
    /ACCESS_IDENTITY_DENIED/
  );
  await assert.rejects(
    verifyAccessIdentity(token(payload({ exp: Math.floor(Date.now() / 1000) - 120 })), { teamDomain: team, audience, certs }),
    /ACCESS_IDENTITY_DENIED/
  );
  await assert.rejects(
    verifyAccessIdentity(token(payload(), { kid: 'other' }), { teamDomain: team, audience, certs }),
    /ACCESS_IDENTITY_DENIED/
  );
});
