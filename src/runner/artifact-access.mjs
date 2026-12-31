const ORIGIN = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i;
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;

export const ARTIFACT_GRANT_COOKIE = '__Host-nyaninja_artifact';
export const PREVIEW_GRANT_COOKIE = '__Host-nyaninja_preview';
export const RUNTIME_GRANT_ID = /^[A-Za-z0-9_-]{43}$/;

export function configuredPublicOrigin(value) {
  if (typeof value !== 'string' || !value || value.length > 200) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    if (url.origin !== value.replace(/\/$/, '')) return null;
    if (!ORIGIN.test(url.origin) && !LOCAL_ORIGIN.test(url.origin)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function artifactPublicOrigin(env) {
  return configuredPublicOrigin(env?.ARTIFACT_PUBLIC_ORIGIN);
}

export function studioPublicOrigin(env, request) {
  const configured = configuredPublicOrigin(env?.STUDIO_PUBLIC_ORIGIN);
  if (configured) return configured;
  try { return new URL(request.url).origin; }
  catch { return null; }
}

export function requestOrigin(request) {
  try { return new URL(request.url).origin; }
  catch { return null; }
}

export function artifactHostRole(request, env) {
  const artifactOrigin = artifactPublicOrigin(env);
  const origin = requestOrigin(request);
  if (!artifactOrigin || !origin) return 'unconfigured';
  if (origin === artifactOrigin) return 'artifact';
  const studioOrigin = studioPublicOrigin(env, request);
  if (studioOrigin && origin === studioOrigin) return 'studio';
  return 'foreign';
}

export function readUniqueCookie(request, name) {
  const header = request?.headers?.get?.('cookie');
  if (typeof header !== 'string' || !header || header.length > 8192) return null;
  let found = null;
  let count = 0;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    count += 1;
    found = part.slice(index + 1).trim();
  }
  if (count !== 1 || !RUNTIME_GRANT_ID.test(found ?? '')) return null;
  return found;
}

export function runtimeGrantCookie(name, grantId, maxAgeSeconds = 900) {
  return name + '=' + grantId + '; Path=/; Max-Age=' + maxAgeSeconds + '; HttpOnly; Secure; SameSite=None';
}

export function artifactRouteAllowed(pathname) {
  return pathname.startsWith('/v1/projects/') &&
    (pathname.includes('/artifacts/') || pathname.includes('/preview-file/') ||
      pathname.includes('/artifact-launch') || pathname.includes('/preview-launch'));
}

export function rawRequestPath(requestUrl) {
  if (typeof requestUrl !== 'string' || !requestUrl) return '';
  const withoutHash = requestUrl.split('#')[0];
  const withoutQuery = withoutHash.split('?')[0];
  const scheme = withoutQuery.indexOf('://');
  if (scheme < 0) return withoutQuery.startsWith('/') ? withoutQuery : '';
  const pathStart = withoutQuery.indexOf('/', scheme + 3);
  return pathStart < 0 ? '/' : withoutQuery.slice(pathStart);
}

export function artifactPathNeedsCanonicalCheck(pathname) {
  return typeof pathname === 'string' && (
    pathname.includes('/artifacts/') || pathname.includes('/preview-file/') ||
    pathname.includes('/artifact-launch') || pathname.includes('/preview-launch')
  );
}

export function nonCanonicalArtifactPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return true;
  return pathname.includes('//') || pathname.includes('\\') || /%(?:2e|2f|5c)/i.test(pathname) ||
    pathname.split('/').some(part => part === '.' || part === '..');
}

function decodedArtifactPath(pathname) {
  let path = String(pathname ?? '');
  for (let step = 0; step < 4; step += 1) {
    if (!path.includes('%')) return path;
    let next;
    try { next = decodeURIComponent(path); }
    catch { return null; }
    if (next === path) return null;
    path = next;
  }
  return path.includes('%') ? null : path;
}

export function rejectNonCanonicalArtifactRequest(request) {
  const rawPath = rawRequestPath(request?.url);
  if (!artifactPathNeedsCanonicalCheck(rawPath)) return false;
  if (nonCanonicalArtifactPath(rawPath)) return true;
  const decoded = decodedArtifactPath(rawPath.replace(/\\/g, '/'));
  return decoded == null || nonCanonicalArtifactPath(decoded);
}
