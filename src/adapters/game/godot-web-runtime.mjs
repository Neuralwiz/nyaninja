import { createHash } from 'node:crypto';
import { runArtifactPlaytest } from './artifact-playtest.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]{1,240}$/;
const REQUIRED_EXPORT_FILES = Object.freeze(['index.html']);
const MIME_BY_EXTENSION = Object.freeze({
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.pck': 'application/octet-stream',
  '.png': 'image/png',
  '.json': 'application/json'
});

function extension(path) {
  const match = /\.[a-z0-9]+$/i.exec(path);
  return match?.[0].toLowerCase() ?? '';
}

function normalizeFiles(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 2000) throw new Error('GODOT_EXPORT_FILES_INVALID');
  const seen = new Set();
  return files.map(file => {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || !SAFE_FILE.test(file.path) ||
        file.path.includes('\\') || file.path.startsWith('./') || file.path.split('/').some(part => part === '.' || part === '..')) {
      throw new Error('GODOT_EXPORT_PATH_INVALID');
    }
    const path = file.path;
    if (seen.has(path)) throw new Error('GODOT_EXPORT_PATH_DUPLICATE');
    seen.add(path);
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > 512 * 1024 * 1024) throw new Error('GODOT_EXPORT_FILE_SIZE_INVALID');
    if (file.sha256 != null && (typeof file.sha256 !== 'string' || !SHA256.test(file.sha256))) throw new Error('GODOT_EXPORT_FILE_DIGEST_INVALID');
    return { path, size: file.size, sha256: file.sha256 ?? null, mimeType: file.mimeType ?? MIME_BY_EXTENSION[extension(path)] ?? 'application/octet-stream' };
  });
}

/**
 * Validates a Godot 4 HTML5 export inventory before it is published to a browser runtime.
 * This is metadata validation, not proof that the uploaded bytes match the supplied digests.
 */
export function validateGodotWebExport({
  files,
  entrypoint = 'index.html',
  renderer = 'gl_compatibility',
  threaded = false,
  godotMajor = 4,
  maxTotalBytes = 256 * 1024 * 1024
} = {}) {
  const normalized = normalizeFiles(files);
  if (!REQUIRED_EXPORT_FILES.includes(entrypoint) || !normalized.some(file => file.path === entrypoint)) throw new Error('GODOT_EXPORT_ENTRYPOINT_MISSING');
  if (godotMajor !== 4) throw new Error('GODOT_VERSION_UNSUPPORTED');
  if (renderer !== 'gl_compatibility') throw new Error('GODOT_WEB_RENDERER_UNSUPPORTED');
  if (typeof threaded !== 'boolean') throw new Error('GODOT_THREAD_MODE_INVALID');
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 || maxTotalBytes > 1024 * 1024 * 1024) throw new Error('GODOT_EXPORT_BUDGET_INVALID');

  const totalBytes = normalized.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > maxTotalBytes) throw new Error('GODOT_EXPORT_BUDGET_EXCEEDED');
  const js = normalized.filter(file => extension(file.path) === '.js');
  const wasm = normalized.filter(file => extension(file.path) === '.wasm');
  const pck = normalized.filter(file => extension(file.path) === '.pck');
  if (js.length !== 1 || wasm.length !== 1 || pck.length !== 1) throw new Error('GODOT_EXPORT_RUNTIME_FILES_INVALID');
  if (wasm[0].mimeType !== 'application/wasm') throw new Error('GODOT_EXPORT_WASM_MIME_INVALID');
  if (threaded) throw new Error('GODOT_WEB_THREADS_REQUIRE_ISOLATED_RUNTIME');

  const canonicalInventory = normalized.slice().sort((a, b) => a.path.localeCompare(b.path));
  const inventoryDigest = createHash('sha256').update(JSON.stringify(canonicalInventory)).digest('hex');
  return Object.freeze({
    status: 'metadata_validated',
    engine: 'godot',
    godotMajor,
    renderer,
    platform: 'web',
    threaded: false,
    entrypoint,
    loader: js[0].path,
    wasm: wasm[0].path,
    pack: pck[0].path,
    files: canonicalInventory,
    fileCount: canonicalInventory.length,
    totalBytes,
    inventoryDigest
  });
}

export function isGodotWebArtifactManifest(manifest) {
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  const paths = files.map(file => String(file?.path ?? ''));
  return paths.some(path => path === 'index.html' || path.endsWith('/index.html')) &&
    paths.some(path => path.endsWith('.wasm')) &&
    paths.some(path => path.endsWith('.pck'));
}

