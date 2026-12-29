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

async function runOps(operations) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-field-mesh-'));
  try {
    const runner = createLocalBlenderRunner({ workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') });
    return await runner.run({ schema: 'nyaninja/blender-bridge-request/v1', resetScene: true, operations });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

const output = (ran, op, name) => ran.result.receipts.find(item => item.op === op && item.output?.name === name)?.output;

test('SDF meshing keeps thin plates and hollow shells intact', { skip: !blenderAvailable }, async () => {
  const plate = { name: 'Plate', resolution: 24, smoothK: 0.02, primitives: [
    { kind: 'box', center: [0, 0, 0], halfExtents: [0.6, 0.4, 0.01] },
    { kind: 'sphere', center: [0, 0, 0], radius: 0.12 }
  ] };
  const ran = await runOps([
    { op: 'add_sdf_mesh', args: plate },
    { op: 'add_sdf_mesh', args: { ...plate, name: 'PlateAgain' } },
    { op: 'add_sdf_mesh', args: { name: 'Hollow', resolution: 24, smoothK: 0, primitives: [
      { kind: 'sphere', center: [0, 3, 0], radius: 0.4 },
      { kind: 'sphere', center: [0, 3, 0], radius: 0.37, mode: 'subtract' }
    ] } },
    { op: 'analyze_topology', args: { name: 'Plate' } },
    { op: 'analyze_topology', args: { name: 'Hollow' } },
    { op: 'inspect', args: {} }
  ]);
  assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 600));
  const identity = name => ran.result.observation.objects.find(item => item.name === name).meshIdentity;
  assert.equal(identity('PlateAgain'), identity('Plate'));
  const plateTopo = output(ran, 'analyze_topology', 'Plate');
  assert.equal(plateTopo.closed, true);
  assert.equal(plateTopo.components, 1);
  assert.ok(plateTopo.signedVolume > 0.023, JSON.stringify(plateTopo));
  const hollow = output(ran, 'analyze_topology', 'Hollow');
  assert.equal(hollow.closed, true);
  assert.equal(hollow.components, 2);
  const expected = (4 / 3) * Math.PI * (0.4 ** 3 - 0.37 ** 3);
  assert.ok(Math.abs(hollow.signedVolume - expected) / expected < 0.08, JSON.stringify(hollow));
});

test('edit_sdf_mesh extends one stored construction and refuses modified meshes', { skip: !blenderAvailable }, async () => {
  const base = { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0.05, primitives: [{ kind: 'sphere', center: [0, 0, 0.5], radius: 0.3 }] } };
  const edit = { op: 'edit_sdf_mesh', args: { name: 'Body', primitives: [{ kind: 'capsule', start: [0.2, 0, 0.5], end: [0.7, 0, 0.6], radius: 0.08 }] } };
  const ran = await runOps([
    base,
    { op: 'add_primitive', args: { kind: 'cube', name: 'Keeper', location: [2, 0, 0] } },
    { op: 'add_material', args: { name: 'Clay', object: 'Body', color: [0.6, 0.4, 0.3] } },
    { op: 'analyze_topology', args: { name: 'Body' } },
    edit,
    { op: 'analyze_topology', args: { name: 'Body' } },
    { op: 'inspect', args: {} }
  ]);
  assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 600));
  const edited = output(ran, 'edit_sdf_mesh', 'Body');
  assert.equal(edited.primitives, 2);
  assert.equal(edited.closed, true);
  assert.equal(edited.components, 1);
  const [before, after] = ran.result.receipts.filter(item => item.op === 'analyze_topology').map(item => item.output);
  assert.ok(after.signedVolume > before.signedVolume);
  const objects = ran.result.observation.objects;
  assert.deepEqual(objects.map(item => item.name).sort(), ['Body', 'Keeper']);
  assert.deepEqual(objects.find(item => item.name === 'Body').materials, ['Clay']);

  const refused = await runOps([base, { op: 'deform_region', args: { name: 'Body', center: [0, 0, 0.8], radius: 0.2, offset: [0, 0, 0.05] } }, edit]);
  assert.notEqual(refused.status, 'ok');
  assert.match(JSON.stringify(refused), /BLENDER_SDF_SOURCE_MODIFIED/);
});

test('clearance is measured from both surfaces', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-clearance-'));
  try {
    const runner = createLocalBlenderRunner({ workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1', resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Bracket', resolution: 28, smoothK: 0, primitives: [
          { kind: 'box', center: [0, 0, 0.3], halfExtents: [0.4, 0.15, 0.2] },
          { kind: 'cylinder', start: [0, -0.3, 0.3], end: [0, 0.3, 0.3], radius: 0.1, mode: 'subtract' }
        ] } },
        { op: 'add_primitive', args: { kind: 'cylinder', name: 'Pin', location: [0, 0, 0.3], rotation: [Math.PI / 2, 0, 0], scale: [0.085, 0.085, 0.3] } },
        { op: 'measure_geometry', args: {} }
      ]
    });
    assert.equal(ran.status, 'ok', ran.diagnostic);
    const pair = ran.result.receipts.at(-1).output.pairs.find(row => row.kind === 'non_penetration');
    assert.ok(pair.distance > 0.005 && pair.distance < 0.03, JSON.stringify(pair));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
