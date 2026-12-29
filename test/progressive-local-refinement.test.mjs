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

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-refine-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    return await fn(runner);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

const objectNamed = (ran, name) => ran.result?.observation?.objects?.find(item => item.name === name) ?? null;
const receipt = (ran, op) => ran.result?.receipts?.find(item => item.op === op)?.output ?? null;

test('local refinement raises detail only where edges exceed tolerance and keeps other objects', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: {
          name: 'Body', resolution: 12, smoothK: 0, tolerance: 0,
          primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.5 }]
        } },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Keeper', location: [2, 0, 0.2], scale: [0.2, 0.2, 0.2] } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));
    const keeper = objectNamed(built, 'Keeper');
    const before = objectNamed(built, 'Body');
    const refined = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'refine_local', args: { name: 'Body', tolerance: 0.08, maxVertices: 2500 } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(refined.status, 'ok', JSON.stringify(refined).slice(0, 600));
    const report = receipt(refined, 'refine_local');
    assert.ok(report.verticesAfter > report.verticesBefore, JSON.stringify(report));
    assert.ok(report.verticesAfter <= 2500);
    assert.ok(report.regions.length >= 1);
    assert.equal(report.tradeoff.maxVertices, 2500);
    assert.equal(report.tradeoff.tolerance, 0.08);
    assert.ok(report.tradeoff.growth > 1);
    assert.ok(report.tradeoff.estimatedExportBytesAfter > report.tradeoff.estimatedExportBytesBefore);
    assert.equal(objectNamed(refined, 'Keeper').meshIdentity, keeper.meshIdentity);
    assert.deepEqual(objectNamed(refined, 'Keeper').worldBounds, keeper.worldBounds);
    assert.notEqual(objectNamed(refined, 'Body').meshIdentity, before.meshIdentity);

    const capped = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'refine_local', args: { name: 'Body', tolerance: 0.01, maxVertices: report.verticesAfter } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(capped.status, 'ok', JSON.stringify(capped).slice(0, 500));
    assert.equal(receipt(capped, 'refine_local').verticesAfter, report.verticesAfter);
    assert.equal(receipt(capped, 'refine_local').tradeoff.budgetReached, true);
  });
});

test('local refinement never exceeds maxVertices when faces add interior vertices', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: {
          name: 'Body', resolution: 12, smoothK: 0, tolerance: 0,
          primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.5 }]
        } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));
    const before = objectNamed(built, 'Body').vertices;
    const tight = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'refine_local', args: { name: 'Body', tolerance: 0.08, maxVertices: before + 26 } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(tight.status, 'ok', JSON.stringify(tight).slice(0, 600));
    const report = receipt(tight, 'refine_local');
    assert.ok(report.verticesAfter <= before + 26, JSON.stringify(report));
    assert.equal(objectNamed(tight, 'Body').vertices, report.verticesAfter);
  });
});

test('local refinement still subdivides a triangle that fits the remaining vertex budget', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
    for (let index = 0; index < 61; index += 1) vertices.push([10 + index, 10, 0]);
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_mesh', args: { name: 'Sheet', vertices, faces: [[0, 1, 2]] } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));
    const before = objectNamed(built, 'Sheet').vertices;
    assert.equal(before, 64);
    const refined = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'refine_local', args: { name: 'Sheet', tolerance: 0.5, maxVertices: 67 } },
        { op: 'inspect', args: {} }
      ]
    });
    assert.equal(refined.status, 'ok', JSON.stringify(refined).slice(0, 600));
    const report = receipt(refined, 'refine_local');
    assert.equal(report.verticesAfter, 67, JSON.stringify(report));
    assert.equal(objectNamed(refined, 'Sheet').vertices, 67);
  });
});
