import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { runGodotWebPipeline } from '../src/adapters/game/godot-web-pipeline.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const toolchain = {
  schema: 'nyaninja/runtime-toolchain-profile/v1', toolchainId: 'ci/godot-web-4-7',
  engine: 'godot', adapterId: 'nyaninja/godot-web', adapterVersion: '1.0.0',
  version: '4.7.0', executable: '/opt/runtime/godot',
  binarySha256: 'a'.repeat(64), exportTemplateSha256: 'b'.repeat(64),
  conformanceReceiptSha256: 'c'.repeat(64), platforms: ['Web'],
  rendererModes: ['gl_compatibility'], threadModes: ['single']
};
const evidence = {
  version: toolchain.version, executable: toolchain.executable,
  binarySha256: toolchain.binarySha256, exportTemplateSha256: toolchain.exportTemplateSha256
};
const runtimeSelection = {
  schema: 'nyaninja/runtime-target-selection/v1', status: 'selected',
  selected: {
    adapterId: toolchain.adapterId,
    conformanceReceiptSha256: toolchain.conformanceReceiptSha256,
    verifiedEvidence: [{
      status: 'conformance_verified', evidence,
      evidenceSha256: sha256(canonicalJson(evidence))
    }]
  }
};
async function exportInput() {
  const project = await readFile(new URL('./fixtures/godot-web/vowrot-project.godot', import.meta.url), 'utf8');
  const presets = await readFile(new URL('./fixtures/godot-web/export_presets.cfg', import.meta.url), 'utf8');
  const files = [
    { path: 'project.godot', content: project, sha256: sha256(project) },
    { path: 'export_presets.cfg', content: presets, sha256: sha256(presets) }
  ];
  return {
    files, workspaceDigest: 'd'.repeat(64), toolchain, runtimeSelection,
    projectId: 'project-123', sourceRevision: 'e'.repeat(64),
    buildAttemptId: 'mission/build-1'
  };
}
const exportedFiles = () => [
  { path: 'index.html', bytes: new TextEncoder().encode('<!doctype html><title>VOWROT</title>') },
  { path: 'game.js', bytes: new TextEncoder().encode('/* loader */') },
  { path: 'game.wasm', bytes: new Uint8Array([0,97,115,109,1,0,0,0]) },
  { path: 'game.pck', bytes: new Uint8Array([1,2,3,4]) }
];
const runtimeEvidence = (manifest, status = 'runtime_ready') => ({
  type: 'godot_browser_probe',
  status,
  artifactDigest: manifest.artifactDigest,
  inventoryDigest: manifest.inventoryDigest,
  runtimeOrigin: 'https://games.example',
  pageLoaded: true,
  engineReady: status === 'runtime_ready',
  canvasVisible: status === 'runtime_ready',
  wasmLoaded: status === 'runtime_ready',
  packLoaded: status === 'runtime_ready',
  contextLost: false,
  pageErrors: [],
  consoleErrors: [],
  resourceErrors: []
});

test('keeps export, immutable publication, runtime and gameplay on one artifact digest', async () => {
  let manifest = null;
  let gameplayInput = null;
  const result = await runGodotWebPipeline({
    exportInput: await exportInput(),
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => exportedFiles(),
    publishArtifact: async payload => {
      manifest = payload.manifest;
      return { status: 'published', artifactDigest: manifest.artifactDigest, artifactId: 'artifact-1' };
    },
    resolveArtifactUrl: async input => {
      assert.equal(input.artifactDigest, manifest.artifactDigest);
      return 'https://games.example/artifacts/artifact-1/index.html';
    },
    executeBrowser: async () => ({ status: 'completed', result: runtimeEvidence(manifest) }),
    runtimeOrigin: 'https://games.example',
    claims: [],
    runGameplayPlaytest: async input => {
      gameplayInput = input;
      return { status: 'completed', ledger: { artifactDigest: input.artifactDigest, verdict: 'inconclusive' } };
    }
  });
  assert.equal(result.status, 'playtest_completed', JSON.stringify(result));
  assert.equal(result.claimVerdict, 'inconclusive');
  assert.equal(result.exportStatus, 'published');
  assert.equal(result.publicationStatus, 'published');
  assert.equal(result.runtimeStatus, 'runtime_ready');
  assert.equal(result.artifactDigest, manifest.artifactDigest);
  assert.equal(gameplayInput.artifactDigest, manifest.artifactDigest);
  assert.equal(result.playtest.gameplay.ledger.artifactDigest, manifest.artifactDigest);
});

