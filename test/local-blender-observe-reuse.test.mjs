import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('local Laboratory observe reuses a valid Blender capability snapshot', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-observe-reuse-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const first = await runner.observe();
    const second = await runner.observe();
    assert.equal(typeof first.blenderAvailable, 'boolean');
    assert.equal(first.blenderAvailable, second.blenderAvailable);
    assert.equal(second.toolchainReused, true, JSON.stringify(second));
    assert.equal(first.toolchainReused, false);
    assert.equal(typeof first.toolchain.find(item => item.name === 'numpy')?.available, 'boolean');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('missing Blender is observed as unavailable and the snapshot is reused', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-observe-missing-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      blenderBin: path.join(workspace, 'missing-blender'),
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const first = await runner.observe();
    const second = await runner.observe();
    assert.equal(first.blenderAvailable, false, JSON.stringify(first));
    assert.equal(first.toolchain.find(item => item.name === 'blender')?.available, false);
    assert.equal(second.toolchainReused, true, JSON.stringify(second));
    assert.equal(second.blenderAvailable, false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
