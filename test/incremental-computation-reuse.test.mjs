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

const sphere = [{ kind: 'sphere', center: [0, 0, 0.4], radius: 0.32 }];
const cup = [
  { kind: 'box', center: [0, 0, 0.3], halfExtents: [0.4, 0.3, 0.25] },
  { kind: 'box', center: [0, 0, 0.34], halfExtents: [0.38, 0.28, 0.25], mode: 'subtract' }
];

function receipt(ran, op) {
  return ran.result?.receipts?.findLast(item => item.op === op)?.output ?? null;
}

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-reuse-'));
  try {
    return await fn(createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    }));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

const compareScript = [
  'import blender_geom_lib as geom',
  'obj = bpy.data.objects["Body"]',
  'full = geom.measure_feature_report(obj, reuse=False)',
  'reused = geom.measure_feature_report(obj, reuse=True)',
  'full_cov = geom.measure_surface_coverage(obj, reuse=False)',
  'reused_cov = geom.measure_surface_coverage(obj, reuse=True)',
  'result = {',
  '  "fullPreserved": full.get("preserved"),',
  '  "reusedPreserved": reused.get("preserved"),',
  '  "fullLost": full.get("lostFeatures"),',
  '  "reusedLost": reused.get("lostFeatures"),',
  '  "fullPassed": full.get("surfaceAgreement", {}).get("passed"),',
  '  "reusedPassed": reused.get("surfaceAgreement", {}).get("passed"),',
  '  "fullCoverage": full_cov.get("percent"),',
  '  "reusedCoverage": reused_cov.get("percent"),',
  '  "reuse": geom.computation_reuse_stats()',
  '}'
].join('\n');

async function buildMutateCompare(runner, primitives, mutate = null) {
  const built = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: [
      { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, maxVertices: 6000, primitives } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
    ]
  });
  assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
  const mesh = receipt(built, 'add_sdf_mesh');
  const ran = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resumeBlend: 'assets/application/scene.blend',
    operations: [
      ...(mutate ? [{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/mutate.py', source: mutate } }] : []),
      { op: 'run_isolated_script', args: { path: 'assets/application/scripts/compare-reuse.py', source: compareScript } }
    ]
  });
  assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 1200));
  return { mesh, compare: receipt(ran, 'run_isolated_script')?.result };
}

function assertVerdictsMatch(compare, label) {
  assert.equal(compare.fullPreserved, compare.reusedPreserved, label + ' preserved');
  assert.deepEqual(compare.fullLost, compare.reusedLost, label + ' lostFeatures');
  assert.equal(compare.fullPassed, compare.reusedPassed, label + ' surfaceAgreement');
  assert.equal(compare.fullCoverage, compare.reusedCoverage, label + ' coverage');
}

test('identical SDF batches reuse the previous evaluation without changing values', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [{ op: 'run_isolated_script', args: {
        path: 'assets/application/scripts/sdf-batch-reuse.py',
        source: [
          'import blender_geom_lib as geom',
          'import numpy as np',
          'points = np.array([[0.0, 0.0, 0.0], [0.2, 0.0, 0.0], [0.0, 0.3, 0.1]], dtype=float)',
          'primitives = [{"kind": "sphere", "center": [0.0, 0.0, 0.0], "radius": 0.25, "mode": "union", "smoothK": 0.0}]',
          'first = geom.evaluate_sdf_batch(points, primitives, 0.0)',
          'second = geom.evaluate_sdf_batch(points, primitives, 0.0)',
          'stats = geom.sdf_batch_reuse_stats()',
          'result = {"equal": bool(np.array_equal(first, second)), "hits": stats["hits"], "misses": stats["misses"]}'
        ].join('\n')
      } }]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 800));
    const result = receipt(ran, 'run_isolated_script')?.result;
    assert.equal(result.equal, true, JSON.stringify(result));
    assert.equal(result.hits >= 1, true, JSON.stringify(result));
    assert.equal(result.misses >= 1, true, JSON.stringify(result));
  });
});

