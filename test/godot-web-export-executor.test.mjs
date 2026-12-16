import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { executeGodotWebExport } from '../src/adapters/game/godot-web-export-executor.mjs';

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
async function input() {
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
const exported = () => [
  { path: 'index.html', bytes: new TextEncoder().encode('<!doctype html><title>VOWROT</title>') },
  { path: 'game.js', bytes: new TextEncoder().encode('/* loader */') },
  { path: 'game.wasm', bytes: new Uint8Array([0,97,115,109,1,0,0,0]) },
  { path: 'game.pck', bytes: new Uint8Array([1,2,3,4]) }
];

test('executes only the pinned plan commands, captures bytes and publishes the exact manifest digest', async () => {
  const calls = [], publications = [];
  const result = await executeGodotWebExport({
    ...await input(),
    executeCommand: async command => { calls.push(command); return { status: 'completed', exitCode: 0 }; },
    readExportFiles: async request => { assert.equal(request.root, 'dist'); return exported(); },
    publishArtifact: async payload => {
      publications.push(payload);
      return { status: 'published', artifactDigest: payload.manifest.artifactDigest, artifactId: 'artifact-1' };
    }
  });
  assert.equal(result.status, 'published');
  assert.deepEqual(calls.map(call => call.commandId), ['import', 'smoke', 'export']);
  assert.ok(calls.every(call => call.cwd === '/workspace' && call.argv[0] === toolchain.executable));
  assert.deepEqual(calls[1].argv, [toolchain.executable, '--headless', '--path', '.', '--quit-after', '120']);
  assert.equal(result.completedStages[1].scope, 'headless-startup-only');
  assert.equal(result.completedStages[1].frames, 120);
  assert.equal(publications.length, 1);
  assert.equal(publications[0].immutable, true);
  assert.equal(publications[0].manifest.artifactDigest, result.artifactDigest);
  assert.equal(result.manifest.engine, 'godot');
});

test('does not capture or publish after a failed export command', async () => {
  let captures = 0, publishes = 0;
  const result = await executeGodotWebExport({
    ...await input(),
    executeCommand: async command => command.commandId === 'export'
      ? { status: 'failed', exitCode: 1, reason: 'GODOT_EXPORT_FAILED' }
      : { status: 'completed', exitCode: 0 },
    readExportFiles: async () => { captures++; return exported(); },
    publishArtifact: async () => { publishes++; return {}; }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.stage, 'export');
  assert.equal(result.reason, 'GODOT_EXPORT_FAILED');
  assert.equal(captures, 0);
  assert.equal(publishes, 0);
});


test('a failed or unclean headless smoke blocks export, capture and publication', async () => {
  const calls = [];
  let captures = 0, publishes = 0;
  const result = await executeGodotWebExport({
    ...await input(),
    executeCommand: async command => {
      calls.push(command.commandId);
      return command.commandId === 'smoke'
        ? { status: 'completed', exitCode: 0, runtimeErrors: 1 }
        : { status: 'completed', exitCode: 0 };
    },
    readExportFiles: async () => { captures++; return exported(); },
    publishArtifact: async () => { publishes++; return {}; }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.stage, 'smoke');
  assert.equal(result.reason, 'GODOT_HEADLESS_SMOKE_NOT_CLEAN');
  assert.deepEqual(calls, ['import', 'smoke']);
  assert.equal(captures, 0);
  assert.equal(publishes, 0);
});

test('rejects unsafe smoke frame budgets before invoking the runner', async () => {
  let calls = 0;
  const result = await executeGodotWebExport({
    ...await input(), smokeFrames: 3601,
    executeCommand: async () => { calls++; return { status: 'completed', exitCode: 0 }; },
    readExportFiles: async () => exported(),
    publishArtifact: async () => ({})
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'GODOT_EXPORT_EXECUTOR_INPUT_INVALID');
  assert.equal(calls, 0);
});

test('rejects a publisher that acknowledges a different artifact digest', async () => {
  const result = await executeGodotWebExport({
    ...await input(),
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => exported(),
    publishArtifact: async () => ({ status: 'published', artifactDigest: 'f'.repeat(64) })
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'GODOT_EXPORT_PUBLICATION_NOT_CONFIRMED');
});

test('rejects aborts and missing trusted runner boundaries without side effects', async () => {
  let calls = 0;
  const args = await input();
  const missing = await executeGodotWebExport(args);
  assert.equal(missing.status, 'failed');
  assert.equal(missing.reason, 'GODOT_EXPORT_EXECUTOR_BOUNDARIES_REQUIRED');
  const controller = new AbortController();
  controller.abort();
  const aborted = await executeGodotWebExport({
    ...args, signal: controller.signal,
    executeCommand: async () => { calls++; return { status: 'completed', exitCode: 0 }; },
    readExportFiles: async () => exported(),
    publishArtifact: async () => ({ status: 'published', artifactDigest: 'a'.repeat(64) })
  });
  assert.equal(aborted.status, 'failed');
  assert.equal(aborted.reason, 'GODOT_EXPORT_ABORTED');
  assert.equal(calls, 0);
});


test('detects an artifact publisher that mutates exported bytes during upload', async () => {
  const files = exported();
  const result = await executeGodotWebExport({
    ...await input(),
    executeCommand: async () => ({ status: 'completed', exitCode: 0 }),
    readExportFiles: async () => files,
    publishArtifact: async payload => {
      files[3].bytes[0] = 9;
      return { status: 'published', artifactDigest: payload.manifest.artifactDigest };
    }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'GODOT_EXPORT_BYTES_MUTATED_DURING_PUBLISH');
});