/** Browser policy for an untrusted game hosted away from the Studio origin. */
export function createGodotBrowserRuntimeProfile({ runtimeOrigin, studioOrigin, allowFullscreen = true } = {}) {
  let runtime;
  let studio;
  try {
    runtime = new URL(runtimeOrigin);
    studio = new URL(studioOrigin);
  } catch {
    throw new Error('GODOT_RUNTIME_ORIGIN_INVALID');
  }
  if (!['https:', 'http:'].includes(runtime.protocol) || !['https:', 'http:'].includes(studio.protocol) ||
      runtime.origin === studio.origin || runtime.username || runtime.password || studio.username || studio.password) {
    throw new Error('GODOT_RUNTIME_ORIGIN_NOT_ISOLATED');
  }
  if (runtime.protocol !== 'https:' && runtime.hostname !== 'localhost') throw new Error('GODOT_RUNTIME_HTTPS_REQUIRED');
  return Object.freeze({
    origin: runtime.origin,
    studioOrigin: studio.origin,
    iframe: Object.freeze({
      sandbox: ['allow-scripts', 'allow-same-origin', 'allow-pointer-lock', ...(allowFullscreen ? ['allow-fullscreen'] : [])].join(' '),
      allow: allowFullscreen ? 'fullscreen; gamepad; autoplay' : 'gamepad; autoplay',
      referrerPolicy: 'no-referrer'
    }),
    responseHeaders: Object.freeze({
      'Content-Security-Policy': "default-src 'self' data: blob:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors " + studio.origin,
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    })
  });
}

/**
 * HTTP CSP for a Godot artifact. Starts from the isolated Godot profile, then
 * keeps the compiled-game serving constraints: path-scoped connect/img/media,
 * no https: sources, no unsafe-eval, and the inline bootstrap Godot actually emits.
 */
export function godotArtifactServingCsp({ runtimeOrigin, studioOrigin, artifactBaseUrl } = {}) {
  const profile = createGodotBrowserRuntimeProfile({ runtimeOrigin, studioOrigin });
  if (typeof artifactBaseUrl !== 'string' || !artifactBaseUrl.startsWith(profile.origin + '/') ||
      artifactBaseUrl.includes('?') || artifactBaseUrl.includes('#') || artifactBaseUrl.includes("'")) {
    throw new Error('GODOT_ARTIFACT_BASE_INVALID');
  }
  const profileCsp = profile.responseHeaders['Content-Security-Policy'];
  if (!profileCsp.includes("'wasm-unsafe-eval'") || profileCsp.includes("'unsafe-eval'") ||
      !profileCsp.includes("worker-src 'self' blob:")) {
    throw new Error('GODOT_RUNTIME_CSP_INVALID');
  }
  return [
    "default-src 'self' data: blob:",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    'connect-src ' + artifactBaseUrl,
    'img-src data: blob: ' + artifactBaseUrl,
    'media-src data: blob: ' + artifactBaseUrl,
    "style-src 'self' 'unsafe-inline'",
    'font-src \'self\' data: ' + artifactBaseUrl,
    "object-src 'none'",
    'base-uri ' + profile.origin,
    "form-action 'none'",
    'frame-ancestors ' + profile.studioOrigin
  ].join('; ');
}


/**
 * Creates a Browser Run program for a Godot artifact. The probe deliberately
 * distinguishes "HTML loaded" from "Godot started": only the explicit
 * window.__NYANINJA_GODOT__ ready handshake can produce engineReady=true.
 */
