/**
 * Fail-closed HTTP helpers for production NyaNinja routes.
 * Cloudflare Access login pages and HTML redirects are not JSON receipts.
 */

const ACCESS_HOST = /cloudflareaccess\.com/i;
const ACCESS_AUTH = /cloudflare-access/i;
const ACCESS_CLIENT_ID = /^[A-Za-z0-9._-]{8,128}$/;
const ACCESS_CLIENT_SECRET = /^[A-Za-z0-9._-]{16,256}$/;

export function readAccessServiceAuth(env = process.env) {
  const clientId = firstPresent(env, ['CF_ACCESS_CLIENT_ID', 'NYANINJA_ACCESS_CLIENT_ID']);
  const clientSecret = firstPresent(env, ['CF_ACCESS_CLIENT_SECRET', 'NYANINJA_ACCESS_CLIENT_SECRET']);
  const idPresent = ACCESS_CLIENT_ID.test(clientId);
  const secretPresent = ACCESS_CLIENT_SECRET.test(clientSecret);
  return Object.freeze({
    configured: idPresent && secretPresent,
    clientIdPresent: idPresent,
    clientSecretPresent: secretPresent
  });
}

export function accessServiceAuthHeaders(env = process.env) {
  const status = readAccessServiceAuth(env);
  if (!status.configured) return Object.freeze({});
  return Object.freeze({
    'CF-Access-Client-Id': firstPresent(env, ['CF_ACCESS_CLIENT_ID', 'NYANINJA_ACCESS_CLIENT_ID']),
    'CF-Access-Client-Secret': firstPresent(env, ['CF_ACCESS_CLIENT_SECRET', 'NYANINJA_ACCESS_CLIENT_SECRET'])
  });
}

function firstPresent(env, names) {
  for (const name of names) {
    const value = env?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function classifyProductionHttpFailure({
  status = 0,
  headers = null,
  bodyText = '',
  redirected = false
} = {}) {
  const location = headerValue(headers, 'location');
  const contentType = headerValue(headers, 'content-type');
  const authenticate = headerValue(headers, 'www-authenticate');
  const text = typeof bodyText === 'string' ? bodyText : '';
  if ([301, 302, 303, 307, 308].includes(Number(status)) && ACCESS_HOST.test(location)) {
    return 'PRODUCTION_ACCESS_REQUIRED';
  }
  if (ACCESS_AUTH.test(authenticate) || ACCESS_HOST.test(location)) {
    return 'PRODUCTION_ACCESS_REQUIRED';
  }
  if (/text\/html/i.test(contentType) || /^\s*</.test(text) || /Sign in ・ Cloudflare Access/i.test(text)) {
    return 'PRODUCTION_ACCESS_REQUIRED';
  }
  if (redirected && Number(status) === 200 && /text\/html/i.test(contentType)) {
    return 'PRODUCTION_ACCESS_REQUIRED';
  }
  return null;
}

export async function readProductionResponse(response) {
  const bodyText = await response.text();
  const failure = classifyProductionHttpFailure({
    status: response.status,
    headers: response.headers,
    bodyText,
    redirected: response.redirected === true
  });
  if (failure) {
    return {
      ok: false,
      status: response.status,
      failure,
      body: null,
      bodyText: ''
    };
  }
  let body = null;
  if (bodyText) {
    try { body = JSON.parse(bodyText); } catch { body = null; }
  }
  return {
    ok: response.ok && body !== null,
    status: response.status,
    failure: body === null && bodyText ? 'PRODUCTION_RESPONSE_NOT_JSON' : null,
    body,
    bodyText: body === null ? bodyText.slice(0, 240) : ''
  };
}

function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) ?? '');
  const direct = headers[name] ?? headers[name.toLowerCase()];
  return typeof direct === 'string' ? direct : '';
}
