// Per-IP abuse/cost guard in front of the expensive public endpoints.
// Uses Workers rate-limiting bindings (configured in wrangler.jsonc). Without a binding
// (local tests) requests pass: the limiter is a cost guard, not an auth boundary.
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export function rateLimitClass(request) {
  const { pathname } = new URL(request.url);
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return null;
  if (pathname === '/api/chat') return 'chat';
  if (pathname.startsWith('/v1/')) return 'api';
  return null;
}

export async function enforceRateLimit(request, env) {
  const kind = rateLimitClass(request);
  if (!kind) return null;
  const limiter = kind === 'chat' ? env.CHAT_RATE_LIMITER : env.API_RATE_LIMITER;
  if (typeof limiter?.limit !== 'function') return null;
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  let outcome;
  try { outcome = await limiter.limit({ key: kind + ':' + ip }); } catch { return null; }
  if (outcome?.success !== false) return null;
  return new Response(JSON.stringify({ ok: false, error: 'RATE_LIMITED', retryAfterSeconds: 60 }), {
    status: 429, headers: { ...JSON_HEADERS, 'retry-after': '60' }
  });
}