test('cup receipt uses independent full verification and records source reuse', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const { mesh } = await buildMutateCompare(runner, cup);
    assert.equal(mesh.finalVerification, 'full', JSON.stringify(mesh));
    assert.equal(typeof mesh.computationReuse?.hits, 'number', JSON.stringify(mesh.computationReuse));
    assert.equal(typeof mesh.computationReuse?.misses, 'number', JSON.stringify(mesh.computationReuse));
    assert.ok(mesh.computationReuse.hits > 0, JSON.stringify(mesh.computationReuse));
    assert.equal(typeof mesh.computationReuse?.sourceDigest, 'string');
    assert.equal(mesh.computationReuse.sourceDigest.length, 64);
    assert.equal(mesh.featureReport.preserved, true, JSON.stringify(mesh.featureReport));
  });
});

test('incremental and full recomputation agree on good and adversarial holdouts', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const goodCup = await buildMutateCompare(runner, cup);
    assertVerdictsMatch(goodCup.compare, 'good-cup');
    assert.equal(goodCup.compare.fullPreserved, true);

    const goodSphere = await buildMutateCompare(runner, sphere);
    assertVerdictsMatch(goodSphere.compare, 'good-sphere');
    assert.equal(goodSphere.compare.fullPreserved, true);

    const coarse = await buildMutateCompare(runner, cup, [
      'import bpy',
      'obj = bpy.data.objects["Body"]',
      'outer = [(-0.4,-0.3,0.05),(0.4,-0.3,0.05),(0.4,0.3,0.05),(-0.4,0.3,0.05),(-0.4,-0.3,0.55),(0.4,-0.3,0.55),(0.4,0.3,0.55),(-0.4,0.3,0.55)]',
      'inner = [(-0.38,-0.28,0.09),(0.38,-0.28,0.09),(0.38,0.28,0.09),(-0.38,0.28,0.09),(-0.38,-0.28,0.55),(0.38,-0.28,0.55),(0.38,0.28,0.55),(-0.38,0.28,0.55)]',
      'verts = outer + inner',
      'faces = [',
      ' (0,1,2,3),(4,7,6,5),(0,4,5,1),(1,5,6,2),(2,6,7,3),(3,7,4,0),',
      ' (8,11,10,9),(12,13,14,15),(8,9,13,12),(9,10,14,13),(10,11,15,14),(11,8,12,15),',
      ' (4,5,13,12),(5,6,14,13),(6,7,15,14),(7,4,12,15)',
      ']',
      'mesh = bpy.data.meshes.new("CoarseCup")',
      'mesh.from_pydata(verts, [], faces)',
      'mesh.update()',
      'old = obj.data',
      'obj.data = mesh',
      'bpy.data.meshes.remove(old)',
      'result = {"vertices": len(obj.data.vertices)}'
    ].join('\n'));
    assertVerdictsMatch(coarse.compare, 'coarse-cup');
    assert.equal(coarse.compare.fullPreserved, false);
    assert.ok(coarse.compare.fullCoverage >= 95);

    const inflated = await buildMutateCompare(runner, sphere, [
      'obj = bpy.data.objects["Body"]',
      'cx, cy, cz = 0.0, 0.0, 0.4',
      'for v in obj.data.vertices:',
      '    v.co.x = cx + (v.co.x - cx) * 1.02',
      '    v.co.y = cy + (v.co.y - cy) * 1.02',
      '    v.co.z = cz + (v.co.z - cz) * 1.02',
      'obj.data.update()',
      'result = {"ok": True}'
    ].join('\n'));
    assertVerdictsMatch(inflated.compare, 'inflated-sphere');
    assert.equal(inflated.compare.fullPreserved, false);

    const dented = await buildMutateCompare(runner, sphere, [
      'obj = bpy.data.objects["Body"]',
      'for v in obj.data.vertices:',
      '    if v.co.z > 0.62: v.co.z -= 0.03',
      'obj.data.update()',
      'result = {"ok": True}'
    ].join('\n'));
    assertVerdictsMatch(dented.compare, 'dented-sphere');
    assert.equal(dented.compare.fullPreserved, false);
  });
});
