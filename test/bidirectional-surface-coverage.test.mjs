import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

// Measured on main 18388743 before source-to-mesh coverage existed.
// The cup stayed closed and manifold with a tiny mesh-to-field p95, while
// receipts reported neither coverage nor missed source-surface regions.
const previousCup = Object.freeze({
  closed: true,
  components: 1,
  nonManifoldEdges: 0,
  vertices: 26,
  deviationP95: 0.000028,
  coverage: null
});

const sphere = [{ kind: 'sphere', center: [0, 0, 0.4], radius: 0.32 }];
const cup = [
  { kind: 'box', center: [0, 0, 0.3], halfExtents: [0.4, 0.3, 0.25] },
  { kind: 'box', center: [0, 0, 0.34], halfExtents: [0.38, 0.28, 0.25], mode: 'subtract' }
];

function receipt(ran, op) {
  return ran.result?.receipts?.find(item => item.op === op)?.output ?? null;
}

function assertCoverageShape(coverage, label) {
  assert.equal(typeof coverage?.percent, 'number', label + ' coverage.percent');
  assert.equal(typeof coverage?.missP95, 'number', label + ' coverage.missP95');
  assert.equal(typeof coverage?.missMax, 'number', label + ' coverage.missMax');
  assert.equal(typeof coverage?.samples, 'number', label + ' coverage.samples');
  assert.equal(typeof coverage?.tolerance, 'number', label + ' coverage.tolerance');
  assert.equal(coverage.independentOfMeshVertices, true, label + ' samples the source zero-set');
  assert.equal(Array.isArray(coverage.missedRegions), true, label + ' missedRegions');
}

test('SDF receipts measure source-to-mesh coverage independently of mesh vertices', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-coverage-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 16, smoothK: 0, primitives: sphere } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    const mesh = receipt(built, 'add_sdf_mesh');
    assert.ok(mesh?.deviation?.p95 < 0.02, JSON.stringify(mesh));
    assertCoverageShape(mesh.coverage, 'sphere');
    assert.ok(mesh.coverage.samples > mesh.vertices, JSON.stringify(mesh.coverage));
    assert.ok(mesh.coverage.percent >= 95, JSON.stringify(mesh.coverage));
    assert.ok(mesh.coverage.missP95 <= mesh.coverage.tolerance, JSON.stringify(mesh.coverage));
    assert.equal(mesh.tradeoff.coveragePercent, mesh.coverage.percent);
    assert.equal(mesh.tradeoff.visualQuality, 'not_run');

    const cupBuilt = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, primitives: cup } },
        { op: 'analyze_topology', args: { name: 'Body' } }
      ]
    });
    assert.equal(cupBuilt.status, 'ok', JSON.stringify(cupBuilt).slice(0, 800));
    const cupMesh = receipt(cupBuilt, 'add_sdf_mesh');
    const cupTopo = receipt(cupBuilt, 'analyze_topology');
    assert.equal(cupMesh.closed, true);
    assert.equal(cupTopo.nonManifoldEdges, 0);
    assert.ok(cupMesh.deviation.p95 < 0.02);
    assertCoverageShape(cupMesh.coverage, 'cup');
    assert.ok(previousCup.coverage === null);
    assert.ok(previousCup.deviationP95 < 0.001);

    const sphereAgain = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 16, smoothK: 0, primitives: sphere } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(sphereAgain.status, 'ok', JSON.stringify(sphereAgain).slice(0, 800));
    const openedSphere = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/open-sphere.py',
          source: [
            'import bmesh',
            'obj = bpy.data.objects["Body"]',
            'bm = bmesh.new()',
            'bm.from_mesh(obj.data)',
            'remove = [face for face in bm.faces if face.calc_center_median().z > 0.4]',
            'bmesh.ops.delete(bm, geom=remove, context="FACES")',
            'bm.to_mesh(obj.data)',
            'bm.free()',
            'obj.data.update()',
            'result = {"removedFaces": len(remove), "faces": len(obj.data.polygons)}'
          ].join('\n')
        } },
        { op: 'measure_coverage', args: { name: 'Body', tolerance: 0.02 } }
      ]
    });
    assert.equal(openedSphere.status, 'ok', JSON.stringify(openedSphere).slice(0, 1200));
    const missed = receipt(openedSphere, 'measure_coverage');
    assertCoverageShape(missed.coverage, 'opened-sphere');
    assert.ok(missed.coverage.percent < 90, JSON.stringify(missed.coverage));
    assert.ok(missed.coverage.missMax > 0.02, JSON.stringify(missed.coverage));
    assert.ok(missed.coverage.missedRegions.length > 0, JSON.stringify(missed.coverage));
    assert.ok(missed.coverage.missedRegions[0].center[2] > 0.4, JSON.stringify(missed.coverage.missedRegions));

    const cupAgain = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, maxVertices: 6000, primitives: cup } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(cupAgain.status, 'ok', JSON.stringify(cupAgain).slice(0, 800));
    const openedCup = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/remove-inner-walls.py',
          source: [
            'import bmesh',
            'obj = bpy.data.objects["Body"]',
            'bm = bmesh.new()',
            'bm.from_mesh(obj.data)',
            'remove = [face for face in bm.faces if abs(face.calc_center_median().x) < 0.39 and abs(face.calc_center_median().y) < 0.29 and face.calc_center_median().z > 0.08]',
            'bmesh.ops.delete(bm, geom=remove, context="FACES")',
            'bm.to_mesh(obj.data)',
            'bm.free()',
            'obj.data.update()',
            'result = {"removedFaces": len(remove), "faces": len(obj.data.polygons)}'
          ].join('\n')
        } },
        { op: 'measure_coverage', args: { name: 'Body', tolerance: 0.01 } }
      ]
    });
    assert.equal(openedCup.status, 'ok', JSON.stringify(openedCup).slice(0, 1200));
    const innerMiss = receipt(openedCup, 'measure_coverage');
    assertCoverageShape(innerMiss.coverage, 'cup-inner-walls-removed');
    assert.ok(innerMiss.coverage.percent < 90, JSON.stringify(innerMiss.coverage));
    assert.ok(innerMiss.coverage.missedSamples > 0, JSON.stringify(innerMiss.coverage));
    assert.ok(innerMiss.coverage.missedRegions.length > 0, JSON.stringify(innerMiss.coverage));
    assert.ok(innerMiss.coverage.samples !== cupMesh.vertices);

    const report = {
      schema: 'nyaninja/bidirectional-surface-coverage/v1',
      visualQuality: 'not_run',
      previousCup,
      sphere: mesh.coverage,
      cup: cupMesh.coverage,
      openedSphere: missed.coverage
    };
    const artifactDir = process.env.NYANINJA_COVERAGE_DIR;
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await writeFile(path.join(artifactDir, 'metrics.json'), JSON.stringify(report, null, 2));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
