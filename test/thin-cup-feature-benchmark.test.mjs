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

const previousCup = Object.freeze({
  vertices: 26,
  closed: true,
  nonManifoldEdges: 0,
  deviationP95: 0.000028,
  coveragePercent: 100,
  lostFeatures: ['lost_sharp_edges', 'small_details_below_sampling']
});

const cup = [
  { kind: 'box', center: [0, 0, 0.3], halfExtents: [0.4, 0.3, 0.25] },
  { kind: 'box', center: [0, 0, 0.34], halfExtents: [0.38, 0.28, 0.25], mode: 'subtract' }
];
const shell = [
  { kind: 'sphere', center: [0, 0, 0.4], radius: 0.36 },
  { kind: 'sphere', center: [0, 0, 0.4], radius: 0.33, mode: 'subtract' }
];

function receipt(ran, op) {
  return ran.result?.receipts?.find(item => item.op === op)?.output ?? null;
}

test('thin cup and spherical shell keep coverage and source features within budget', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-thin-cup-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const results = [];
    for (const item of [
      { id: 'cup', primitives: cup, components: 1 },
      { id: 'shell', primitives: shell, components: 2 }
    ]) {
      const started = Date.now();
      const ran = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resetScene: true,
        operations: [
          { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, maxVertices: 6000, primitives: item.primitives } },
          { op: 'analyze_topology', args: { name: 'Body' } },
          { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
        ]
      });
      assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 800));
      const built = receipt(ran, 'add_sdf_mesh');
      const topo = receipt(ran, 'analyze_topology');
      results.push({
        id: item.id,
        vertices: built.vertices,
        closed: built.closed,
        components: built.components,
        nonManifoldEdges: built.nonManifoldEdges,
        deviationP95: built.deviation?.p95 ?? null,
        coveragePercent: built.coverage?.percent ?? null,
        missP95: built.coverage?.missP95 ?? null,
        missMax: built.coverage?.missMax ?? null,
        lostFeatures: built.featureReport?.lostFeatures ?? null,
        preserved: built.featureReport?.preserved ?? null,
        cavity: built.featureReport?.cavities ?? null,
        volumeRatio: built.featureReport?.cavities?.volumeRatio ?? null,
        budgetSaturated: built.tradeoff?.budgetSaturated ?? null,
        allocation: built.tradeoff?.allocation ?? null,
        meshingElapsedMs: built.meshingElapsedMs,
        peakMemoryBytes: built.peakMemoryBytes,
        elapsedMs: Date.now() - started
      });
      assert.equal(built.closed, true, JSON.stringify(built));
      assert.equal(topo.nonManifoldEdges, 0, JSON.stringify(topo));
      assert.equal(built.components, item.components, JSON.stringify(built));
      assert.ok(built.vertices <= 6000, JSON.stringify(built));
      assert.ok(built.coverage.percent >= 95, JSON.stringify(built.coverage));
      assert.ok(built.coverage.missP95 <= built.coverage.tolerance, JSON.stringify(built.coverage));
      assert.equal(built.featureReport.preserved, true, JSON.stringify(built.featureReport));
      assert.deepEqual(built.featureReport.lostFeatures, []);
      assert.equal(built.featureReport.cavities.lostCavity, false, JSON.stringify(built.featureReport.cavities));
      assert.equal(built.featureReport.cavities.volumeMismatch, false, JSON.stringify(built.featureReport.cavities));
      assert.ok(built.featureReport.cavities.volumeRatio > 0.8 && built.featureReport.cavities.volumeRatio < 1.25,
        JSON.stringify(built.featureReport.cavities));
      assert.equal(built.tradeoff.budgetSaturated, built.vertices >= 6000);
      if (item.id === 'cup') {
        assert.ok(built.vertices < 6000, 'adaptive cup sampling should pass below the vertex cap: ' + built.vertices);
      }
      if (item.id === 'shell') {
        assert.ok(built.featureReport.cavities.enclosedCavitySamples > 0, JSON.stringify(built.featureReport.cavities));
        assert.ok(built.featureReport.cavities.interiorAgreement >= 0.95, JSON.stringify(built.featureReport.cavities));
      }
      const sliced = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resumeBlend: 'assets/application/scene.blend',
        operations: [
          { op: 'run_isolated_script', args: {
            path: 'assets/application/scripts/section.py',
            source: [
              'import bmesh',
              'obj = bpy.data.objects["Body"]',
              'bm = bmesh.new()',
              'bm.from_mesh(obj.data)',
              'geom = bm.verts[:] + bm.edges[:] + bm.faces[:]',
              'bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-5, plane_co=(0.0, 0.0, 0.0), plane_no=(1.0, 0.0, 0.0), clear_outer=True)',
              'bm.to_mesh(obj.data)',
              'bm.free()',
              'obj.data.update()',
              'result = {"faces": len(obj.data.polygons)}'
            ].join('\n')
          } },
          { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -1, 4] } },
          { op: 'render_views', args: { views: ['three-quarter'], width: 320, height: 240, output: 'assets/application/renders-section' } }
        ]
      });
      assert.equal(sliced.status, 'ok', JSON.stringify(sliced).slice(0, 800));
      const renders = receipt(sliced, 'render_views')?.renders ?? [];
      assert.equal(renders.length, 1, JSON.stringify(sliced).slice(0, 800));
      results[results.length - 1].sectionStatus = sliced.status;
      results[results.length - 1].sectionView = renders[0]?.view ?? null;
    }
    assert.ok(previousCup.vertices < 100);
    assert.ok(previousCup.lostFeatures.length > 0);
    const report = {
      schema: 'nyaninja/thin-cup-feature-benchmark/v1',
      visualQuality: 'not_run',
      previousCup,
      cases: results
    };
    const artifactDir = process.env.NYANINJA_THIN_CUP_DIR;
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await writeFile(path.join(artifactDir, 'metrics.json'), JSON.stringify(report, null, 2));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
