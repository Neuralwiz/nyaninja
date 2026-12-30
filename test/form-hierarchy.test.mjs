import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import { compareHierarchyProxy, estimateFormHierarchy } from '../src/core/form-hierarchy-proxy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

function runBlender(scriptPath) {
  return new Promise((resolve, reject) => {
    const child = spawn('blender', ['--background', '--factory-startup', '--python-exit-code', '1', '--python', scriptPath], {
      cwd: repoRoot
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => {
      if (code !== 0) reject(new Error(stderr || stdout || `blender exited ${code}`));
      else resolve(stdout);
    });
  });
}

function optInSwept(requirements) {
  return deriveCreativeGeometryStructure(requirements).parts.map(part => ({
    part: part.role,
    count: part.count,
    operation: 'add_sdf_mesh',
    reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
  }));
}

async function buildBrief(requirements) {
  const compiled = compileConstructionOperations({
    requirements,
    structure: deriveCreativeGeometryStructure(requirements),
    algorithms: optInSwept(requirements)
  });
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-hierarchy-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: compiled.operations
    }, { timeoutMs: 300000 });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    return built.result?.receipts?.findLast(item => item.op === 'measure_geometry')?.output?.transitions?.formHierarchy;
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

test('hierarchy proxy ranks a dominant primary mass without meshing', () => {
  const dominant = estimateFormHierarchy([
    { kind: 'sweep', name: 'body', points: [[0, 0, 0.2], [0, 0, 0.38], [0, 0, 0.56]], radii: [0.16, 0.16, 0.11] },
    { kind: 'sweep', name: 'armA', points: [[0.12, 0, 0.38], [0.28, 0, 0.38], [0.42, 0, 0.38]], radii: [0.035, 0.03, 0.018] }
  ]);
  const oversized = estimateFormHierarchy([
    { kind: 'sweep', name: 'body', points: [[0, 0, 0.2], [0, 0, 0.34], [0, 0, 0.48]], radii: [0.10, 0.10, 0.07] },
    { kind: 'sweep', name: 'armA', points: [[0.08, 0, 0.34], [0.42, 0, 0.34], [0.78, 0, 0.34]], radii: [0.09, 0.08, 0.05] }
  ]);
  assert.equal(dominant.status, 'measured', JSON.stringify(dominant));
  assert.equal(oversized.status, 'measured', JSON.stringify(oversized));
  assert.equal(dominant.primary, 'body', JSON.stringify(dominant));
  assert.equal(dominant.passed, true, JSON.stringify(dominant));
  assert.equal(oversized.primary === 'body', false, JSON.stringify(oversized));
  assert.equal(dominant.elapsedMs < 250, true, JSON.stringify({ elapsedMs: dominant.elapsedMs }));
});

test('form hierarchy metric ranks a dominant primary mass above an oversized appendage', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-hierarchy-metric-'));
  const scriptPath = path.join(workspace, 'measure.py');
  const resultPath = path.join(workspace, 'result.json');
  await writeFile(scriptPath, `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'src/core'))})
import blender_geom_lib as geom

def sweep(name, radius, length, z=0.4):
    return {
        "kind": "sweep",
        "name": name,
        "points": [[0, 0, z], [0, 0, z + length * 0.5], [0, 0, z + length]],
        "radii": [radius, radius, radius * 0.7],
        "mode": "union",
        "smoothK": 0.04,
    }

dominant = geom.build_sdf_mesh("Dominant", [
    sweep("body", 0.16, 0.36, 0.2),
    {"kind": "sweep", "name": "armA", "points": [[0.12, 0, 0.38], [0.28, 0, 0.38], [0.42, 0, 0.38]], "radii": [0.035, 0.03, 0.018], "mode": "union", "smoothK": 0.03},
], resolution=22, smooth_k=0.04)
oversized = geom.build_sdf_mesh("Oversized", [
    sweep("body", 0.10, 0.28, 0.2),
    {"kind": "sweep", "name": "armA", "points": [[0.08, 0, 0.34], [0.42, 0, 0.34], [0.78, 0, 0.34]], "radii": [0.09, 0.08, 0.05], "mode": "union", "smoothK": 0.03},
], resolution=22, smooth_k=0.04)
with open(${JSON.stringify(resultPath)}, "w") as handle:
    json.dump({
        "dominant": geom.measure_form_hierarchy(dominant),
        "oversized": geom.measure_form_hierarchy(oversized),
    }, handle)
`);
  try {
    await runBlender(scriptPath);
    const measured = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(measured.dominant.status, 'measured', JSON.stringify(measured.dominant));
    assert.equal(measured.oversized.status, 'measured', JSON.stringify(measured.oversized));
    assert.equal(measured.dominant.primary, 'body', JSON.stringify(measured.dominant));
    assert.equal(measured.dominant.passed, true, JSON.stringify(measured.dominant));
    assert.equal(measured.oversized.primary === 'body', false, JSON.stringify(measured.oversized));
    assert.equal(measured.dominant.secondaryVolumeRatio < measured.oversized.secondaryVolumeRatio || measured.oversized.primary !== 'body', true, JSON.stringify(measured));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

const SHOWCASE = 'A mysterious deep-sea creature: a spiral-twisted ribbed shell, a soft mantle, and six long tapering tentacles that curl in different directions. Asymmetric and alive. All parts must stay connected.';
const TRUNK = 'Build a trunk with four tapering branches. All parts must stay connected.';

test('hierarchy measurement stays available without a showcase-specific scale rule', { skip: !blenderAvailable }, async () => {
  const compiled = compileConstructionOperations({
    requirements: SHOWCASE,
    structure: deriveCreativeGeometryStructure(SHOWCASE),
    algorithms: optInSwept(SHOWCASE)
  });
  const primitives = compiled.operations.find(item => item.op === 'add_sdf_mesh').args.primitives;
  const proxy = estimateFormHierarchy(primitives);
  const hierarchy = await buildBrief(SHOWCASE);
  const agreement = compareHierarchyProxy(proxy, hierarchy);
  assert.equal(hierarchy?.status, 'measured', JSON.stringify(hierarchy));
  assert.equal(hierarchy.primary, 'mantle', JSON.stringify(hierarchy));
  assert.equal(Number.isFinite(hierarchy.secondaryVolumeRatio), true, JSON.stringify(hierarchy));
  assert.equal(Number.isFinite(hierarchy.minPrimarySilhouette), true, JSON.stringify(hierarchy));
  assert.equal(proxy.primary, 'mantle', JSON.stringify(proxy));
  assert.equal(agreement.primaryMatch, true, JSON.stringify(agreement));
  assert.equal(Math.abs(agreement.secondaryVolumeRatioDelta) < 0.2, true, JSON.stringify(agreement));
  assert.equal(proxy.elapsedMs < 250, true, JSON.stringify({ elapsedMs: proxy.elapsedMs }));
});

test('trunk hierarchy uses the same dominance measure', { skip: !blenderAvailable }, async () => {
  const hierarchy = await buildBrief(TRUNK);
  assert.equal(hierarchy?.status, 'measured', JSON.stringify(hierarchy));
  assert.equal(Number.isFinite(hierarchy.secondaryVolumeRatio), true, JSON.stringify(hierarchy));
});
