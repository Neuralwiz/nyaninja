import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { previewCdnCspSources } from '../build/preview-cdn.mjs';
import { coordinator, errorResponse, response } from './repair-control-http.mjs';
import { projectAccessKeyFromRequest } from './project-access.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { delegatedAgentGrantFromRequest } from './delegated-agent-grant-store.mjs';

export function executionNamespaceFor(projectId, projectKey) {
  return 'exec-' + createHash('sha256').update(projectId + ':' + projectKey).digest('hex');
}
export function executionAgentForProject(env, projectId, projectKey) {
  if (typeof projectKey !== 'string' || typeof env.NYANINJA_EXECUTION?.getByName !== 'function') return null;
  return env.NYANINJA_EXECUTION.getByName(executionNamespaceFor(projectId, projectKey));
}


const BUILD_ARTIFACT_TOKEN_TTL_MS = 15 * 60 * 1000;


export function buildArtifactCapabilityPayload(token, projectId, artifactDigest) {
  if (typeof token !== 'string' || token.length > 1200) return null;
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra !== undefined) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); }
  catch { return null; }
  if (payload?.v !== 1 || payload.projectId !== projectId ||
      payload.artifactDigest !== artifactDigest ||
      typeof payload.executionNamespaceId !== 'string' ||
      !/^exec-[a-f0-9]{64}$/.test(payload.executionNamespaceId) ||
      !Number.isSafeInteger(payload.expiresAt)) return null;
  return payload;
}

function artifactNamespaceFromToken(token, projectId, artifactDigest) {
  const payload = buildArtifactCapabilityPayload(token, projectId, artifactDigest);
  if (!payload || payload.expiresAt <= Date.now() ||
      payload.expiresAt > Date.now() + BUILD_ARTIFACT_TOKEN_TTL_MS + 30_000) return null;
  return payload.executionNamespaceId;
}

export function isArtifactCapabilityToken(value) {
  return typeof value === 'string' && value.length >= 20 && value.length <= 1200 &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

export function artifactCapabilityCookieName(artifactDigest) {
  return 'nyaninja_artifact_' + artifactDigest;
}

export function readArtifactCapabilityCookie(request, artifactDigest) {
  const header = request?.headers?.get?.('cookie');
  if (typeof header !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) return null;
  const name = artifactCapabilityCookieName(artifactDigest);
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    return isArtifactCapabilityToken(value) ? value : null;
  }
  return null;
}

function artifactCapabilityCookie(projectId, artifactDigest, token) {
  return artifactCapabilityCookieName(artifactDigest) + '=' + token +
    '; Path=/v1/projects/' + encodeURIComponent(projectId) + '/artifacts/' + artifactDigest +
    '/; Max-Age=900; HttpOnly; Secure; SameSite=None';
}






