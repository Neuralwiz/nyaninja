import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { previewCdnCspSources } from '../build/preview-cdn.mjs';
import { coordinator, errorResponse, response } from './repair-control-http.mjs';
import { projectAccessKeyFromRequest } from './project-access.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { delegatedAgentGrantFromRequest } from './delegated-agent-grant-store.mjs';
import {
  ARTIFACT_GRANT_COOKIE,
  PREVIEW_GRANT_COOKIE,
  RUNTIME_GRANT_ID,
  artifactPublicOrigin,
  readUniqueCookie,
  requestOrigin,
  runtimeGrantCookie,
  studioPublicOrigin
} from './artifact-access.mjs';
import { godotArtifactServingCsp, isGodotWebArtifactManifest } from '../adapters/game/godot-web-runtime.mjs';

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

export function readArtifactGrantCookie(request) {
  return readUniqueCookie(request, ARTIFACT_GRANT_COOKIE);
}

export function readPreviewGrantCookie(request) {
  return readUniqueCookie(request, PREVIEW_GRANT_COOKIE);
}

function frameAncestors(request, env) {
  return studioPublicOrigin(env, request) ?? "'none'";
}

const NAVIGATION_GUARD = `<script>(()=>{const local=value=>{try{return new URL(value,location.href).origin===location.origin}catch{return false}};if(window.navigation)navigation.addEventListener("navigate",event=>{if(!local(event.destination.url))event.preventDefault()});const open=window.open.bind(window);window.open=(url,...rest)=>local(url)?open(url,...rest):null})();</script>`;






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
  // A damaged or stale workspace cursor must not keep a preview request alive.
  // Normal 256 KiB previews need far fewer than this many 24k-character reads.
  for (let reads = 0; reads < 128; reads++) {
    const part = await project.readWorkspaceFile({ path, offset, maxChars: 24_000 });
    if (!part) return null;
    if (typeof part.content !== 'string') throw new Error('PROJECT_PREVIEW_READ_INVALID');
    content += part.content;
    if (new TextEncoder().encode(content).byteLength > maxBytes) throw new Error('PROJECT_PREVIEW_FILE_TOO_LARGE');
    if (part.nextOffset == null) return content;
    if (!part.content.length || !Number.isSafeInteger(part.nextOffset) || part.nextOffset <= offset) {
      throw new Error('PROJECT_PREVIEW_READ_NO_PROGRESS');
    }
    offset = part.nextOffset;
  }
  throw new Error('PROJECT_PREVIEW_READ_LIMIT_EXCEEDED');
}
function previewCorsHeaders(request) {
  const origin = request.headers.get('origin');
  const headers = { 'vary': 'Origin', 'cross-origin-resource-policy': 'same-origin' };
  if (origin && origin === new URL(request.url).origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
    headers['access-control-allow-methods'] = 'GET, HEAD, OPTIONS';
    headers['access-control-allow-headers'] = 'content-type';
  }
  return headers;
}

async function readLaunchCode(request) {
  if (request.method !== 'POST') return null;
  const type = request.headers.get('content-type') ?? '';
  try {
    if (type.includes('application/json')) {
      const body = await request.json();
      return RUNTIME_GRANT_ID.test(body?.code ?? '') ? body.code : null;
    }
    const text = await request.text();
    const params = new URLSearchParams(text);
    const code = params.get('code');
    return RUNTIME_GRANT_ID.test(code ?? '') ? code : null;
  } catch {
    return null;
  }
}

function launchRedeemOriginAllowed(request, env) {
  const studioOrigin = studioPublicOrigin(env, request);
  const origin = request.headers.get('origin');
  const site = String(request.headers.get('sec-fetch-site') ?? '').toLowerCase();
  if (!studioOrigin || origin !== studioOrigin) return false;
  return site === 'same-site' || site === 'cross-site';
}

