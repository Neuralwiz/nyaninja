import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGodotHeadlessAdapter } from '../src/adapters/creative/godot-headless-adapter.mjs';

const VERIFY = new URL('../container/godot-laboratory-verify.py', import.meta.url);
const SMOKE = new URL('../container/godot-headless-smoke.py', import.meta.url);
const DOCKERFILE = new URL('../container/Dockerfile', import.meta.url);
const INSTALL = new URL('../container/godot-install.sh', import.meta.url);

function runPython(script, args, env) {
  return spawnSync('python3', [script.pathname, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 20_000
  });
}

test('Laboratory Dockerfile pins official Godot 4.7-stable archives and fail-closed verification', async () => {
  const dockerfile = await readFile(DOCKERFILE, 'utf8');
  const install = await readFile(INSTALL, 'utf8');
  assert.match(dockerfile, /godot-install\.sh/);
  assert.match(dockerfile, /godot-laboratory-verify\.py preflight/);
  assert.match(dockerfile, /godot-laboratory-verify\.py accept/);
  assert.match(install, /4\.7-stable/);
  assert.match(install, /b639ca9c1ddea39bb3df89bd5283a51ca6047467abe6b25e9436566f2b2082ede633025073989ecf39c7d5d3c2493d80ea13e3af6dd5e261bbf89e462d6d2214/);
  assert.match(install, /1035dfde4edcc2472bb0c0b9610ce3ee9302642c2b9957e9066372f9f6bb759ab250c8887551a66f0bc5f51bbd9a58bb45e33a0f29844e97615a9b1138c1120e/);
  assert.match(install, /sha512sum -c/);
});

test('missing Godot never produces a passing Laboratory verification', () => {
  const env = { PATH: '/usr/bin:/bin', GODOT_EXPORT_TEMPLATES: '/tmp/nyaninja-missing-godot-templates' };
  for (const mode of ['preflight', 'smoke', 'accept']) {
    const result = runPython(VERIFY, [mode], env);
    assert.notEqual(result.status, 0, mode + ' must not pass without Godot');
    assert.match(result.stdout, /"status": "not_run"/);
    assert.match(result.stdout, /GODOT_HEADLESS_NOT_INSTALLED/);
    assert.doesNotMatch(result.stdout, /"status": "passed"/);
  }
  const smoke = runPython(SMOKE, [], env);
  assert.notEqual(smoke.status, 0);
  assert.match(smoke.stdout, /GODOT_HEADLESS_NOT_INSTALLED/);
});

test('missing export templates never produce a passing Laboratory verification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-godot-stub-'));
  const stub = join(root, 'godot');
  await writeFile(stub, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "4.7.stable.official.stub"; exit 0; fi\nexit 0\n');
  await chmod(stub, 0o755);
  const env = {
    PATH: root + ':/usr/bin:/bin',
    HOME: root,
    GODOT_EXPORT_TEMPLATES: join(root, 'missing-templates')
  };
  for (const mode of ['preflight', 'smoke', 'accept']) {
    const result = runPython(VERIFY, [mode], env);
    assert.notEqual(result.status, 0, mode + ' must not pass without export templates');
    assert.match(result.stdout, /"status": "not_run"/);
    assert.match(result.stdout, /GODOT_EXPORT_TEMPLATES_MISSING/);
    assert.doesNotMatch(result.stdout, /"status": "passed"/);
  }
});

test('Godot headless adapter treats missing templates as not_run', async () => {
  const adapter = createGodotHeadlessAdapter({
    executionAgent: {
      async executeTerminal() {
        return { exitCode: 2, stdout: 'GODOT_EXPORT_TEMPLATES_MISSING\n{"status":"not_run"}' };
      }
    },
    projectCoordinator: {
      async getWorkspaceExecutionSnapshot() {
        return { revision: 1, files: [] };
      }
    }
  });
  const glbBytes = new Uint8Array([1, 2, 3]);
  const { createHash } = await import('node:crypto');
  const smoke = await adapter.smoke({
    glbBytes,
    glbSha256: createHash('sha256').update(glbBytes).digest('hex')
  });
  assert.equal(smoke.status, 'not_run');
  assert.equal(smoke.reason, 'GODOT_EXPORT_TEMPLATES_MISSING');
  assert.equal(smoke.gameplay, 'not_run');
  assert.notEqual(smoke.status, 'produced');
});