const PREVIEW_MIME = Object.freeze({
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
  woff: 'font/woff', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8'
});
export async function readCompleteWorkspaceText(project, path, maxBytes = 256 * 1024) {
  let content = '', offset = 0;
  while (true) {
    const part = await project.readWorkspaceFile({ path, offset, maxChars: 24_000 });
    if (!part) return null;
    content += part.content;
    if (new TextEncoder().encode(content).byteLength > maxBytes) throw new Error('PROJECT_PREVIEW_FILE_TOO_LARGE');
    if (part.nextOffset == null) return content;
    offset = part.nextOffset;
  }
}
function previewCorsHeaders(request) {
  const origin = request.headers.get('origin');
  const headers = { 'vary': 'Origin', 'cross-origin-resource-policy': 'cross-origin' };
  if (origin === 'null') {
    headers['access-control-allow-origin'] = 'null';
    headers['access-control-allow-credentials'] = 'true';
    headers['access-control-allow-methods'] = 'GET, HEAD, OPTIONS';
    headers['access-control-allow-headers'] = 'content-type';
  } else if (origin && origin === new URL(request.url).origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
    headers['access-control-allow-methods'] = 'GET, HEAD, OPTIONS';
    headers['access-control-allow-headers'] = 'content-type';
  }
  return headers;
}
export async function serveProjectPreviewFile(projectId, encodedPath, request, env) {
  let decodedPath;
  try { decodedPath = decodeURIComponent(encodedPath); }
  catch { return response(400, { ok: false, error: 'PROJECT_PREVIEW_PATH_INVALID' }); }
  const [capabilityToken, ...pathParts] = decodedPath.split('/');
  if (!/^[A-Za-z0-9_-]{43}$/.test(capabilityToken ?? '') || !pathParts.length) {
    return response(401, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_REQUIRED' });
  }
  let project;
  try {
    project = coordinator(env, projectId);
    const capability = await project.authorizeProjectPreviewCapability({ projectId, token: capabilityToken });
    if (!capability?.authorized) return response(401, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_INVALID_OR_EXPIRED' });
  } catch {
    return response(503, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_STORE_UNAVAILABLE' });
  }
  const filePath = pathParts.join('/');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: previewCorsHeaders(request) });
  let content = await readCompleteWorkspaceText(project, filePath);
  if (content == null) {
    const assetPath = filePath.startsWith('assets/') ? 'public/' + filePath : filePath;
    if (!assetPath.startsWith('public/assets/')) return response(404, { ok: false, error: 'PROJECT_PREVIEW_FILE_NOT_FOUND' });
    if (typeof env.GAME_ASSETS?.get !== 'function') return response(503, { ok: false, error: 'PROJECT_ASSET_BUCKET_NOT_CONFIGURED' });
    try {
      const asset = await project.getProjectAssetByPath({ projectId, path: assetPath });
      if (!asset) return response(404, { ok: false, error: 'PROJECT_PREVIEW_FILE_NOT_FOUND' });
      const object = await env.GAME_ASSETS.get(asset.objectKey);
      if (!object || object.size !== asset.size || object.customMetadata?.sha256 !== asset.sha256 ||
          object.customMetadata?.projectId !== projectId) return response(503, { ok: false, error: 'PROJECT_ASSET_OBJECT_INTEGRITY_FAILED' });
      return new Response(object.body, { status: 200, headers: {
        'content-type': asset.contentType, 'content-length': String(asset.size),
        'cache-control': 'private, no-store', 'etag': '"' + asset.sha256 + '"',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        ...previewCorsHeaders(request)
      }});
    } catch { return response(503, { ok: false, error: 'PROJECT_ASSET_READ_FAILED' }); }
  }
  const extension = filePath.split('.').pop()?.toLowerCase() ?? 'txt';
  const contentType = PREVIEW_MIME[extension] ?? 'application/octet-stream';
  if (contentType === 'application/octet-stream') return response(415, { ok: false, error: 'PROJECT_PREVIEW_FILE_TYPE_UNSUPPORTED' });
  const previewFileBase = '/v1/projects/' + encodeURIComponent(projectId) +
    '/preview-file/' + capabilityToken + '/';
  if (contentType.startsWith('text/css')) {
    content = content
      .replace(/url\((\s*["']?)\/(?!\/)/gi, (_match, prefix) => 'url(' + prefix + previewFileBase)
      .replace(/(@import\s+["'])\/(?!\/)/gi, (_match, prefix) => prefix + previewFileBase);
  } else if (contentType.startsWith('text/html')) {
    content = content.replace(/((?:src|href|poster)\s*=\s*["'])\/(?!\/)/gi,
      (_match, prefix) => prefix + previewFileBase);
  }
  return new Response(content, {
    status: 200,
    headers: {
      'content-type': contentType, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...previewCorsHeaders(request),
      'content-security-policy': "default-src 'none'; connect-src 'none'; object-src 'none'; frame-ancestors 'self'"
    }
  });
}


export async function serveBuildArtifact(projectId, artifactDigest, token, artifactPath, env, request, { exchange = false } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest) || !artifactPath ||
      artifactPath.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' });
  }
  const executionNamespaceId = artifactNamespaceFromToken(token, projectId, artifactDigest);
  if (!executionNamespaceId) return response(401, { ok: false, error: 'BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED' });
  if (typeof env.NYANINJA_EXECUTION?.getByName !== 'function') {
    return response(503, { ok: false, error: 'BUILD_ARTIFACT_STORE_UNAVAILABLE' });
  }
  const agent = env.NYANINJA_EXECUTION.getByName(executionNamespaceId);
  let result;
  try {
    result = await agent.getBuildArtifactFile({
      artifactDigest, path: artifactPath, projectId, executionNamespaceId, token
    });
  } catch (error) {
    if (String(error?.message ?? '') === 'BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED') {
      return response(401, { ok: false, error: 'BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED' });
    }
    return response(503, { ok: false, error: 'BUILD_ARTIFACT_READ_FAILED' });
  }
  if (!result?.file || !result.bytes) return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' });
  const artifactOrigin = request ? new URL(request.url).origin : null;
  const headers = {
    'content-type': result.file.mediaType || 'application/octet-stream',
    // no-transform keeps Cloudflare from injecting its analytics beacon into the artifact.
    'cache-control': 'private, no-store, no-transform',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...(request ? previewCorsHeaders(request) : {})
  };
  const artifactBasePath = '/v1/projects/' + encodeURIComponent(projectId) +
    '/artifacts/' + artifactDigest + '/' +
    artifactPath.slice(0, artifactPath.lastIndexOf('/') + 1);
  if (exchange && (result.file.mediaType === 'text/html; charset=utf-8' || artifactPath.endsWith('.html'))) {
    const cleanPath = '/v1/projects/' + encodeURIComponent(projectId) + '/artifacts/' + artifactDigest + '/' +
      artifactPath.split('/').map(encodeURIComponent).join('/');
    return new Response(null, {
      status: 302,
      headers: {
        location: cleanPath,
        'set-cookie': artifactCapabilityCookie(projectId, artifactDigest, token),
        'cache-control': 'private, no-store, no-transform',
        'referrer-policy': 'no-referrer'
      }
    });
  }
  if (result.file.mediaType === 'text/html; charset=utf-8' ||
      result.file.mediaType === 'text/css; charset=utf-8') {
    let textContent;
    try { textContent = new TextDecoder().decode(new Uint8Array(result.bytes)); }
    catch { return response(500, { ok: false, error: 'BUILD_ARTIFACT_TEXT_INVALID' }); }
    if (result.file.mediaType === 'text/html; charset=utf-8') {
      textContent = textContent.replace(
        /((?:src|href|poster)\s*=\s*["'])\/(?!\/)/gi,
        (_match, prefix) => prefix + artifactBasePath
      );
      const baseTag = '<base href="' + artifactBasePath + '">';
      if (/<base\b/i.test(textContent)) textContent = textContent.replace(/<base\b[^>]*>/i, baseTag);
      else if (/<head(?:\s[^>]*)?>/i.test(textContent)) textContent = textContent.replace(/<head(?:\s[^>]*)?>/i, match => match + baseTag);
      else textContent = baseTag + textContent;
      if (!textContent.includes('nyaninja.preview.ready')) {
        const bridge = `<script>
(() => {
  const reportError = (kind, message, file = null, line = null, column = null) => {
    parent.postMessage({ type: 'nyaninja.preview.runtime_error', kind,
      message: String(message || 'Unknown runtime error').slice(0, 1000),
      file: typeof file === 'string' ? file.slice(0, 240) : null,
      line: Number.isInteger(line) ? line : null,
      column: Number.isInteger(column) ? column : null }, '*');
  };
  addEventListener('error', event => reportError('uncaught_exception', event.message, event.filename, event.lineno, event.colno));
  addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    reportError('unhandled_rejection', reason instanceof Error ? reason.message : String(reason));
  });
  const report = (captureId = null) => {
    const source = document.querySelector('canvas');
    parent.postMessage({ type: 'nyaninja.preview.ready', artifact: true,
      hasCanvas: Boolean(source && source.width && source.height), title: document.title }, '*');
    if (!source || !source.width || !source.height) {
      if (captureId) parent.postMessage({ type: 'nyaninja.preview.capture_failed', artifact: true, captureId }, '*');
      return;
    }
    try {
      const scale = Math.min(1, 960 / source.width, 540 / source.height);
      const capture = document.createElement('canvas');
      capture.width = Math.max(1, Math.round(source.width * scale));
      capture.height = Math.max(1, Math.round(source.height * scale));
      capture.getContext('2d').drawImage(source, 0, 0, capture.width, capture.height);
      parent.postMessage({ type: 'nyaninja.preview.screenshot', captureId,
        image: capture.toDataURL('image/jpeg', 0.72), width: capture.width, height: capture.height }, '*');
    } catch { parent.postMessage({ type: 'nyaninja.preview.capture_failed', artifact: true, captureId }, '*'); }
  };
  addEventListener('load', () => setTimeout(report, 900), { once: true });
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'nyaninja.preview.capture') return;
    const id = event.data.captureId;
    if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))) return;
    report(id ?? null);
  });
})();
</script>`;
        const bodyEnd = textContent.toLowerCase().lastIndexOf('</body>');
        textContent = bodyEnd >= 0
          ? textContent.slice(0, bodyEnd) + bridge + textContent.slice(bodyEnd)
          : textContent + bridge;
      }
      headers['content-type'] = 'text/html; charset=utf-8';
      const artifactConnectSrc = artifactOrigin && artifactBasePath.endsWith('/')
        ? artifactOrigin + artifactBasePath
        : "'none'";
      headers['content-security-policy'] = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' " + artifactOrigin + " " + previewCdnCspSources() + "; style-src 'self' 'unsafe-inline' " + artifactOrigin + " " + previewCdnCspSources() + "; img-src data: blob: " + artifactConnectSrc + "; font-src 'self' data: " + artifactConnectSrc + " https://fonts.gstatic.com; media-src data: blob: " + artifactConnectSrc + "; connect-src " + artifactConnectSrc + "; form-action 'none'; base-uri " + artifactOrigin + "; object-src 'none'; frame-ancestors 'self'";
    } else {
      textContent = textContent
        .replace(/url\((\s*["']?)\/(?!\/)/gi, (_match, prefix) => 'url(' + prefix + artifactBasePath)
        .replace(/(@import\s+["'])\/(?!\/)/gi, (_match, prefix) => prefix + artifactBasePath);
    }
    return new Response(textContent, { status: 200, headers });
  }
  return new Response(new Uint8Array(result.bytes), { status: 200, headers });
}

export async function authorizeProjectPreview(request, projectId, env) {
  const projectKey = projectAccessKeyFromRequest(request, projectId) ??
    await resolveWorkspaceProjectKey(request, env, projectId);
  if (!projectKey) return { response: response(401, { ok: false, error: 'PROJECT_ACCESS_COOKIE_REQUIRED' }) };
  let project;
  try {
    project = coordinator(env, projectId);
    const access = await project.authorizeProjectAccess({ projectId, projectKey });
    if (!access?.authorized) return { response: response(403, { ok: false, error: 'PROJECT_ACCESS_DENIED' }) };
  } catch {
    return { response: response(503, { ok: false, error: 'PROJECT_ACCESS_STORE_UNAVAILABLE' }) };
  }
  return { project, projectKey };
}
export async function authorizeProjectOrGrant(request, projectId, env, scope) {
  const rawGrant = request.headers.get('x-nyaninja-agent-grant');
  if (rawGrant != null && !/^[a-f0-9]{64}$/.test(rawGrant)) {
    return { response: response(400, { ok: false, error: 'DELEGATED_AGENT_GRANT_INVALID' }) };
  }
  const grantToken = delegatedAgentGrantFromRequest(request);
  if (!grantToken) return authorizeProjectPreview(request, projectId, env);
  try {
    const project = coordinator(env, projectId);
    const access = await project.authorizeDelegatedAgentGrant({ projectId, grantToken, scope, depth: 1 });
    if (!access?.authorized) {
      return { response: response(403, { ok: false, error: access?.reason || 'DELEGATED_AGENT_GRANT_DENIED' }) };
    }
    return { project, grant: access.grant };
  } catch {
    return { response: response(503, { ok: false, error: 'PROJECT_ACCESS_STORE_UNAVAILABLE' }) };
  }
}
export async function serveProjectPreview(projectId, request, env) {
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const project = access.project;
  let previewCapability;
  try {
    previewCapability = await project.issueProjectPreviewCapability({
      projectId, projectKey: access.projectKey
    });
  } catch { return response(503, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_ISSUE_FAILED' }); }
  if (!previewCapability || !/^[A-Za-z0-9_-]{43}$/.test(previewCapability.token ?? '')) {
    return response(503, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_UNAVAILABLE' });
  }
  const previewFileBase = '/v1/projects/' + encodeURIComponent(projectId) +
    '/preview-file/' + previewCapability.token + '/';
  const previewOrigin = new URL(request.url).origin;
  let html;
  try { html = await readCompleteWorkspaceText(project, 'index.html'); }
  catch (error) { return errorResponse(error); }
  if (html == null) return response(404, { ok: false, error: 'PROJECT_PREVIEW_NOT_FOUND' });
  html = html.replace(/((?:src|href|poster)\s*=\s*["'])\/(?!\/)/gi,
    (_match, prefix) => prefix + previewFileBase);
  html = html.replace(/<(script|link)\b([^>]*)>/gi, (match, tag, attrs) => {
    if (/\bcrossorigin=/i.test(attrs)) return match;
    const url = attrs.match(/\b(?:src|href)=["']([^"']+)["']/i)?.[1] ?? '';
    if (!url || (/^https?:\/\//i.test(url) && !url.includes('/preview-file/'))) return match;
    return '<' + tag + attrs + ' crossorigin="use-credentials">';
  });
  const baseTag = '<base href="' + previewFileBase + '">';
  if (/<base\b/i.test(html)) html = html.replace(/<base\b[^>]*>/i, baseTag);
  else if (/<head(?:\s[^>]*)?>/i.test(html)) html = html.replace(/<head(?:\s[^>]*)?>/i, match => match + baseTag);
  else html = baseTag + html;
  const bridge = `<script>
(() => {
  const reportError = (kind, message, file = null, line = null, column = null) => {
    parent.postMessage({
      type: 'nyaninja.preview.runtime_error',
      kind,
      message: String(message || 'Unknown runtime error').slice(0, 1000),
      file: typeof file === 'string' ? file.slice(0, 240) : null,
      line: Number.isInteger(line) ? line : null,
      column: Number.isInteger(column) ? column : null
    }, '*');
  };
  addEventListener('error', event => reportError(
    'uncaught_exception', event.message, event.filename, event.lineno, event.colno
  ));
  addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    reportError('unhandled_rejection', reason instanceof Error ? reason.message : String(reason));
  });
  const report = (captureId = null) => {
    try {
      const source = document.querySelector('canvas');
      if (!source || !source.width || !source.height) {
        parent.postMessage({ type: 'nyaninja.preview.ready', hasCanvas: false }, '*');
        if (captureId) parent.postMessage({ type: 'nyaninja.preview.capture_failed', captureId }, '*');
        return;
      }
      const scale = Math.min(1, 960 / source.width, 540 / source.height);
      const capture = document.createElement('canvas');
      capture.width = Math.max(1, Math.round(source.width * scale));
      capture.height = Math.max(1, Math.round(source.height * scale));
      capture.getContext('2d').drawImage(source, 0, 0, capture.width, capture.height);
      parent.postMessage({
        type: 'nyaninja.preview.screenshot', captureId,
        image: capture.toDataURL('image/jpeg', 0.72),
        width: capture.width,
        height: capture.height
      }, '*');
    } catch {
      parent.postMessage({ type: 'nyaninja.preview.capture_failed', captureId }, '*');
    }
  };
  addEventListener('load', () => setTimeout(report, 900), { once: true });
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'nyaninja.preview.capture') return;
    const id = event.data.captureId;
    if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))) return;
    report(id ?? null);
  });
})();
</script>`;
  const bodyEnd = html.toLowerCase().lastIndexOf('</body>');
  html = bodyEnd >= 0 ? html.slice(0, bodyEnd) + bridge + html.slice(bodyEnd) : html + bridge;
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store, no-cache, must-revalidate, no-transform',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline' " + previewOrigin + " " + previewCdnCspSources() + "; style-src 'self' 'unsafe-inline' " + previewOrigin + " " + previewCdnCspSources() + "; img-src 'self' data: blob: " + previewOrigin + "; font-src 'self' data: " + previewOrigin + " https://fonts.gstatic.com; media-src 'self' data: blob: " + previewOrigin + "; connect-src 'none'; form-action 'none'; base-uri " + previewOrigin + "; object-src 'none'; frame-ancestors 'self'"
    }
  });
}
