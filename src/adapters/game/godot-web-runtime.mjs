import { createHash } from 'node:crypto';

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
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1024 * 1024 || maxTotalBytes > 1024 * 1024 * 1024) throw new Error('GODOT_EXPORT_BUDGET_INVALID');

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
