import test from 'node:test';
import assert from 'node:assert/strict';
import { createGodotBrowserRuntimeProfile, godotArtifactServingCsp, isGodotWebArtifactManifest, validateGodotWebExport } from '../src/adapters/game/godot-web-runtime.mjs';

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

test('creates an isolated browser profile on a dedicated origin', () => {
  const profile = createGodotBrowserRuntimeProfile({ runtimeOrigin: 'https://games.example.net', studioOrigin: 'https://studio.example.com' });
  assert.match(profile.iframe.sandbox, /allow-scripts/);
  assert.match(profile.iframe.sandbox, /allow-same-origin/);
  assert.match(profile.responseHeaders['Content-Security-Policy'], /frame-ancestors https:\/\/studio\.example\.com/);
  assert.throws(() => createGodotBrowserRuntimeProfile({ runtimeOrigin: 'https://studio.example.com', studioOrigin: 'https://studio.example.com' }), /GODOT_RUNTIME_ORIGIN_NOT_ISOLATED/);
  assert.throws(() => createGodotBrowserRuntimeProfile({ runtimeOrigin: 'http://games.example.net', studioOrigin: 'https://studio.example.com' }), /GODOT_RUNTIME_HTTPS_REQUIRED/);
});

test('Godot artifact serving CSP keeps Wasm workers and does not widen egress', () => {
  assert.equal(isGodotWebArtifactManifest({ files: [
    { path: 'dist/index.html' }, { path: 'dist/index.wasm' }, { path: 'dist/index.pck' }
  ] }), true);
  assert.equal(isGodotWebArtifactManifest({ files: [{ path: 'dist/index.html' }, { path: 'dist/game.js' }] }), false);
  const csp = godotArtifactServingCsp({
    runtimeOrigin: 'https://artifacts.example',
    studioOrigin: 'https://studio.example',
    artifactBaseUrl: 'https://artifacts.example/v1/projects/' + 'a'.repeat(32) + '/artifacts/' + 'b'.repeat(64) + '/dist/'
  });
  assert.match(csp, /'wasm-unsafe-eval'/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.equal(csp.includes("'unsafe-eval'"), false);
  assert.equal(/(?:^|[\s;])https:(?:[\s;]|$)/.test(csp), false);
  assert.equal(/\bconnect-src 'self'/.test(csp), false);
  assert.equal(/\bimg-src[^;]*'self'/.test(csp), false);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /frame-ancestors https:\/\/studio\.example/);
});

import { Script } from 'node:vm';
import { buildGodotBrowserRunCode, runGodotArtifactPlaytest, runGodotBrowserRuntimeProbe, validateGodotBrowserEvidence } from '../src/adapters/game/godot-web-runtime.mjs';

const manifest = {
  engine: 'godot',
  platform: 'web',
  inventoryDigest: 'a'.repeat(64),
  artifactDigest: 'b'.repeat(64),
  wasm: 'game.wasm',
  pack: 'game.pck'
};

test('builds a syntactically valid Browser Run probe bound to the exact Godot artifact', () => {
  const code = buildGodotBrowserRunCode('https://runtime.example.net/project/build/index.html', { manifest });
  assert.doesNotThrow(() => new Script('(' + code + ')'));
  assert.match(code, /godot_browser_probe/);
  assert.match(code, /__NYANINJA_GODOT__/);
  assert.match(code, /game\.wasm/);
  assert.match(code, /game\.pck/);
  assert.match(code, /runtime_ready/);
  assert.throws(() => buildGodotBrowserRunCode('https://runtime.example.net/game', { manifest: { ...manifest, artifactDigest: 'bad' } }), /GODOT_BROWSER_MANIFEST_INVALID/);
  assert.throws(() => buildGodotBrowserRunCode('http://runtime.example.net/game', { manifest }), /GODOT_BROWSER_URL_INVALID/);
});

test('does not confuse a loaded page with a running Godot game', () => {
  const notReady = validateGodotBrowserEvidence({
    type: 'godot_browser_probe', status: 'runtime_not_ready',
    artifactDigest: manifest.artifactDigest, inventoryDigest: manifest.inventoryDigest,
    runtimeOrigin: 'https://runtime.example.net', pageLoaded: true,
    engineReady: false, canvasVisible: true, wasmLoaded: true, packLoaded: true,
    contextLost: false, pageErrors: []
  }, { manifest, runtimeOrigin: 'https://runtime.example.net' });
  assert.equal(notReady.status, 'not_ready');
  assert.deepEqual(notReady.reasons, ['godot_handshake_missing']);

  const ready = validateGodotBrowserEvidence({
    type: 'godot_browser_probe', status: 'runtime_ready',
    artifactDigest: manifest.artifactDigest, inventoryDigest: manifest.inventoryDigest,
    runtimeOrigin: 'https://runtime.example.net', pageLoaded: true,
    engineReady: true, canvasVisible: true, wasmLoaded: true, packLoaded: true,
    contextLost: false, pageErrors: []
  }, { manifest, runtimeOrigin: 'https://runtime.example.net' });
  assert.equal(ready.status, 'runtime_ready');
  assert.throws(() => validateGodotBrowserEvidence({
    type: 'godot_browser_probe', artifactDigest: 'c'.repeat(64),
    inventoryDigest: manifest.inventoryDigest, runtimeOrigin: 'https://runtime.example.net'
  }, { manifest, runtimeOrigin: 'https://runtime.example.net' }), /GODOT_BROWSER_EVIDENCE_BINDING_INVALID/);
});


