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
  return ran.result?.receipts?.find(item => item.op === op)?.output ?? null;
}

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-blindspots-'));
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

async function buildAndMeasure(runner, primitives) {
  const built = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: [
      { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, maxVertices: 6000, primitives } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
    ]
  });
  assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
  return receipt(built, 'add_sdf_mesh');
}

async function mutateAndMeasure(runner, source) {
  const ran = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resumeBlend: 'assets/application/scene.blend',
    operations: [
      { op: 'run_isolated_script', args: { path: 'assets/application/scripts/mutate.py', source } },
      { op: 'measure_coverage', args: { name: 'Body' } },
      { op: 'measure_features', args: { name: 'Body' } },
      { op: 'analyze_topology', args: { name: 'Body' } }
    ]
  });
  assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 1200));
  return {
    coverage: receipt(ran, 'measure_coverage'),
    features: receipt(ran, 'measure_features'),
    topology: receipt(ran, 'analyze_topology')
  };
}

function assertAgreementShape(report, label) {
  const agreement = report?.featureReport?.surfaceAgreement;
  assert.equal(typeof agreement?.passed, 'boolean', label + ' surfaceAgreement.passed');
  assert.equal(typeof agreement?.normalP95, 'number', label + ' normalP95');
  assert.equal(typeof agreement?.curvatureP95, 'number', label + ' curvatureP95');
  assert.equal(typeof agreement?.featureCorrespondence, 'number', label + ' featureCorrespondence');
  assert.equal(typeof agreement?.meshToFieldP95, 'number', label + ' meshToFieldP95');
  assert.equal(typeof agreement?.fieldToMeshP95, 'number', label + ' fieldToMeshP95');
  assert.equal(typeof agreement?.topologyOk, 'boolean', label + ' topologyOk');
}

test('good cup and sphere pass independent surface agreement', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const cupMesh = await buildAndMeasure(runner, cup);
    const sphereMesh = await buildAndMeasure(runner, sphere);
    assertAgreementShape(cupMesh, 'cup');
    assertAgreementShape(sphereMesh, 'sphere');
    assert.equal(cupMesh.featureReport.surfaceAgreement.passed, true, JSON.stringify(cupMesh.featureReport.surfaceAgreement));
    assert.equal(sphereMesh.featureReport.surfaceAgreement.passed, true, JSON.stringify(sphereMesh.featureReport.surfaceAgreement));
    assert.equal(cupMesh.featureReport.preserved, true, JSON.stringify(cupMesh.featureReport));
    assert.equal(sphereMesh.featureReport.preserved, true, JSON.stringify(sphereMesh.featureReport));
  });
});

test('a coarse planar cup can score full coverage and must still fail surface agreement', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    await buildAndMeasure(runner, cup);
    const measured = await mutateAndMeasure(runner, [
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
      'result = {"vertices": len(obj.data.vertices), "faces": len(obj.data.polygons)}'
    ].join('\n'));
    assert.ok(measured.coverage.coverage.percent >= 95, JSON.stringify(measured.coverage.coverage));
    assert.ok(measured.coverage.deviation.p95 < 0.05, JSON.stringify(measured.coverage.deviation));
    assertAgreementShape(measured.features, 'coarse-cup');
    assert.equal(measured.features.featureReport.surfaceAgreement.passed, false, JSON.stringify(measured.features.featureReport));
    assert.equal(measured.features.featureReport.preserved, false, JSON.stringify(measured.features.featureReport));
    assert.ok(measured.features.featureReport.lostFeatures.includes('surface_agreement_failed'), JSON.stringify(measured.features.featureReport.lostFeatures));
  });
});

test('an inflated sphere can keep coverage and current feature checks and must fail surface agreement', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    await buildAndMeasure(runner, sphere);
    const measured = await mutateAndMeasure(runner, [
      'obj = bpy.data.objects["Body"]',
      'cx, cy, cz = 0.0, 0.0, 0.4',
      'for v in obj.data.vertices:',
      '    v.co.x = cx + (v.co.x - cx) * 1.02',
      '    v.co.y = cy + (v.co.y - cy) * 1.02',
      '    v.co.z = cz + (v.co.z - cz) * 1.02',
      'obj.data.update()',
      'result = {"ok": True}'
    ].join('\n'));
    assert.ok(measured.coverage.coverage.percent >= 95, JSON.stringify(measured.coverage.coverage));
    assert.equal(measured.features.featureReport.cavities.lostCavity, false);
    assertAgreementShape(measured.features, 'inflated-sphere');
    assert.equal(measured.features.featureReport.surfaceAgreement.passed, false, JSON.stringify(measured.features.featureReport.surfaceAgreement));
    assert.equal(measured.features.featureReport.preserved, false, JSON.stringify(measured.features.featureReport));
  });
});

test('a dented sphere with nearly passing coverage must fail local agreement', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    await buildAndMeasure(runner, sphere);
    const measured = await mutateAndMeasure(runner, [
      'obj = bpy.data.objects["Body"]',
      'for v in obj.data.vertices:',
      '    if v.co.z > 0.62: v.co.z -= 0.03',
      'obj.data.update()',
      'result = {"ok": True}'
    ].join('\n'));
    assert.ok(measured.coverage.coverage.percent >= 95, JSON.stringify(measured.coverage.coverage));
    assertAgreementShape(measured.features, 'dented-sphere');
    assert.equal(measured.features.featureReport.surfaceAgreement.passed, false, JSON.stringify(measured.features.featureReport.surfaceAgreement));
    assert.equal(measured.features.featureReport.preserved, false, JSON.stringify(measured.features.featureReport));
  });
});