export async function consumeRuntimeLaunchRequest(projectId, request, env, kind) {
  const artifactOrigin = artifactPublicOrigin(env);
  if (!artifactOrigin || requestOrigin(request) !== artifactOrigin) {
    return response(404, { ok: false, error: 'NOT_FOUND' });
  }
  if (request.method !== 'POST') return response(405, { ok: false, error: 'RUNTIME_LAUNCH_POST_REQUIRED' });
  if (!launchRedeemOriginAllowed(request, env)) {
    return response(403, { ok: false, error: 'RUNTIME_LAUNCH_ORIGIN_REJECTED' });
  }
  const code = await readLaunchCode(request);
  if (!code) return response(401, { ok: false, error: 'RUNTIME_LAUNCH_REQUIRED' });
  let consumed;
  try {
    consumed = await coordinator(env, projectId).consumeRuntimeLaunch({ projectId, code });
  } catch {
    return response(503, { ok: false, error: 'RUNTIME_LAUNCH_STORE_UNAVAILABLE' });
  }
  if (!consumed?.authorized || consumed.kind !== kind || typeof consumed.grantId !== 'string') {
    return response(401, { ok: false, error: 'RUNTIME_LAUNCH_DENIED' });
  }
  const cleanPath = kind === 'artifact'
    ? '/v1/projects/' + encodeURIComponent(projectId) + '/artifacts/' + consumed.artifactDigest + '/' +
      consumed.path.split('/').map(encodeURIComponent).join('/')
    : '/v1/projects/' + encodeURIComponent(projectId) + '/preview-file/' +
      consumed.path.split('/').map(encodeURIComponent).join('/');
  return new Response(null, {
    status: 303,
    headers: {
      location: cleanPath,
      'set-cookie': runtimeGrantCookie(kind === 'artifact' ? ARTIFACT_GRANT_COOKIE : PREVIEW_GRANT_COOKIE, consumed.grantId),
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer'
    }
  });
}
export async function serveOwnerPreviewAsset(projectId, filePath, request, env, project) {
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
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'
    }});
  } catch { return response(503, { ok: false, error: 'PROJECT_ASSET_READ_FAILED' }); }
}

