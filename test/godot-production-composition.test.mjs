import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GODOT_TOOLCHAIN_PROBE_COMMAND,
  argvToFixedCommand,
  parseGodotToolchainObservation,
  runGodotProductionBuild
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

test('production project_build calls the Godot composition path', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /runGodotProductionBuild/);
  assert.doesNotMatch(source, /GODOT_PRODUCTION_TOOLCHAIN_NOT_CONFIGURED/);
});
