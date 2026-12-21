import { Buffer } from 'node:buffer';

export const OWNER_ACCESS_EMAIL = 'neuralviz@outlook.com';

const TEAM_DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const encoder = new TextEncoder();

function fail(code) { throw new Error(code); }

function bytesFromBase64Url(value) {
  if (typeof value !== 'string' || !value || value.length > 16_384) fail('ACCESS_IDENTITY_DENIED');
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Buffer.from(padded, 'base64');
}

async function loadCerts(teamDomain, fetchImpl) {
  const response = await fetchImpl('https://' + teamDomain + '/cdn-cgi/access/certs', {
    headers: { accept: 'application/json' }
  });
  if (!response.ok) fail('ACCESS_IDENTITY_UNAVAILABLE');
  const body = await response.json();
  if (!body || !Array.isArray(body.keys)) fail('ACCESS_IDENTITY_UNAVAILABLE');
  return body;
}

export async function verifyAccessIdentity(token, {
  teamDomain,
  audience,
  email = OWNER_ACCESS_EMAIL,
  now = () => Date.now(),
  certs = null,
  fetchImpl = fetch
} = {}) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 16_384 || token.split('.').length !== 3) {
    fail('ACCESS_IDENTITY_DENIED');
  }
  if (!TEAM_DOMAIN.test(teamDomain ?? '') || !String(teamDomain).endsWith('.cloudflareaccess.com')) {
    fail('ACCESS_IDENTITY_UNAVAILABLE');
  }
  if (typeof audience !== 'string' || !/^[a-f0-9]{64}$/.test(audience)) fail('ACCESS_IDENTITY_UNAVAILABLE');
  if (typeof email !== 'string' || email !== email.toLowerCase()) fail('ACCESS_IDENTITY_UNAVAILABLE');
  const [headerPart, payloadPart, signaturePart] = token.split('.');
  let header;
  let payload;
  try {
    header = JSON.parse(bytesFromBase64Url(headerPart).toString('utf8'));
    payload = JSON.parse(bytesFromBase64Url(payloadPart).toString('utf8'));
  } catch {
    fail('ACCESS_IDENTITY_DENIED');
  }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 128) fail('ACCESS_IDENTITY_DENIED');
  const published = certs ?? await loadCerts(teamDomain, fetchImpl);
  const jwk = (published.keys || []).find(item => item?.kid === header.kid && item?.kty === 'RSA' && item?.alg === 'RS256');
  if (!jwk || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') fail('ACCESS_IDENTITY_DENIED');
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const valid = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    bytesFromBase64Url(signaturePart),
    encoder.encode(headerPart + '.' + payloadPart)
  );
  if (!valid) fail('ACCESS_IDENTITY_DENIED');
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(audience)) fail('ACCESS_IDENTITY_DENIED');
  if (payload.iss !== 'https://' + teamDomain) fail('ACCESS_IDENTITY_DENIED');
  const expiresAt = Number(payload.exp);
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 < now() - 60_000) fail('ACCESS_IDENTITY_DENIED');
  const identity = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (identity !== email) fail('ACCESS_IDENTITY_DENIED');
  return { email: identity };
}

export function nonCanonicalWorkerHostResponse(request) {
  let hostname = '';
  try { hostname = new URL(request.url).hostname.toLowerCase(); } catch { return null; }
  if (!hostname.endsWith('.workers.dev')) return null;
  return new Response(JSON.stringify({ ok: false, error: 'WORKER_HOST_NOT_CANONICAL' }), {
    status: 421,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}
