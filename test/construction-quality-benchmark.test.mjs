import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp',
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('construction quality benchmark records separate measurements without a universal score', { skip: !blenderAvailable }, async () => {
  const artifactDir = path.join('/tmp', 'nyaninja-quality-benchmark');
  const ran = spawnSync(process.execPath, ['scripts/run-construction-quality-benchmark.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NYANINJA_QUALITY_BENCHMARK_DIR: artifactDir },
    timeout: 180000
  });
  assert.equal(ran.status, 0, ran.stderr || ran.stdout.slice(-800));
  const receipt = JSON.parse(await readFile(path.join(artifactDir, 'receipt.json'), 'utf8'));
  assert.equal(receipt.schema, 'nyaninja/construction-quality-benchmark/v1');
  assert.equal(receipt.visualQuality, 'not_run');
  assert.equal(receipt.autonomousLiveIntelligence, 'not_run');
  assert.equal(Object.hasOwn(receipt, 'qualityScore'), false);
  assert.equal(receipt.cases.length >= 5, true);
  for (const item of receipt.cases) {
    assert.equal(typeof item.id, 'string');
    assert.equal(Number.isFinite(item.elapsedMs), true);
    assert.equal(Number.isFinite(item.toolCalls), true);
  }
});
