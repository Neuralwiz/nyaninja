import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('SDF meshing closes thin and organic surfaces', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-field-mesh-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'ThinRing', resolution: 24, smoothK: 0, primitives: [
          { kind: 'torus', center: [0, 0, 0.4], majorRadius: 0.45, minorRadius: 0.04 }
        ] } },
        { op: 'analyze_topology', args: { name: 'ThinRing' } },
        { op: 'add_sdf_mesh', args: { name: 'Organic', resolution: 40, smoothK: 0, primitives: [
          { kind: 'ellipsoid', center: [0, 2, 0.5], radii: [0.4, 0.3, 0.25] },
          { kind: 'polyline', points: [[0.2, 2, 0.5], [0.6, 2.2, 0.7], [0.8, 2.1, 1.0]], radii: [0.12, 0.09, 0.06] }
        ] } },
        { op: 'analyze_topology', args: { name: 'Organic' } }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 500));
    const ring = ran.result.receipts.find(item => item.op === 'add_sdf_mesh' && item.output?.name === 'ThinRing')?.output;
    const organic = ran.result.receipts.find(item => item.op === 'add_sdf_mesh' && item.output?.name === 'Organic')?.output;
    const ringTopo = ran.result.receipts.find(item => item.op === 'analyze_topology' && item.output?.name === 'ThinRing')?.output;
    const organicTopo = ran.result.receipts.find(item => item.op === 'analyze_topology' && item.output?.name === 'Organic')?.output;
    assert.equal(ring.closed, true, JSON.stringify(ring));
    assert.equal(organic.closed, true, JSON.stringify(organic));
    assert.equal(Number.isInteger(ring.meshingResolution), true);
    assert.equal(Number.isInteger(organic.meshingResolution), true);
    assert.equal(ringTopo.closed, true);
    assert.equal(organicTopo.closed, true);
    assert.equal(ringTopo.nonManifoldEdges, 0);
    assert.equal(organicTopo.nonManifoldEdges, 0);
    await writeFile(path.join(workspace, 'mesh-benchmark.json'), JSON.stringify({ ring, organic, ringTopo, organicTopo }, null, 2));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('adaptive SDF meshing refines locally within budget and rejects degenerate fields', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-adaptive-mesh-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const lattice = [
      { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.42, minorRadius: 0.035 },
      { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.22, minorRadius: 0.03 }
    ];
    const source = [
      'import math',
      'def field(p):',
      '    d = numpy.linalg.norm(p, axis=1) - 0.5',
      '    w = numpy.clip((p[:, 2] - 0.3) / 0.1, 0, 1)',
      '    return d + w * 0.02 * numpy.sin(p[:, 0] * 60) * numpy.sin(p[:, 1] * 60)',
      'base = geom.build_field_mesh("Base", field, (-0.6, -0.6, -0.6), (0.6, 0.6, 0.6), 24, tolerance=0, vectorized=True)',
      'fine = geom.build_field_mesh("Fine", field, (-0.6, -0.6, -0.6), (0.6, 0.6, 0.6), 24, tolerance=0.002, max_vertices=5000, vectorized=True)',
      'added = [v.co.z for v in fine.data.vertices[len(base.data.vertices):]]',
      'errors = []',
      'for value in (float("nan"), 1.0):',
      '    try:',
      '        geom.build_field_mesh("Bad", lambda p: value, (0, 0, 0), (1, 1, 1), 8)',
      '    except Exception as error:',
      '        errors.append(str(error))',
      'result = {"base": geom.field_mesh_report(base)["deviation"]["p95"], "fine": geom.field_mesh_report(fine)["deviation"]["p95"],',
      '  "fineVertices": len(fine.data.vertices), "local": sum(1 for z in added if z > 0.2) / max(1, len(added)),',
      '  "closed": geom.analyze_topology(fine)["closed"], "errors": errors}'
    ].join('\n');
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Lattice', resolution: 24, smoothK: 0, primitives: lattice } },
        { op: 'analyze_topology', args: { name: 'Lattice' } },
        { op: 'add_sdf_mesh', args: { name: 'Budget', resolution: 48, smoothK: 0, maxVertices: 800, primitives: [{ kind: 'sphere', center: [3, 0, 0], radius: 0.5 }] } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/adaptive.py', source } }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 800));
    const out = (op, name) => ran.result.receipts.find(item => item.op === op && (!name || item.output?.name === name))?.output;
    const built = out('add_sdf_mesh', 'Lattice');
    const topo = out('analyze_topology', 'Lattice');
    assert.equal(built.closed, true);
    assert.equal(built.components, 2);
    assert.deepEqual(built.missedPrimitives, []);
    assert.ok(built.deviation.p95 < 0.005, JSON.stringify(built));
    assert.equal(topo.normalsOutward, true);
    assert.equal(topo.inconsistentNormalEdges, 0);
    assert.ok(out('add_sdf_mesh', 'Budget').vertices <= 800);
    const script = out('run_isolated_script').result;
    assert.equal(script.closed, true);
    assert.ok(script.fine < script.base * 0.6, JSON.stringify(script));
    assert.ok(script.fineVertices <= 5000);
    assert.ok(script.local > 0.8, JSON.stringify(script));
    assert.deepEqual(script.errors, ['BLENDER_SDF_INVALID', 'BLENDER_SDF_EMPTY']);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
