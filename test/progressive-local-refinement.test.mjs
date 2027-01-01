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

test('region-scoped refinement leaves the rest of the same mesh unchanged', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const source = [
      'obj = bpy.data.objects["Body"]',
      'bottom = sorted((round(v.co.x, 6), round(v.co.y, 6), round(v.co.z, 6)) for v in obj.data.vertices if v.co.z < 0.25)',
      'result = {"count": len(bottom), "vertices": bottom}'
    ].join('\n');
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: {
          name: 'Body', resolution: 12, smoothK: 0, tolerance: 0,
          primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.5 }]
        } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/before.py', source } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 400));
    const before = receipt(built, 'run_isolated_script').result;
    const refined = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'refine_local', args: {
          name: 'Body', tolerance: 0.08, maxVertices: 2500,
          center: [0, 0, 0.95], radius: 0.18
        } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/after.py', source } }
      ]
    });
    assert.equal(refined.status, 'ok', JSON.stringify(refined).slice(0, 600));
    const report = receipt(refined, 'refine_local');
    assert.deepEqual(report.region, { center: [0, 0, 0.95], radius: 0.18 });
    assert.equal(report.outsidePreserved, true, JSON.stringify(report));
    assert.ok(report.verticesAfter > report.verticesBefore, JSON.stringify(report));
    assert.ok(report.regions.every(region => {
      const dx = region.center[0] - 0;
      const dy = region.center[1] - 0;
      const dz = region.center[2] - 0.95;
      return Math.hypot(dx, dy, dz) <= 0.18;
    }), JSON.stringify(report.regions));
    assert.deepEqual(receipt(refined, 'run_isolated_script').result, before);
  });
});

test('region-scoped refinement does not subdivide edges outside the caller sphere', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const source = [
      'import blender_geom_lib as geom',
      'obj = geom.build_mesh("Sheet", [',
      '  [0.8,-0.2,0],[0.8,0.2,0],[0.6,0.0,0.2],',
      '  [1.1,-0.1,0],[1.1,0.1,0],[1.3,0.0,0.2]',
      '], [[0,1,2],[3,4,5]])',
      'report = geom.refine_local(obj, 0.1, 64, center=[0,0,0], radius=1.0)',
      'outside_new = [tuple(round(c, 6) for c in v.co) for v in obj.data.vertices',
      '  if (v.co.x ** 2 + v.co.y ** 2 + v.co.z ** 2) > 1.0 + 1e-9',
      '  and tuple(round(c, 6) for c in v.co) not in {(1.1,-0.1,0),(1.1,0.1,0),(1.3,0.0,0.2)}]',
      'result = {"after": len(obj.data.vertices), "outsideNew": outside_new, "regions": report["regions"]}'
    ].join('\n');
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/scope.py', source } }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 600));
    const result = receipt(ran, 'run_isolated_script').result;
    assert.deepEqual(result.outsideNew, [], JSON.stringify(result));
    assert.ok(result.after > 6, JSON.stringify(result));
  });
});


test('failed local refinement restores the original shared mesh', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const source = [
      'import blender_geom_lib as geom',
      'obj = geom.build_mesh("Sheet", [[0,0,0],[1,0,0],[0,1,0]], [[0,1,2]])',
      'original = obj.data',
      'other = bpy.data.objects.new("Shared", original)',
      'bpy.context.scene.collection.objects.link(other)',
      'before = [tuple(v.co) for v in original.vertices]',
      'check = geom._outside_vertices_preserved',
      'geom._outside_vertices_preserved = lambda *args: False',
      'failed = False',
      'try:',
      '    geom.refine_local(obj, 0.1, 100)',
      'except ValueError as exc:',
      '    failed = str(exc) == "BLENDER_REFINEMENT_PRESERVATION_FAILED"',
      'finally:',
      '    geom._outside_vertices_preserved = check',
      'result = {"failed": failed, "originalRestored": obj.data == original, "sharedRestored": other.data == original, "coordinatesPreserved": before == [tuple(v.co) for v in original.vertices]}'
    ].join('\\n');
    const ran = await runner.run({ schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/rollback.py', source } }] });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 600));
    assert.deepEqual(receipt(ran, 'run_isolated_script').result, { failed: true, originalRestored: true, sharedRestored: true, coordinatesPreserved: true });
  });
});


test('spatial preservation agrees with exhaustive float64 reference', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const source = [
      'import blender_geom_lib as geom',
      'import numpy as np',
      'rng = np.random.default_rng(42)',
      'base = rng.normal(size=(300,3))',
      'cases = [(base, base[::-1]), (base, base + 1e-8), (base, base + 1e-4), (base + 1000000, base + 1000000 + 1e-8), (base[:1], base[:0])]',
      'def reference(a,b):',
      '    return all(len(b) and float(np.min(np.linalg.norm(b-p,axis=1))) <= 1e-6 for p in a)',
      'result = {"matches": [geom._outside_vertices_preserved(a,b) == reference(a,b) for a,b in cases]}'
    ].join('\\n');
    const ran = await runner.run({ schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/spatial.py', source } }] });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0,600));
    assert.deepEqual(receipt(ran, 'run_isolated_script').result.matches, [true,true,true,true,true]);
  });
});


test('projection identity rejects edited geometry, transforms and unbound legacy sources', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const source = [
      'import blender_geom_lib as geom',
      'obj = bpy.data.objects["Body"]',
      'initial = geom.projection_source_status(obj)["applicable"]',
      'old = obj.data.vertices[0].co.copy()',
      'obj.data.vertices[0].co.x += 0.001',
      'edited = geom.projection_source_status(obj)["applicable"]',
      'obj.data.vertices[0].co = old',
      'obj.location.x += 0.1',
      'transformed = geom.projection_source_status(obj)["applicable"]',
      'del obj["nyaninjaProjectionIdentity"]',
      'legacy = geom.projection_source_status(obj)["applicable"]',
      'result = {"initial": initial, "edited": edited, "transformed": transformed, "legacy": legacy}'
    ].join('\\n');
    const ran = await runner.run({ schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [{ op: 'add_sdf_mesh', args: { name: 'Body', resolution: 12, smoothK: 0, tolerance: 0, primitives: [{ kind: 'sphere', center: [0,0,0], radius: 0.5 }] } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/projection_identity.py', source } }] });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0,600));
    assert.deepEqual(receipt(ran, 'run_isolated_script').result, { initial: true, edited: false, transformed: false, legacy: false });
  });
});
