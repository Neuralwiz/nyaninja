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

function assertFeatureReport(report, label) {
  assert.equal(typeof report?.cavities?.interiorAgreement, 'number', label + ' cavities');
  assert.equal(typeof report?.thinWalls?.fieldMinThickness, 'number', label + ' thinWalls');
  assert.equal(typeof report?.sharpEdges?.preservedRatio, 'number', label + ' sharpEdges');
  assert.equal(typeof report?.smallDetails?.belowScale, 'boolean', label + ' smallDetails');
  assert.equal(Array.isArray(report?.lostFeatures), true, label + ' lostFeatures');
  assert.equal(report.visualQuality, 'not_run');
}

test('SDF receipts report preserved or lost cavities, walls, sharp edges and small details', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-features-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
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
    assertFeatureReport(cupMesh.featureReport, 'cup');
    assert.ok(cupMesh.featureReport.smallDetails.meshMeanEdge > cupMesh.featureReport.thinWalls.fieldMinThickness * 4,
      JSON.stringify(cupMesh.featureReport));
    assert.equal(cupMesh.featureReport.smallDetails.belowScale, true, JSON.stringify(cupMesh.featureReport));
    assert.ok(cupMesh.featureReport.lostFeatures.includes('small_details_below_sampling'), JSON.stringify(cupMesh.featureReport));

    const shellBuilt = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, primitives: shell } },
        { op: 'analyze_topology', args: { name: 'Body' } }
      ]
    });
    assert.equal(shellBuilt.status, 'ok', JSON.stringify(shellBuilt).slice(0, 800));
    const shellMesh = receipt(shellBuilt, 'add_sdf_mesh');
    const shellTopo = receipt(shellBuilt, 'analyze_topology');
    assert.equal(shellTopo.components, 2);
    assertFeatureReport(shellMesh.featureReport, 'shell');
    assert.ok(shellMesh.featureReport.cavities.interiorAgreement >= 0.95, JSON.stringify(shellMesh.featureReport.cavities));
    assert.equal(shellMesh.featureReport.cavities.lostCavity, false, JSON.stringify(shellMesh.featureReport.cavities));
    assert.ok(shellMesh.featureReport.cavities.enclosedCavitySamples > 0, JSON.stringify(shellMesh.featureReport.cavities));

    const filled = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 16, smoothK: 0, primitives: [
          { kind: 'sphere', center: [0, 0, 0.4], radius: 0.36 }
        ] } },
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/retag-shell.py',
          source: [
            'import json',
            'obj = bpy.data.objects["Body"]',
            'obj["nyaninjaSdfSource"] = json.dumps({',
            '  "primitives": [',
            '    {"kind": "sphere", "center": [0, 0, 0.4], "radius": 0.36, "mode": "union", "smoothK": 0},',
            '    {"kind": "sphere", "center": [0, 0, 0.4], "radius": 0.33, "mode": "subtract", "smoothK": 0}',
            '  ],',
            '  "smoothK": 0, "resolution": 16, "tolerance": None, "maxVertices": None',
            '}, sort_keys=True)',
            'result = {"retagged": True}'
          ].join('\n')
        } },
        { op: 'measure_features', args: { name: 'Body' } }
      ]
    });
    assert.equal(filled.status, 'ok', JSON.stringify(filled).slice(0, 1200));
    const lost = receipt(filled, 'measure_features');
    assertFeatureReport(lost.featureReport, 'filled-shell');
    assert.equal(lost.featureReport.cavities.lostCavity, true, JSON.stringify(lost.featureReport.cavities));
    assert.ok(lost.featureReport.lostFeatures.includes('lost_cavity'), JSON.stringify(lost.featureReport));

    const report = {
      schema: 'nyaninja/feature-preservation-report/v1',
      visualQuality: 'not_run',
      cup: cupMesh.featureReport,
      shell: shellMesh.featureReport,
      filledShell: lost.featureReport
    };
    const artifactDir = process.env.NYANINJA_FEATURE_DIR;
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await writeFile(path.join(artifactDir, 'metrics.json'), JSON.stringify(report, null, 2));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
