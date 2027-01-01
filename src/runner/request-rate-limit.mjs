// Per-IP abuse/cost guard in front of the expensive public endpoints.
// Uses Workers rate-limiting bindings (configured in wrangler.jsonc). Without a binding
// (local tests) requests pass: the limiter is a cost guard, not an auth boundary.
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export function rateLimitClass(request) {
  const { pathname } = new URL(request.url);
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return null;
  if (pathname === '/api/chat') return 'chat';
  if (pathname === '/mcp' || pathname === '/mcp/oauth' ||
      pathname.startsWith('/oauth/')) return 'api';
  if (pathname === '/api/github/webhook' || pathname.startsWith('/v1/')) return 'api';
  return null;
}

// IPv6 clients (relays, mobile carriers) rotate addresses inside their prefix on every request,
// so an exact-IP key never accumulates. Group IPv6 by /48; IPv4 stays exact.
export function clientKey(ip) {
  const value = String(ip || '').trim().toLowerCase();
  if (!value.includes(':')) return value || 'unknown';
  const [head, tail = ''] = value.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = value.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 3).map(group => group.padStart(4, '0')).join(':') + '::/48';
}

export async function enforceRateLimit(request, env) {
  const kind = rateLimitClass(request);
  if (!kind) return null;
  const limiter = kind === 'chat' ? env.CHAT_RATE_LIMITER : env.API_RATE_LIMITER;
  if (typeof limiter?.limit !== 'function') {
    if (env?.CF_VERSION_METADATA) console.warn('rate-limit: binding missing, failing open', kind);
    return null;
  }
  const client = clientKey(request.headers.get('cf-connecting-ip'));
  let outcome;
  try { outcome = await limiter.limit({ key: kind + ':' + client }); } catch (error) {
    console.warn('rate-limit: limiter threw, failing open', kind, String(error?.message || error));
    return null;
  }
  if (outcome?.success === false) console.log('rate-limit: denied', kind, client);
  if (outcome?.success !== false) return null;
  return new Response(JSON.stringify({ ok: false, error: 'RATE_LIMITED', retryAfterSeconds: 60 }), {
    status: 429, headers: { ...JSON_HEADERS, 'retry-after': '60' }
  });
}
