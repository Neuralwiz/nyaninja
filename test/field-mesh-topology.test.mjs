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

test('SDF meshing retries nearby resolutions until a thin or organic surface is closed', { skip: !blenderAvailable }, async () => {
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

test('thin two-torus lattice stays a closed two-component manifold at resolution 24', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-lattice-mesh-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Lattice', resolution: 24, smoothK: 0, primitives: [
          { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.42, minorRadius: 0.035 },
          { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.22, minorRadius: 0.03 }
        ] } },
        { op: 'analyze_topology', args: { name: 'Lattice' } }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 500));
    const mesh = ran.result.receipts.find(item => item.op === 'add_sdf_mesh')?.output;
    const topo = ran.result.receipts.find(item => item.op === 'analyze_topology')?.output;
    assert.equal(topo.nonManifoldEdges, 0, JSON.stringify({ mesh, topo }));
    assert.equal(topo.closed, true, JSON.stringify(topo));
    assert.equal(topo.boundaryEdges, 0);
    assert.equal(topo.components, 2);
    assert.equal(mesh.closed, true);
    assert.equal(mesh.components, 2);
    assert.equal(mesh.nonManifoldEdges, 0);
    assert.equal(mesh.mesher, 'manifold_surface_nets');
    assert.equal(Array.isArray(mesh.candidates) && mesh.candidates.length >= 1, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