export async function serveProjectPreviewFile(projectId, encodedPath, request, env) {
  let filePath;
  try { filePath = decodeURIComponent(encodedPath); }
  catch { return response(400, { ok: false, error: 'PROJECT_PREVIEW_PATH_INVALID' }); }
  if (!filePath || filePath.split('/').some(part => !part || part === '.' || part === '..')) {
    return response(404, { ok: false, error: 'PROJECT_PREVIEW_FILE_NOT_FOUND' });
  }
  const grantId = readPreviewGrantCookie(request);
  if (!grantId) return response(401, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_REQUIRED' });
  let project;
  let capabilityToken;
  try {
    project = coordinator(env, projectId);
    const grant = await project.authorizeRuntimeGrant({ projectId, grantId, kind: 'preview' });
    if (!grant?.authorized || typeof grant.capabilityToken !== 'string') {
      return response(401, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_INVALID_OR_EXPIRED' });
    }
    capabilityToken = grant.capabilityToken;
    const capability = await project.authorizeProjectPreviewCapability({ projectId, token: capabilityToken });
    if (!capability?.authorized) return response(401, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_INVALID_OR_EXPIRED' });
  } catch {
    return response(503, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_STORE_UNAVAILABLE' });
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: previewCorsHeaders(request) });
  let content;
  try { content = await readCompleteWorkspaceText(project, filePath); }
  catch (error) { return errorResponse(error); }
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
  const previewFileBase = '/v1/projects/' + encodeURIComponent(projectId) + '/preview-file/';
  if (contentType.startsWith('text/css')) {
    content = content
      .replace(/url\((\s*["']?)\/(?!\/)/gi, (_match, prefix) => 'url(' + prefix + previewFileBase)
      .replace(/(@import\s+["'])\/(?!\/)/gi, (_match, prefix) => prefix + previewFileBase);
  } else if (contentType.startsWith('text/html')) {
    return renderWorkspacePreviewHtml(projectId, content, request, env);
  }
  return new Response(content, {
    status: 200,
    headers: {
      'content-type': contentType, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...previewCorsHeaders(request),
      'content-security-policy': "default-src 'none'; connect-src 'none'; object-src 'none'; frame-ancestors " + frameAncestors(request, env)
    }
  });
}


export async function serveBuildArtifact(projectId, artifactDigest, artifactPath, env, request) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest) || !artifactPath ||
      artifactPath.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' });
  }
  const grantId = readArtifactGrantCookie(request);
  if (!grantId) return response(401, { ok: false, error: 'BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED' });
  let grant;
  try {
    grant = await coordinator(env, projectId).authorizeRuntimeGrant({
      projectId, grantId, kind: 'artifact', artifactDigest
    });
  } catch {
    return response(503, { ok: false, error: 'BUILD_ARTIFACT_STORE_UNAVAILABLE' });
  }
  const token = grant?.authorized ? grant.capabilityToken : null;
  const executionNamespaceId = artifactNamespaceFromToken(token, projectId, artifactDigest);
  if (!executionNamespaceId || grant?.executionNamespaceId !== executionNamespaceId) {
    return response(401, { ok: false, error: 'BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED' });
  }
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
      const baseTag = '<base href="' + artifactBasePath + '">' + NAVIGATION_GUARD;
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
      if (isGodotWebArtifactManifest(result.manifest)) {
        try {
          headers['content-security-policy'] = godotArtifactServingCsp({
            runtimeOrigin: artifactOrigin,
            studioOrigin: studioPublicOrigin(env, request),
            artifactBaseUrl: artifactConnectSrc
          });
        } catch {
          return response(503, { ok: false, error: 'GODOT_ARTIFACT_CSP_UNAVAILABLE' });
        }
      } else {
        headers['content-security-policy'] = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' " + artifactOrigin + " " + previewCdnCspSources() + "; style-src 'self' 'unsafe-inline' " + artifactOrigin + " " + previewCdnCspSources() + "; img-src data: blob: " + artifactConnectSrc + "; font-src 'self' data: " + artifactConnectSrc + " https://fonts.gstatic.com; media-src data: blob: " + artifactConnectSrc + "; connect-src " + artifactConnectSrc + "; form-action 'none'; base-uri " + artifactOrigin + "; object-src 'none'; frame-ancestors " + frameAncestors(request, env);
      }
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
export async function issuePreviewLaunch(projectId, request, env) {
  const artifactOrigin = artifactPublicOrigin(env);
  if (!artifactOrigin) return response(503, { ok: false, error: 'ARTIFACT_ORIGIN_REQUIRED' });
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  let previewCapability;
  try {
    previewCapability = await access.project.issueProjectPreviewCapability({
      projectId, projectKey: access.projectKey
    });
  } catch { return response(503, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_ISSUE_FAILED' }); }
  if (!previewCapability || !/^[A-Za-z0-9_-]{43}$/.test(previewCapability.token ?? '')) {
    return response(503, { ok: false, error: 'PROJECT_PREVIEW_CAPABILITY_UNAVAILABLE' });
  }
  let launch;
  try {
    launch = await access.project.issueRuntimeLaunch({
      projectId, kind: 'preview', capabilityToken: previewCapability.token, path: 'index.html'
    });
  } catch { return response(503, { ok: false, error: 'RUNTIME_LAUNCH_ISSUE_FAILED' }); }
  return response(200, {
    ok: true,
    action: artifactOrigin + '/v1/projects/' + encodeURIComponent(projectId) + '/preview-launch',
    code: launch.code,
    expiresAt: launch.expiresAt
  });
}

export async function issueArtifactLaunch(projectId, artifactDigest, request, env) {
  const artifactOrigin = artifactPublicOrigin(env);
  if (!artifactOrigin) return response(503, { ok: false, error: 'ARTIFACT_ORIGIN_REQUIRED' });
  if (!/^[a-f0-9]{64}$/.test(artifactDigest)) return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' });
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const agent = executionAgentForProject(env, projectId, access.projectKey);
  if (!agent || typeof agent.createBuildArtifactPreviewCapability !== 'function') {
    return response(503, { ok: false, error: 'BUILD_ARTIFACT_STORE_UNAVAILABLE' });
  }
  const executionNamespaceId = executionNamespaceFor(projectId, access.projectKey);
  let capability;
  try {
    capability = await agent.createBuildArtifactPreviewCapability({ projectId, executionNamespaceId, artifactDigest });
  } catch {
    return response(503, { ok: false, error: 'BUILD_ARTIFACT_CAPABILITY_UNAVAILABLE' });
  }
  if (!capability?.token) return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' });
  let entrypoint = 'dist/index.html';
  try {
    const body = await request.json();
    if (typeof body?.path === 'string' && body.path) entrypoint = body.path;
  } catch {}
  if (entrypoint.split('/').some(part => !part || part === '.' || part === '..')) {
    return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' });
  }
  let launch;
  try {
    launch = await access.project.issueRuntimeLaunch({
      projectId, kind: 'artifact', artifactDigest, executionNamespaceId,
      capabilityToken: capability.token, path: entrypoint
    });
  } catch { return response(503, { ok: false, error: 'RUNTIME_LAUNCH_ISSUE_FAILED' }); }
  return response(200, {
    ok: true,
    action: artifactOrigin + '/v1/projects/' + encodeURIComponent(projectId) + '/artifact-launch',
    code: launch.code,
    expiresAt: launch.expiresAt
  });
}

export async function redeemBrowserArtifactGrant(projectId, {
  artifactDigest, executionNamespaceId, capabilityToken, path
}, env) {
  const artifactOrigin = artifactPublicOrigin(env);
  if (!artifactOrigin) return null;
  const project = coordinator(env, projectId);
  const launch = await project.issueRuntimeLaunch({
    projectId, kind: 'artifact', artifactDigest, executionNamespaceId, capabilityToken, path
  });
  const consumed = await project.consumeRuntimeLaunch({ projectId, code: launch.code });
  if (!consumed?.authorized || consumed.artifactDigest !== artifactDigest || typeof consumed.grantId !== 'string') return null;
  return {
    artifactOrigin,
    grantId: consumed.grantId,
    cleanUrl: artifactOrigin + '/v1/projects/' + encodeURIComponent(projectId) + '/artifacts/' + artifactDigest + '/' +
      path.split('/').map(encodeURIComponent).join('/')
  };
}

export function artifactGrantBrowserBootstrap(grant) {
  return `async () => {
    await browser.cdp({ method: 'Network.enable', sessionId: 'active' });
    const written = await browser.cdp({ method: 'Network.setCookie', sessionId: 'active', params: {
      name: '__Host-nyaninja_artifact',
      value: ${JSON.stringify(grant.grantId)},
      url: ${JSON.stringify(grant.artifactOrigin + '/')},
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'None'
    }});
    if (written?.result?.success === false) throw new Error('ARTIFACT_GRANT_COOKIE_REJECTED');
    return { type: 'artifact_grant_ready' };
  }`;
}

export async function serveProjectPreview(projectId, request, env) {
  return issuePreviewLaunch(projectId, request, env);
}

function renderWorkspacePreviewHtml(projectId, html, request, env) {
  const previewFileBase = '/v1/projects/' + encodeURIComponent(projectId) + '/preview-file/';
  const previewOrigin = new URL(request.url).origin;
  html = html.replace(/((?:src|href|poster)\s*=\s*["'])\/(?!\/)/gi,
    (_match, prefix) => prefix + previewFileBase);
  html = html.replace(/<(script|link)\b([^>]*)>/gi, (match, tag, attrs) => {
    if (/\bcrossorigin=/i.test(attrs)) return match;
    const url = attrs.match(/\b(?:src|href)=["']([^"']+)["']/i)?.[1] ?? '';
    if (!url || (/^https?:\/\//i.test(url) && !url.includes('/preview-file/'))) return match;
    return '<' + tag + attrs + ' crossorigin="use-credentials">';
  });
  const baseTag = '<base href="' + previewFileBase + '">' + NAVIGATION_GUARD;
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
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline' " + previewOrigin + " " + previewCdnCspSources() + "; style-src 'self' 'unsafe-inline' " + previewOrigin + " " + previewCdnCspSources() + "; img-src 'self' data: blob: " + previewOrigin + "; font-src 'self' data: " + previewOrigin + " https://fonts.gstatic.com; media-src 'self' data: blob: " + previewOrigin + "; connect-src 'none'; form-action 'none'; base-uri " + previewOrigin + "; object-src 'none'; frame-ancestors " + frameAncestors(request, env)
    }
  });
}
