import test from 'node:test';
import assert from 'node:assert/strict';
import { createGodotBrowserRuntimeProfile, validateGodotWebExport } from '../src/adapters/game/godot-web-runtime.mjs';

const files = [
  { path: 'index.html', size: 4096 },
  { path: 'game.js', size: 12000 },
  { path: 'game.wasm', size: 2_000_000, mimeType: 'application/wasm' },
  { path: 'game.pck', size: 800_000 }
];

test('validates a Godot 4 single-threaded Compatibility web export and pins its inventory', () => {
  const result = validateGodotWebExport({ files });
  assert.equal(result.status, 'metadata_validated');
  assert.equal(result.engine, 'godot');
  assert.equal(result.renderer, 'gl_compatibility');
  assert.equal(result.threaded, false);
  assert.match(result.inventoryDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.totalBytes, 2_816_096);
});

test('rejects incomplete or ambiguous web exports', () => {
  assert.throws(() => validateGodotWebExport({ files: files.slice(0, 3) }), /GODOT_EXPORT_RUNTIME_FILES_INVALID/);
  assert.throws(() => validateGodotWebExport({ files, entrypoint: 'missing.html' }), /GODOT_EXPORT_ENTRYPOINT_MISSING/);
  assert.throws(() => validateGodotWebExport({ files, renderer: 'gl_forward_plus' }), /GODOT_WEB_RENDERER_UNSUPPORTED/);
  assert.throws(() => validateGodotWebExport({ files, threaded: true }), /GODOT_WEB_THREADS_REQUIRE_ISOLATED_RUNTIME/);
  assert.throws(() => validateGodotWebExport({ files, maxTotalBytes: 1_000_000 }), /GODOT_EXPORT_BUDGET_EXCEEDED/);
});

test('rejects traversal, duplicate paths, unsafe digests and incorrect wasm MIME', () => {
  assert.throws(() => validateGodotWebExport({ files: [...files, { path: '../escape', size: 1 }] }), /GODOT_EXPORT_PATH_INVALID/);
  assert.throws(() => validateGodotWebExport({ files: [...files, { path: 'game.js', size: 1 }] }), /GODOT_EXPORT_PATH_DUPLICATE/);
  assert.throws(() => validateGodotWebExport({ files: files.map(file => file.path === 'game.js' ? { ...file, sha256: 'bad' } : file) }), /GODOT_EXPORT_FILE_DIGEST_INVALID/);
  assert.throws(() => validateGodotWebExport({ files: files.map(file => file.path === 'game.wasm' ? { ...file, mimeType: 'text/plain' } : file) }), /GODOT_EXPORT_WASM_MIME_INVALID/);
});

test('creates an isolated browser profile without same-origin privilege', () => {
  const profile = createGodotBrowserRuntimeProfile({ runtimeOrigin: 'https://games.example.net', studioOrigin: 'https://studio.example.com' });
  assert.match(profile.iframe.sandbox, /allow-scripts/);
  assert.doesNotMatch(profile.iframe.sandbox, /allow-same-origin/);
  assert.match(profile.responseHeaders['Content-Security-Policy'], /frame-ancestors https:\/\/studio\.example\.com/);
  assert.throws(() => createGodotBrowserRuntimeProfile({ runtimeOrigin: 'https://studio.example.com', studioOrigin: 'https://studio.example.com' }), /GODOT_RUNTIME_ORIGIN_NOT_ISOLATED/);
  assert.throws(() => createGodotBrowserRuntimeProfile({ runtimeOrigin: 'http://games.example.net', studioOrigin: 'https://studio.example.com' }), /GODOT_RUNTIME_HTTPS_REQUIRED/);
});
