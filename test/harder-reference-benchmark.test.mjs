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

const cases = [
  {
    id: 'thin_wall',
    expectedComponents: 2,
    primitives: [
      { kind: 'sphere', center: [0, 0, 0.4], radius: 0.36 },
      { kind: 'sphere', center: [0, 0, 0.4], radius: 0.33, mode: 'subtract' }
    ]
  },
  {
    id: 'oblique_join',
    expectedComponents: 1,
    primitives: [
      { kind: 'cylinder', start: [-0.35, 0, 0.25], end: [0.35, 0, 0.25], radius: 0.08 },
      { kind: 'cylinder', start: [0, -0.28, 0.08], end: [0.12, 0.28, 0.48], radius: 0.06 }
    ]
  },
  {
    id: 'sharp_transition',
    expectedComponents: 1,
    primitives: [
      { kind: 'box', center: [0, 0, 0.22], halfExtents: [0.28, 0.28, 0.18] },
      { kind: 'sphere', center: [0, 0, 0.48], radius: 0.2 }
    ]
  },
  {
    id: 'overlapping_surfaces',
    expectedComponents: 1,
    primitives: [
      { kind: 'sphere', center: [-0.12, 0, 0.35], radius: 0.28 },
      { kind: 'sphere', center: [0.12, 0, 0.35], radius: 0.28 }
    ]
  },
  {
    id: 'detail_scales',
    expectedComponents: 1,
    primitives: [
      { kind: 'sphere', center: [0, 0, 0.45], radius: 0.42 },
      { kind: 'torus', center: [0.38, 0, 0.45], majorRadius: 0.07, minorRadius: 0.018 }
    ]
  }
];

function judge(item, built, topo) {
  const reasons = [];
  if (built?.closed !== true || topo?.closed !== true) reasons.push('not_closed');
  if ((built?.nonManifoldEdges ?? 1) !== 0 || (topo?.nonManifoldEdges ?? 1) !== 0) reasons.push('non_manifold');
  if ((topo?.boundaryEdges ?? 1) !== 0) reasons.push('boundary_edges');
  if (built?.components !== item.expectedComponents || topo?.components !== item.expectedComponents) reasons.push('component_count');
  if (!(built?.deviation?.p95 < 0.02)) reasons.push('deviation_p95');
  if ((built?.missedPrimitives ?? ['missing']).length) reasons.push('missed_primitives');
  return { passed: reasons.length === 0, reasons };
}

test('harder reference cases report measured pass or fail without hiding defects', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-harder-reference-'));
  const results = [];
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    for (const item of cases) {
      const started = Date.now();
      const ran = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resetScene: true,
        operations: [
          { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24, smoothK: 0, primitives: item.primitives } },
          { op: 'analyze_topology', args: { name: 'Body' } }
        ]
      });
      const built = ran.result?.receipts?.find(receipt => receipt.op === 'add_sdf_mesh')?.output ?? null;
      const topo = ran.result?.receipts?.find(receipt => receipt.op === 'analyze_topology')?.output ?? null;
      const verdict = ran.status === 'ok' ? judge(item, built, topo) : { passed: false, reasons: [ran.reason ?? 'build_failed'] };
      results.push({
        id: item.id,
        status: verdict.passed ? 'passed' : 'failed',
        reasons: verdict.reasons,
        closed: built?.closed ?? null,
        components: built?.components ?? null,
        expectedComponents: item.expectedComponents,
        nonManifoldEdges: built?.nonManifoldEdges ?? null,
        boundaryEdges: topo?.boundaryEdges ?? null,
        vertices: built?.vertices ?? null,
        deviationP95: built?.deviation?.p95 ?? null,
        missedPrimitives: built?.missedPrimitives ?? null,
        meshingResolution: built?.meshingResolution ?? null,
        meshingElapsedMs: built?.meshingElapsedMs ?? null,
        peakMemoryBytes: built?.peakMemoryBytes ?? null,
        elapsedMs: Date.now() - started
      });
    }
    const report = {
      schema: 'nyaninja/harder-reference-benchmark/v1',
      visualQuality: 'not_run',
      cases: results,
      failed: results.filter(item => item.status === 'failed').map(item => item.id)
    };
    const artifactDir = process.env.NYANINJA_HARDER_BENCHMARK_DIR;
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await writeFile(path.join(artifactDir, 'metrics.json'), JSON.stringify(report, null, 2));
    }
    assert.equal(results.length, 5);
    for (const item of results) {
      assert.equal(item.status, 'passed', JSON.stringify(item));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
