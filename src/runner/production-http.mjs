/**
 * Fail-closed HTTP helpers for production NyaNinja routes.
 * Cloudflare Access login pages and HTML redirects are not JSON receipts.
 */

const ACCESS_HOST = /cloudflareaccess\.com/i;
const ACCESS_AUTH = /cloudflare-access/i;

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