export function buildGodotBrowserRunCode(artifactUrl, { manifest, startupTimeoutMs = 20000 } = {}) {
  let target;
  try {
    target = new URL(artifactUrl);
    if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password ||
        artifactUrl.length > 4096 || (target.protocol !== 'https:' && target.hostname !== 'localhost')) throw new Error('invalid');
  } catch {
    throw new Error('GODOT_BROWSER_URL_INVALID');
  }
  if (!manifest || manifest.engine !== 'godot' || manifest.platform !== 'web' ||
      !SHA256.test(manifest.inventoryDigest ?? '') || !SHA256.test(manifest.artifactDigest ?? '') ||
      typeof manifest.wasm !== 'string' || typeof manifest.pack !== 'string' ||
      !SAFE_FILE.test(manifest.wasm) || !SAFE_FILE.test(manifest.pack) ||
      !Number.isSafeInteger(startupTimeoutMs) || startupTimeoutMs < 1000 || startupTimeoutMs > 60000) {
    throw new Error('GODOT_BROWSER_MANIFEST_INVALID');
  }
  const installProbe = `(() => {
    if (window.__nyaGodotProbeInstalled) return;
    window.__nyaGodotProbeInstalled = true;
    const state = window.__nyaGodotProbe = { pageErrors: [], consoleErrors: [], resourceErrors: [], contextLost: false };
    const push = (list, value) => { if (list.length < 20) list.push(String(value || 'unknown').slice(0, 300)); };
    addEventListener('error', event => {
      if (event.target && event.target !== window) push(state.resourceErrors, event.target.src || event.target.href || event.target.tagName);
      else push(state.pageErrors, [event.message, event.filename, event.lineno].filter(Boolean).join(' @ '));
    }, true);
    addEventListener('unhandledrejection', event => push(state.pageErrors, event.reason?.stack || event.reason));
    addEventListener('webglcontextlost', event => { state.contextLost = true; event.preventDefault(); }, true);
    const originalError = console.error;
    console.error = function(...args) { push(state.consoleErrors, args.join(' ')); return originalError.apply(this, args); };
  })();`;
  return [
    'async () => {',
    'const call = (method, params = {}, timeoutMs = 10000) => browser.cdp({ method, params, sessionId: "active", timeoutMs });',
    'const delay = ms => new Promise(resolve => setTimeout(resolve, ms));',
    'await call("Page.enable"); await call("Runtime.enable"); await call("Network.enable");',
    'await call("Page.addScriptToEvaluateOnNewDocument", { source: ' + JSON.stringify(installProbe) + ' });',
    'await call("Page.navigate", { url: ' + JSON.stringify(target.toString()) + ' }, 30000);',
    'const deadline = Date.now() + ' + startupTimeoutMs + '; let snapshot = null;',
    'while (Date.now() < deadline) {',
    '  const raw = await call("Runtime.evaluate", { expression: "JSON.stringify((() => { const p = window.__nyaGodotProbe || {}; const h = window.__NYANINJA_GODOT__ || null; const canvases = [...document.querySelectorAll(\'canvas\')].map(c => { const r = c.getBoundingClientRect(); return { width: c.width, height: c.height, visible: r.width > 0 && r.height > 0 }; }); const resources = performance.getEntriesByType(\'resource\').map(e => e.name); return { href: location.href, readyState: document.readyState, title: document.title || \'\', handshake: h, canvases, resources, pageErrors: p.pageErrors || [], consoleErrors: p.consoleErrors || [], resourceErrors: p.resourceErrors || [], contextLost: p.contextLost === true }; })())", returnByValue: true });',
    '  try { snapshot = JSON.parse(raw?.result?.result?.value ?? raw?.result?.value ?? "null"); } catch { snapshot = null; }',
    '  if (snapshot && snapshot.readyState === "complete" && snapshot.handshake?.schema === 1 && snapshot.handshake?.engine === "godot" && snapshot.handshake?.major === 4 && snapshot.handshake?.state === "ready") break;',
    '  await delay(250);',
    '}',
    'const canvasVisible = Boolean(snapshot?.canvases?.some(c => c.visible && c.width > 0 && c.height > 0));',
    'const engineReady = Boolean(snapshot?.handshake?.schema === 1 && snapshot?.handshake?.engine === "godot" && snapshot?.handshake?.major === 4 && snapshot?.handshake?.state === "ready");',
    'const pathOf = value => { try { return new URL(value).pathname; } catch { return ""; } };',
    'const wasmLoaded = Boolean(snapshot?.resources?.some(url => pathOf(url).endsWith("/" + ' + JSON.stringify(manifest.wasm) + ')));',
    'const packLoaded = Boolean(snapshot?.resources?.some(url => pathOf(url).endsWith("/" + ' + JSON.stringify(manifest.pack) + ')));',
    'return { type: "godot_browser_probe", status: engineReady && canvasVisible && wasmLoaded && packLoaded && !snapshot.contextLost && !(snapshot.pageErrors || []).length ? "runtime_ready" : "runtime_not_ready", artifactDigest: ' + JSON.stringify(manifest.artifactDigest) + ', inventoryDigest: ' + JSON.stringify(manifest.inventoryDigest) + ', runtimeOrigin: ' + JSON.stringify(target.origin) + ', pageLoaded: snapshot?.readyState === "complete", engineReady, canvasVisible, wasmLoaded, packLoaded, contextLost: snapshot?.contextLost === true, pageErrors: (snapshot?.pageErrors || []).slice(0, 12), consoleErrors: (snapshot?.consoleErrors || []).slice(0, 12), resourceErrors: (snapshot?.resourceErrors || []).slice(0, 12), title: snapshot?.title || "", canvasCount: snapshot?.canvases?.length || 0 };',
    '}'
  ].join('\n');
}

