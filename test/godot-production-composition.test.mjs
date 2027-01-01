import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GODOT_TOOLCHAIN_PROBE_COMMAND,
  argvToFixedCommand,
  godotBuildAttemptId,
  godotSourceRevision,
  parseGodotToolchainObservation,
  runGodotProductionBuild,
  workspaceDigestFromFiles
} from '../src/adapters/game/godot-production-composition.mjs';

const godotFiles = [
  { path: 'project.godot', content: 'config_version=5\n', sha256: 'a'.repeat(64) },
  { path: 'export_presets.cfg', content: '[preset.0]\n', sha256: 'b'.repeat(64) }
];

test('probe command is fixed and observation parsing ignores surrounding logs', () => {
  assert.match(GODOT_TOOLCHAIN_PROBE_COMMAND, /^python3 - <<'PY'/);
  const observation = parseGodotToolchainObservation([
    'noise',
    JSON.stringify({
      schema: 'nyaninja/godot-toolchain-observation/v1',
      status: 'not_run',
      reason: 'GODOT_HEADLESS_NOT_INSTALLED'
    })
  ].join('\n'));
  assert.equal(observation.reason, 'GODOT_HEADLESS_NOT_INSTALLED');
});

test('missing Godot never becomes a passed build', async () => {
  const result = await runGodotProductionBuild({
    files: godotFiles,
    executeProbe: async () => ({
      exitCode: 2,
      stdout: JSON.stringify({
        schema: 'nyaninja/godot-toolchain-observation/v1',
        status: 'not_run',
        reason: 'GODOT_HEADLESS_NOT_INSTALLED',
        executable: null,
        binarySha256: null,
        exportTemplateSha256: null
      })
    })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'GODOT_HEADLESS_NOT_INSTALLED');
  assert.equal(result.buildCommandStatus, 'not_run');
  assert.equal(result.gameplayStatus, 'not_run');
  assert.equal(result.runtimeSelection.selected, null);
});

test('missing export templates never become a passed build', async () => {
  const result = await runGodotProductionBuild({
    files: godotFiles,
    executeProbe: async () => ({
      exitCode: 3,
      stdout: JSON.stringify({
        schema: 'nyaninja/godot-toolchain-observation/v1',
        status: 'not_run',
        reason: 'GODOT_EXPORT_TEMPLATES_MISSING',
        executable: '/usr/local/bin/godot',
        version: '4.8.stable',
        binarySha256: 'c'.repeat(64),
        exportTemplateSha256: null
      })
    })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'GODOT_EXPORT_TEMPLATES_MISSING');
  assert.equal(result.gameplayStatus, 'not_run');
});

test('observed Godot without a conformance receipt stays unverified', async () => {
  const result = await runGodotProductionBuild({
    files: godotFiles,
    executeProbe: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({
        schema: 'nyaninja/godot-toolchain-observation/v1',
        status: 'observed',
        reason: null,
        executable: '/usr/local/bin/godot',
        version: '4.8.stable',
        binarySha256: 'c'.repeat(64),
        exportTemplatePath: '/opt/godot/export_templates/web_release.zip',
        exportTemplateSha256: 'd'.repeat(64)
      })
    })
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'GODOT_CONFORMANCE_RECEIPT_MISSING');
  assert.equal(result.runtimeSelection.status, 'verification_required');
  assert.equal(result.toolchainObservation.binarySha256, 'c'.repeat(64));
});

test('export argv cannot introduce a shell command', () => {
  assert.equal(
    argvToFixedCommand(['/usr/local/bin/godot', '--headless', '--path', '.', '--quit']),
    '/usr/local/bin/godot --headless --path . --quit'
  );
  assert.throws(() => argvToFixedCommand(['/usr/local/bin/godot', '--path', '.', ';', 'id']), /GODOT_EXPORT_ARGV_INVALID/);
});

test('Godot source revision is snapshot.manifestSha256, not the sequence number', () => {
  const snapshot = {
    revision: 7,
    manifestSha256: 'e'.repeat(64),
    files: godotFiles
  };
  assert.equal(godotSourceRevision(snapshot), snapshot.manifestSha256);
  assert.notEqual(godotSourceRevision(snapshot), String(snapshot.revision));
  assert.equal(godotSourceRevision({ revision: 7, files: godotFiles }), null);
  assert.notEqual(godotSourceRevision({ revision: 7, files: godotFiles }), workspaceDigestFromFiles(godotFiles));
});

test('Godot build attempt ids are deterministic and match the binder pattern', () => {
  const input = {
    missionId: '3f1c0a6e-2b94-4d11-9c0a-7e8f1a2b3c4d',
    projectId: 'a'.repeat(32),
    sourceRevision: 'e'.repeat(64),
    workspaceRevision: 7
  };
  const first = godotBuildAttemptId(input);
  const second = godotBuildAttemptId(input);
  assert.equal(first, second);
  assert.match(first, /^[a-z][a-z0-9._/-]{1,119}$/);
  assert.notEqual(first, input.missionId);
  assert.doesNotMatch(input.missionId, /^[a-z][a-z0-9._/-]{1,119}$/);
  assert.notEqual(godotBuildAttemptId({ ...input, workspaceRevision: 8 }), first);
  const digitPrefixed = godotBuildAttemptId({ ...input, missionId: '9f1c0a6e-2b94-4d11-9c0a-7e8f1a2b3c4d' });
  assert.match(digitPrefixed, /^[a-z][a-z0-9._/-]{1,119}$/);
  assert.notEqual(digitPrefixed, '9f1c0a6e-2b94-4d11-9c0a-7e8f1a2b3c4d');
});

test('production project_build calls the Godot composition path', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /runGodotProductionBuild/);
  assert.match(source, /godotSourceRevision\(snapshot\)/);
  assert.match(source, /godotBuildAttemptId\(/);
  assert.doesNotMatch(source, /sourceRevision: typeof snapshot\.revision === 'string'/);
  assert.doesNotMatch(source, /buildAttemptId: missionId \? String\(missionId\)/);
  assert.match(source, /executeBrowserScoped/);
  assert.match(source, /runtimeOrigin/);
  assert.match(source, /candidates: \[\]/);
  assert.doesNotMatch(source, /publishArtifact:\s*(?:async\s*)?\(/);
  assert.doesNotMatch(source, /GODOT_PRODUCTION_TOOLCHAIN_NOT_CONFIGURED/);
});

test('referenced project GLB changes build identity and cannot overwrite source', async () => {
  const { godotBuildInputs } = await import('../src/runner/project-binary-assets.mjs');
  const { createHash } = await import('node:crypto');
  const projectId = 'c'.repeat(32);
  const path = 'public/assets/actor.glb';
  const files = [...godotFiles, { path: 'level.tscn', content: '[ext_resource path="res://public/assets/actor.glb"]' }];
  async function load(bytes, sources = files) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const size = bytes.length;
    const asset = { scope: 'game', assetId: 'actor', path, contentType: 'model/gltf-binary', size, sha256,
      objectKey: 'projects/' + projectId + '/assets/' + sha256 };
    return godotBuildInputs({ listProjectAssets: async () => [asset] },
      { get: async () => ({ size, customMetadata: { projectId, sha256 }, arrayBuffer: async () => Buffer.from(bytes) }) },
      projectId, sources, 'game');
  }
  const a = await load('A'), b = await load('B');
  assert.equal(a.assets[0].path, path);
  assert.notEqual(godotBuildAttemptId({ binaryAssetDigest: a.digest }), godotBuildAttemptId({ binaryAssetDigest: b.digest }));
  assert.deepEqual(await load('A', godotFiles), { assets: [], digest: null });
  await assert.rejects(load('A', [...files, { path, content: 'source' }]), /ASSET_PATH_COLLISION/);
});

test('do not accept observed stdout from an unsuccessful probe', async () => {
  const stdout = JSON.stringify({ schema: 'nyaninja/godot-toolchain-observation/v1', status: 'observed',
    executable: '/usr/bin/godot', binarySha256: 'a'.repeat(64), exportTemplateSha256: 'b'.repeat(64) });
  for (const flags of [{ exitCode: 1 }, { exitCode: 0, timedOut: true }, { exitCode: 0, logTruncated: true }]) {
    const result = await runGodotProductionBuild({ files: godotFiles, executeProbe: async () => ({ stdout, ...flags }) });
    assert.equal(result.reason, 'GODOT_TOOLCHAIN_OBSERVATION_INVALID');
  }
});