test('runs the Godot readiness probe through the shared Browser Run executor', async () => {
  const result = await runGodotBrowserRuntimeProbe({
    artifactUrl: 'https://runtime.example.net/project/index.html',
    runtimeOrigin: 'https://runtime.example.net',
    manifest,
    executeBrowser: async code => {
      assert.doesNotThrow(() => new Script('(' + code + ')'));
      return {
        status: 'completed',
        result: {
          type: 'godot_browser_probe', status: 'runtime_ready',
          artifactDigest: manifest.artifactDigest, inventoryDigest: manifest.inventoryDigest,
          runtimeOrigin: 'https://runtime.example.net', pageLoaded: true,
          engineReady: true, canvasVisible: true, wasmLoaded: true, packLoaded: true,
          contextLost: false, pageErrors: [], consoleErrors: [], resourceErrors: []
        }
      };
    }
  });
  assert.equal(result.status, 'runtime_ready');
  assert.equal(result.engine, 'godot');
  await assert.rejects(() => runGodotBrowserRuntimeProbe({
    artifactUrl: 'https://runtime.example.net/project/index.html',
    runtimeOrigin: 'https://other.example.net', manifest, executeBrowser: async () => ({ status: 'completed' })
  }), /GODOT_BROWSER_RUNTIME_ORIGIN_MISMATCH/);
  await assert.rejects(() => runGodotBrowserRuntimeProbe({
    artifactUrl: 'https://runtime.example.net/project/index.html',
    runtimeOrigin: 'https://runtime.example.net', manifest, executeBrowser: async () => ({ status: 'error' })
  }), /GODOT_BROWSER_PROBE_EXECUTION_FAILED/);
});


test('hands a ready Godot artifact to the shared gameplay playtester and claim ledger', async () => {
  let gameplayInput = null;
  const result = await runGodotArtifactPlaytest({
    artifactUrl: 'https://runtime.example.net/project/index.html',
    runtimeOrigin: 'https://runtime.example.net',
    manifest,
    claims: [{ id: 'move', label: 'Move', scenario: 'movement' }],
    ownerGoal: 'Move the player',
    executeBrowser: async () => ({
      status: 'completed',
      result: {
        type: 'godot_browser_probe', status: 'runtime_ready',
        artifactDigest: manifest.artifactDigest, inventoryDigest: manifest.inventoryDigest,
        runtimeOrigin: 'https://runtime.example.net', pageLoaded: true,
        engineReady: true, canvasVisible: true, wasmLoaded: true, packLoaded: true,
        contextLost: false, pageErrors: []
      }
    }),
    runGameplayPlaytest: async input => {
      gameplayInput = input;
      return { ledger: { verdict: 'verified' }, run: { scenarios: {} } };
    }
  });
  assert.equal(result.status, 'playtest_completed');
  assert.equal(result.runtime.status, 'runtime_ready');
  assert.equal(result.gameplay.ledger.verdict, 'verified');
  assert.equal(gameplayInput.artifactDigest, manifest.artifactDigest);
  assert.equal(gameplayInput.executeBrowser instanceof Function, true);
});

test('never starts gameplay claims when the Godot runtime handshake is missing', async () => {
  let gameplayCalled = false;
  const result = await runGodotArtifactPlaytest({
    artifactUrl: 'https://runtime.example.net/project/index.html',
    runtimeOrigin: 'https://runtime.example.net',
    manifest,
    claims: [],
    executeBrowser: async () => ({
      status: 'completed',
      result: {
        type: 'godot_browser_probe', status: 'runtime_not_ready',
        artifactDigest: manifest.artifactDigest, inventoryDigest: manifest.inventoryDigest,
        runtimeOrigin: 'https://runtime.example.net', pageLoaded: true,
        engineReady: false, canvasVisible: true, wasmLoaded: true, packLoaded: true,
        contextLost: false, pageErrors: []
      }
    }),
    runGameplayPlaytest: async () => { gameplayCalled = true; return {}; }
  });
  assert.equal(result.status, 'not_ready');
  assert.equal(result.gameplay.status, 'not_run');
  assert.equal(gameplayCalled, false);
});
