import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { validateAdapterDeclaration } from '../src/core/adapter-contract.mjs';
import {
  createGodotWebAdapter, createGodotWebArtifactManifest, createGodotWebBuildPlan
} from '../src/adapters/game/godot-web-build.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const toolchain = {
  schema: 'nyaninja/runtime-toolchain-profile/v1',
  toolchainId: 'ci/godot-web-4-7',
  engine: 'godot',
  adapterId: 'nyaninja/godot-web',
  adapterVersion: '1.0.0',
  version: '4.7.0',
  executable: '/opt/runtime/godot',
  binarySha256: 'a'.repeat(64),
  exportTemplateSha256: 'b'.repeat(64),
  conformanceReceiptSha256: 'c'.repeat(64),
  platforms: ['Web'],
  rendererModes: ['gl_compatibility'],
  threadModes: ['single']
};
const runtimeSelection = {
  schema: 'nyaninja/runtime-target-selection/v1',
  status: 'selected',
  selected: {
    adapterId: toolchain.adapterId,
    conformanceReceiptSha256: toolchain.conformanceReceiptSha256,
    verifiedEvidence: [{
      capabilityId: 'runtime.web_export',
      probeId: 'godot/toolchain-integrity',
      status: 'conformance_verified',
      evidenceSha256: sha256(canonicalJson({
        version: toolchain.version,
        executable: toolchain.executable,
        binarySha256: toolchain.binarySha256,
        exportTemplateSha256: toolchain.exportTemplateSha256
      })),
      evidence: {
        version: toolchain.version,
        executable: toolchain.executable,
        binarySha256: toolchain.binarySha256,
        exportTemplateSha256: toolchain.exportTemplateSha256
      }
    }]
  }
};

async function workspace({ presets = null, project = null } = {}) {
  const projectContent = project ?? await readFile(new URL('./fixtures/godot-web/vowrot-project.godot', import.meta.url), 'utf8');
  const presetContent = presets ?? await readFile(new URL('./fixtures/godot-web/export_presets.cfg', import.meta.url), 'utf8');
  const files = [
    { path: 'project.godot', content: projectContent, sha256: sha256(projectContent) },
    { path: 'export_presets.cfg', content: presetContent, sha256: sha256(presetContent) }
  ];
  return { files, workspaceDigest: 'd'.repeat(64) };
}

function build(input = {}) {
  return createGodotWebBuildPlan({
    ...input,
    toolchain: input.toolchain ?? toolchain,
    runtimeSelection: input.runtimeSelection ?? runtimeSelection
  });
}

test('compiles a Godot Web plan from the real VOWROT project settings and an explicit export preset', async () => {
  const source = await workspace();
  const plan = build(source);
  assert.equal(plan.schema, 'nyaninja/godot-web-build-plan/v1');
  assert.equal(plan.mode, 'godot_web');
  assert.equal(plan.renderer, 'gl_compatibility');
  assert.equal(plan.threaded, false);
  assert.equal(plan.preset.name, 'Browser');
  assert.equal(plan.preset.exportPath, 'dist/index.html');
  assert.deepEqual(plan.commands.map(item => item.id), ['import', 'export']);
  assert.deepEqual(plan.commands[1].argv, [
    '/opt/runtime/godot', '--headless', '--path', '.', '--export-release', 'Browser', 'dist/index.html'
  ]);
  assert.match(plan.digest, /^[a-f0-9]{64}$/);
});

test('plan digest is deterministic and binds source, toolchain, and export preset', async () => {
  const source = await workspace();
  const first = build(source);
  const second = build(source);
  assert.equal(first.digest, second.digest);
  const changedRevision = build({ ...source, workspaceDigest: 'e'.repeat(64) });
  assert.notEqual(first.digest, changedRevision.digest);
  assert.throws(() => build({
    ...source,
    toolchain: { ...toolchain, binarySha256: 'e'.repeat(64) }
  }), /GODOT_TOOLCHAIN_SELECTION_MISMATCH/);
});

test('does not guess between multiple Web presets and supports an explicit owner choice', async () => {
  const source = await workspace({
    presets: `[preset.0]
name="Browser"
platform="Web"
export_path="dist/index.html"

[preset.1]
name="Browser High"
platform="Web"
export_path="build/high/index.html"
`
  });
  assert.throws(() => build(source), /GODOT_EXPORT_PRESET_AMBIGUOUS/);
  const selected = build({ ...source, preferredPresetName: 'Browser High' });
  assert.equal(selected.preset.name, 'Browser High');
  assert.equal(selected.outputRoot, 'build/high');
});

test('rejects missing export presets, unsafe paths, threaded exports, and non-web renderers', async () => {
  const source = await workspace({ presets: '; no export presets yet\n' });
  assert.throws(() => build(source), /GODOT_WEB_EXPORT_PRESET_MISSING/);
  const unsafe = await workspace({
    presets: `[preset.0]
name="Browser"
platform="Web"
export_path="../outside/index.html"
`
  });
  assert.throws(() => build(unsafe), /GODOT_EXPORT_PRESET_PATH_UNSAFE/);
  const threaded = await workspace({
    presets: `[preset.0]
name="Browser"
platform="Web"
export_path="dist/index.html"

[preset.0.options]
threads/emscripten_pool_size=4
`
  });
  assert.throws(() => build(threaded), /GODOT_WEB_THREADS_REQUIRE_ISOLATED_RUNTIME/);
  const forwardPlus = await workspace({
    project: (await readFile(new URL('./fixtures/godot-web/vowrot-project.godot', import.meta.url), 'utf8'))
      .replaceAll('gl_compatibility', 'gl_forward_plus')
  });
  assert.throws(() => build(forwardPlus), /GODOT_WEB_RENDERER_UNSUPPORTED/);
});

