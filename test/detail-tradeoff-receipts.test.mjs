import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('SDF and local refinement receipts report a selectable detail tradeoff', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-tradeoff-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: {
          name: 'Body', resolution: 12, smoothK: 0, tolerance: 0.01, maxVertices: 1200,
          primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.5 }]
        } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 500));
    const mesh = built.result.receipts.find(item => item.op === 'add_sdf_mesh')?.output;
    assert.equal(mesh.tradeoff.resolution, 12);
    assert.equal(mesh.tradeoff.tolerance, 0.01);
    assert.equal(mesh.tradeoff.maxVertices, 1200);
    assert.equal(mesh.tradeoff.vertices, mesh.vertices);
    assert.equal(mesh.tradeoff.deviationP95, mesh.deviation.p95);
    assert.equal(mesh.tradeoff.peakMemoryBytes, mesh.peakMemoryBytes);
    assert.equal(mesh.tradeoff.meshingElapsedMs, mesh.meshingElapsedMs);
    assert.ok(mesh.tradeoff.estimatedExportBytes > 0);
    assert.equal(mesh.tradeoff.visualQuality, 'not_run');

    const refined = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'refine_local', args: { name: 'Body', tolerance: 0.08, maxVertices: 2500 } }
      ]
    });
    assert.equal(refined.status, 'ok', JSON.stringify(refined).slice(0, 500));
    const report = refined.result.receipts.find(item => item.op === 'refine_local')?.output;
    assert.equal(report.tradeoff.tolerance, 0.08);
    assert.equal(report.tradeoff.maxVertices, 2500);
    assert.equal(report.tradeoff.vertices, report.verticesAfter);
    assert.equal(report.tradeoff.peakMemoryBytes, report.peakMemoryBytes);
    assert.ok(Number.isFinite(report.tradeoff.longestEdgeAfter));
    assert.ok(report.tradeoff.estimatedExportBytesAfter > 0);
    assert.equal(report.tradeoff.visualQuality, 'not_run');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