test('does not run gameplay when the Godot engine startup handshake is not proven', async () => {
  let manifest = null, gameplayCalls = 0;
  const result = await runGodotWebPipeline({
    exportInput: await exportInput(),
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => exportedFiles(),
    publishArtifact: async payload => {
      manifest = payload.manifest;
      return { status: 'published', artifactDigest: manifest.artifactDigest };
    },
    resolveArtifactUrl: async () => 'https://games.example/index.html',
    executeBrowser: async () => ({ status: 'completed', result: runtimeEvidence(manifest, 'runtime_not_ready') }),
    runtimeOrigin: 'https://games.example',
    claims: [],
    runGameplayPlaytest: async () => { gameplayCalls++; return { status: 'completed' }; }
  });
  assert.equal(result.status, 'not_ready', JSON.stringify(result));
  assert.equal(result.runtimeStatus, 'not_ready');
  assert.equal(result.gameplayStatus, 'not_run');
  assert.equal(gameplayCalls, 0);
});

test('does not resolve URLs or start Browser Run when export publication fails', async () => {
  let resolves = 0, browserCalls = 0;
  const result = await runGodotWebPipeline({
    exportInput: await exportInput(),
    executeCommand: async () => ({ status: 'failed', exitCode: 1, reason: 'GODOT_EXPORT_FAILED' }),
    readExportFiles: async () => exportedFiles(),
    publishArtifact: async () => ({ status: 'published', artifactDigest: 'f'.repeat(64) }),
    resolveArtifactUrl: async () => { resolves++; return 'https://games.example/index.html'; },
    executeBrowser: async () => { browserCalls++; return {}; },
    runtimeOrigin: 'https://games.example',
    claims: []
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.exportStatus, 'failed');
  assert.equal(result.reason, 'GODOT_EXPORT_FAILED');
  assert.equal(resolves, 0);
  assert.equal(browserCalls, 0);
});

test('rejects artifact URLs outside the configured isolated runtime origin', async () => {
  let browserCalls = 0;
  const result = await runGodotWebPipeline({
    exportInput: await exportInput(),
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => exportedFiles(),
    publishArtifact: async payload => ({ status: 'published', artifactDigest: payload.manifest.artifactDigest }),
    resolveArtifactUrl: async () => 'https://studio.example/untrusted.html',
    executeBrowser: async () => { browserCalls++; return {}; },
    runtimeOrigin: 'https://games.example',
    claims: []
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.exportStatus, 'published');
  assert.equal(result.publicationStatus, 'published');
  assert.equal(result.runtimeStatus, 'not_run');
  assert.equal(result.reason, 'GODOT_ARTIFACT_RUNTIME_BINDING_INVALID');
  assert.equal(browserCalls, 0);
});


test('requires HTTPS for non-local isolated runtime origins', async () => {
  let browserCalls = 0;
  const result = await runGodotWebPipeline({
    exportInput: await exportInput(),
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => exportedFiles(),
    publishArtifact: async payload => ({ status: 'published', artifactDigest: payload.manifest.artifactDigest }),
    resolveArtifactUrl: async () => 'http://games.example/index.html',
    executeBrowser: async () => { browserCalls++; return {}; },
    runtimeOrigin: 'http://games.example',
    claims: []
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'GODOT_ARTIFACT_RUNTIME_BINDING_INVALID');
  assert.equal(browserCalls, 0);
});

test('does not resolve or start runtime after cancellation during immutable publication', async () => {
  const controller = new AbortController();
  let resolverCalls = 0;
  let browserCalls = 0;
  let publishedDigest = null;
  const result = await runGodotWebPipeline({
    exportInput: await exportInput(),
    signal: controller.signal,
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => exportedFiles(),
    publishArtifact: async payload => {
      publishedDigest = payload.manifest.artifactDigest;
      controller.abort();
      return { status: 'published', artifactDigest: publishedDigest, artifactId: 'artifact-cancelled' };
    },
    resolveArtifactUrl: async () => { resolverCalls++; return 'https://games.example/index.html'; },
    executeBrowser: async () => { browserCalls++; return {}; },
    runtimeOrigin: 'https://games.example',
    claims: []
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'GODOT_PIPELINE_ABORTED_AFTER_PUBLICATION');
  assert.equal(result.exportStatus, 'published');
  assert.equal(result.publicationStatus, 'published');
  assert.equal(result.artifactDigest, publishedDigest);
  assert.equal(result.runtimeStatus, 'not_run');
  assert.equal(result.gameplayStatus, 'not_run');
  assert.equal(resolverCalls, 0);
  assert.equal(browserCalls, 0);
});