/** Fail-closed validation of Browser Run evidence for the exact exported artifact. */
export function validateGodotBrowserEvidence(evidence, { manifest, runtimeOrigin } = {}) {
  if (!evidence || evidence.type !== 'godot_browser_probe' ||
      !manifest || evidence.artifactDigest !== manifest.artifactDigest ||
      evidence.inventoryDigest !== manifest.inventoryDigest ||
      evidence.runtimeOrigin !== runtimeOrigin) throw new Error('GODOT_BROWSER_EVIDENCE_BINDING_INVALID');
  if (evidence.status !== 'runtime_ready' || evidence.pageLoaded !== true ||
      evidence.engineReady !== true || evidence.canvasVisible !== true ||
      evidence.wasmLoaded !== true || evidence.packLoaded !== true ||
      evidence.contextLost === true || !Array.isArray(evidence.pageErrors) || evidence.pageErrors.length > 0) {
    return Object.freeze({ status: 'not_ready', engine: 'godot', artifactDigest: manifest.artifactDigest, reasons: [
      ...(!evidence.pageLoaded ? ['page_not_loaded'] : []),
      ...(!evidence.engineReady ? ['godot_handshake_missing'] : []),
      ...(!evidence.canvasVisible ? ['canvas_not_visible'] : []),
      ...(!evidence.wasmLoaded ? ['wasm_not_loaded'] : []),
      ...(!evidence.packLoaded ? ['pack_not_loaded'] : []),
      ...(evidence.contextLost ? ['webgl_context_lost'] : []),
      ...(Array.isArray(evidence.pageErrors) && evidence.pageErrors.length ? ['page_errors'] : [])
    ] });
  }
  return Object.freeze({ status: 'runtime_ready', engine: 'godot', artifactDigest: manifest.artifactDigest, inventoryDigest: manifest.inventoryDigest, runtimeOrigin });
}


/** Executes the Godot readiness probe through the same Browser Run callback used by artifact playtests. */
export async function runGodotBrowserRuntimeProbe({
  executeBrowser, artifactUrl, manifest, runtimeOrigin, startupTimeoutMs = 20000
} = {}) {
  if (typeof executeBrowser !== 'function') throw new Error('GODOT_BROWSER_EXECUTOR_REQUIRED');
  let expectedOrigin;
  try { expectedOrigin = new URL(artifactUrl).origin; } catch { throw new Error('GODOT_BROWSER_URL_INVALID'); }
  if (runtimeOrigin !== expectedOrigin) throw new Error('GODOT_BROWSER_RUNTIME_ORIGIN_MISMATCH');
  const response = await executeBrowser(buildGodotBrowserRunCode(artifactUrl, { manifest, startupTimeoutMs }));
  if (response?.status !== 'completed' || response.result?.type !== 'godot_browser_probe') {
    throw new Error('GODOT_BROWSER_PROBE_EXECUTION_FAILED');
  }
  const validation = validateGodotBrowserEvidence(response.result, { manifest, runtimeOrigin });
  return Object.freeze({
    status: validation.status,
    engine: 'godot',
    artifactDigest: manifest.artifactDigest,
    inventoryDigest: manifest.inventoryDigest,
    evidence: response.result,
    reasons: validation.reasons ?? []
  });
}


/**
 * Godot entry into the existing artifact playtest and claim ledger.
 * Startup must be proven first; gameplay is then delegated to the shared
 * playtester rather than maintaining a Godot-specific scenario/ledger system.
 */
export async function runGodotArtifactPlaytest({
  executeBrowser, artifactUrl, manifest, runtimeOrigin, claims,
  ownerGoal = '', requirementContract = null, slotSpec = null,
  emit = () => {}, maxMs = 150_000, now = () => Date.now(),
  startupTimeoutMs = 20000, runGameplayPlaytest = runArtifactPlaytest
} = {}) {
  const runtime = await runGodotBrowserRuntimeProbe({
    executeBrowser, artifactUrl, manifest, runtimeOrigin, startupTimeoutMs
  });
  if (runtime.status !== 'runtime_ready') {
    return Object.freeze({
      status: 'not_ready',
      engine: 'godot',
      artifactDigest: manifest.artifactDigest,
      runtime,
      gameplay: Object.freeze({ status: 'not_run', reason: 'godot_runtime_not_ready' })
    });
  }
  if (typeof runGameplayPlaytest !== 'function') throw new Error('GODOT_GAMEPLAY_PLAYTEST_REQUIRED');
  const gameplay = await runGameplayPlaytest({
    executeBrowser, artifactUrl, artifactDigest: manifest.artifactDigest,
    claims, ownerGoal, requirementContract, slotSpec, emit, maxMs, now
  });
  // The shared playtester returns { ledger, frames, run } rather than a status.
  // Record execution completion separately from the ledger's actual verdict.
  const gameplayStatus = gameplay && typeof gameplay === 'object' && gameplay.ledger
    ? 'completed' : 'inconclusive';
  return Object.freeze({
    status: 'playtest_completed',
    engine: 'godot',
    artifactDigest: manifest.artifactDigest,
    runtime,
    gameplayStatus,
    gameplay
  });
}
