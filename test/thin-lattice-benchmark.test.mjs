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

const lattice = [
  { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.42, minorRadius: 0.035 },
  { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.22, minorRadius: 0.03 }
];

// Measured on the pre-manifold Surface Nets mesh at 5e388f47. Higher resolution
// left non-manifold edges: 28->80, 32->56, 36->40, 40->16, 48->16.
const previousImplementation = Object.freeze({
  closed: false,
  components: 2,
  nonManifoldEdges: 24,
  vertices: 712,
  faces: 736,
  deviationP95: 0.014076
});

test('thin two-torus lattice stays closed, manifold and within resource bounds', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-thin-lattice-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const started = Date.now();
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Lattice', resolution: 24, smoothK: 0, primitives: lattice } },
        { op: 'analyze_topology', args: { name: 'Lattice' } }
      ]
    });
    const elapsedMs = Date.now() - started;
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 800));
    const built = ran.result.receipts.find(item => item.op === 'add_sdf_mesh')?.output;
    const topo = ran.result.receipts.find(item => item.op === 'analyze_topology')?.output;
    assert.equal(built.closed, true, JSON.stringify(built));
    assert.equal(built.components, 2, JSON.stringify(built));
    assert.equal(built.nonManifoldEdges, 0, JSON.stringify(built));
    assert.equal(topo.closed, true, JSON.stringify(topo));
    assert.equal(topo.components, 2, JSON.stringify(topo));
    assert.equal(topo.nonManifoldEdges, 0, JSON.stringify(topo));
    assert.equal(topo.boundaryEdges, 0, JSON.stringify(topo));
    assert.ok(built.deviation?.p95 < 0.005, JSON.stringify(built));
    assert.ok(built.vertices <= 4000, JSON.stringify(built));
    assert.ok(built.meshingElapsedMs <= 20000, JSON.stringify(built));
    assert.ok(built.peakMemoryBytes <= 1024 * 1024 * 1024, JSON.stringify(built));
    assert.ok(elapsedMs <= 30000, String(elapsedMs));
    assert.ok(previousImplementation.nonManifoldEdges > 0);
    assert.ok(previousImplementation.deviationP95 > built.deviation.p95);

    const metrics = {
      schema: 'nyaninja/thin-lattice-benchmark/v1',
      visualQuality: 'not_run',
      previousImplementation,
      current: {
        closed: built.closed,
        components: built.components,
        nonManifoldEdges: built.nonManifoldEdges,
        vertices: built.vertices,
        faces: topo.faces,
        deviationP95: built.deviation.p95,
        meshingElapsedMs: built.meshingElapsedMs,
        peakMemoryBytes: built.peakMemoryBytes,
        elapsedMs
      }
    };
    const artifactDir = process.env.NYANINJA_LATTICE_BENCHMARK_DIR;
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await writeFile(path.join(artifactDir, 'metrics.json'), JSON.stringify(metrics, null, 2));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