test('requires a selected, source-conformant toolchain and a compatible project version', async () => {
  const source = await workspace();
  assert.throws(() => build({
    ...source,
    runtimeSelection: { ...runtimeSelection, selected: { ...runtimeSelection.selected, adapterId: 'fixture/other' } }
  }), /GODOT_TOOLCHAIN_SELECTION_MISMATCH/);
  const olderToolchain = { ...toolchain, version: '4.6.0', conformanceReceiptSha256: 'f'.repeat(64) };
  const olderEvidence = {
    version: olderToolchain.version,
    executable: olderToolchain.executable,
    binarySha256: olderToolchain.binarySha256,
    exportTemplateSha256: olderToolchain.exportTemplateSha256
  };
  const olderSelection = {
    ...runtimeSelection,
    selected: {
      ...runtimeSelection.selected,
      conformanceReceiptSha256: olderToolchain.conformanceReceiptSha256,
      verifiedEvidence: [{
        ...runtimeSelection.selected.verifiedEvidence[0],
        evidence: olderEvidence,
        evidenceSha256: sha256(canonicalJson(olderEvidence))
      }]
    }
  };
  assert.throws(() => build({
    ...source, toolchain: olderToolchain, runtimeSelection: olderSelection
  }), /GODOT_TOOLCHAIN_VERSION_INCOMPATIBLE/);
  assert.throws(() => build({
    ...source,
    toolchain: { ...toolchain, conformanceReceiptSha256: 'f'.repeat(64) }
  }), /GODOT_TOOLCHAIN_SELECTION_MISMATCH/);
});

test('export manifest hashes actual WASM/PCK bytes and binds project, source, attempt, and toolchain', () => {
  const files = [
    { path: 'index.html', bytes: new TextEncoder().encode('<!doctype html><title>Game</title>') },
    { path: 'game.js', bytes: new TextEncoder().encode('/* loader */') },
    { path: 'game.wasm', bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]) },
    { path: 'game.pck', bytes: new Uint8Array([1, 2, 3, 4]) }
  ];
  const input = {
    files, projectId: 'project-123', sourceRevision: 'd'.repeat(64),
    buildAttemptId: 'mission/build-1', toolchain, runtimeSelection
  };
  const manifest = createGodotWebArtifactManifest(input);
  assert.equal(manifest.schema, 'nyaninja/godot-web-artifact/v1');
  assert.equal(manifest.platform, 'web');
  assert.equal(manifest.fileCount, 4);
  assert.equal(manifest.totalBytes, files.reduce((sum, file) => sum + file.bytes.byteLength, 0));
  assert.equal(manifest.files.find(file => file.path === 'game.wasm').mimeType, 'application/wasm');
  assert.equal(manifest.loader, 'game.js');
  assert.equal(manifest.wasm, 'game.wasm');
  assert.equal(manifest.pack, 'game.pck');
  assert.match(manifest.inventoryDigest, /^[a-f0-9]{64}$/);
  assert.match(manifest.artifactDigest, /^[a-f0-9]{64}$/);
  const reordered = createGodotWebArtifactManifest({ ...input, files: [...files].reverse() });
  assert.equal(manifest.artifactDigest, reordered.artifactDigest);
  const mutated = createGodotWebArtifactManifest({
    ...input,
    files: files.map(file => file.path === 'game.pck'
      ? { ...file, bytes: new Uint8Array([1, 2, 3, 5]) } : file)
  });
  assert.notEqual(manifest.artifactDigest, mutated.artifactDigest);
});

test('export manifest rejects incomplete inventories, duplicate paths, unsafe bytes and bad provenance', () => {
  const files = [
    { path: 'index.html', bytes: new TextEncoder().encode('<html></html>') },
    { path: 'game.js', bytes: new TextEncoder().encode('loader') },
    { path: 'game.wasm', bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]) },
    { path: 'game.pck', bytes: new Uint8Array([1, 2]) }
  ];
  const input = {
    files, projectId: 'project-123', sourceRevision: 'd'.repeat(64),
    buildAttemptId: 'mission/build-1', toolchain, runtimeSelection
  };
  assert.throws(() => createGodotWebArtifactManifest({
    ...input, files: files.slice(0, 3)
  }), /GODOT_EXPORT_RUNTIME_FILES_INVALID/);
  assert.throws(() => createGodotWebArtifactManifest({
    ...input, files: [...files, files[0]]
  }), /GODOT_EXPORT_PATH_DUPLICATE/);
  assert.throws(() => createGodotWebArtifactManifest({
    ...input, files: files.map(file => file.path === 'game.wasm'
      ? { ...file, bytes: new Uint8Array([1, 2, 3]) } : file)
  }), /GODOT_EXPORT_WASM_MAGIC_INVALID/);
  assert.throws(() => createGodotWebArtifactManifest({
    ...input, sourceRevision: 'not-a-digest'
  }), /GODOT_ARTIFACT_BINDING_INVALID/);
});

test('exposes Godot as an explicit adapter with honest production limitations', () => {
  const adapter = createGodotWebAdapter({ toolchainProfile: toolchain });
  const declaration = validateAdapterDeclaration(adapter);
  assert.equal(declaration.adapterId, toolchain.adapterId);
  assert.ok(declaration.operations.some(item => item.id === 'runtime.plan_web_export'));
  assert.equal(declaration.capabilities.find(item => item.id === 'runtime.web_export_execution').status, 'unsupported');
  assert.equal(declaration.capabilities.find(item => item.id === 'runtime.immutable_artifact_publish').status, 'unsupported');
  assert.equal(declaration.capabilities.find(item => item.id === 'runtime.browser_startup_probe').status, 'best_effort');
});
