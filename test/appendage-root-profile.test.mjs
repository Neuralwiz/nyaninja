import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';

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

async function measureCases() {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-root-profile-'));
  const scriptPath = path.join(workspace, 'measure.py');
  const resultPath = path.join(workspace, 'result.json');
  await writeFile(scriptPath, `
import json
import sys
sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'src/core'))})
import bpy
import bmesh
import blender_geom_lib as geom

body = {
    "kind": "sweep",
    "name": "body",
    "points": [[0, 0, 0.22], [0, 0, 0.36], [0, 0, 0.5], [0, 0, 0.62]],
    "radii": [0.12, 0.16, 0.15, 0.1],
    "mode": "union",
    "smoothK": 0.04,
}
flared_arm = {
    "kind": "sweep",
    "name": "armA",
    "points": [[0.05, 0, 0.4], [0.16, 0, 0.41], [0.3, 0, 0.42], [0.46, 0, 0.42]],
    "radii": [0.105, 0.078, 0.055, 0.028],
    "mode": "union",
    "smoothK": 0.05,
}
uniform_arm = {
    "kind": "sweep",
    "name": "armA",
    "points": [[0.14, 0, 0.4], [0.26, 0, 0.41], [0.38, 0, 0.42], [0.5, 0, 0.42]],
    "radii": [0.055, 0.052, 0.048, 0.026],
    "mode": "union",
    "smoothK": 0.03,
}
pinched = [
    body,
    {"kind": "capsule", "start": [0.12, 0, 0.4], "end": [0.2, 0, 0.41], "radius": 0.028, "mode": "union", "smoothK": 0.01},
    {
        "kind": "sweep",
        "name": "armA",
        "points": [[0.2, 0, 0.41], [0.32, 0, 0.42], [0.44, 0, 0.42], [0.54, 0, 0.42]],
        "radii": [0.055, 0.052, 0.046, 0.024],
        "mode": "union",
        "smoothK": 0.02,
    },
]

flared = geom.build_sdf_mesh("Flared", [body, flared_arm], resolution=24, smooth_k=0.05)
uniform = geom.build_sdf_mesh("Uniform", [body, uniform_arm], resolution=24, smooth_k=0.03)
pinch = geom.build_sdf_mesh("Pinched", pinched, resolution=24, smooth_k=0.02)
blurred = flared.copy()
blurred.data = flared.data.copy()
bpy.context.collection.objects.link(blurred)
blurred.name = "Blurred"
blurred["nyaninjaSdfSource"] = flared["nyaninjaSdfSource"]
bm = bmesh.new()
bm.from_mesh(blurred.data)
for _ in range(14):
    bmesh.ops.smooth_vert(bm, verts=bm.verts, factor=0.65, use_axis_x=True, use_axis_y=True, use_axis_z=True)
bm.to_mesh(blurred.data)
bm.free()
blurred.data.update()

sibling = geom.build_sdf_mesh("SiblingPinch", pinched + [{
    "kind": "sweep",
    "name": "armB",
    "points": [[0.12, 0.07, 0.4], [0.2, 0.16, 0.41], [0.32, 0.24, 0.42]],
    "radii": [0.07, 0.06, 0.04],
    "mode": "union",
    "smoothK": 0.02,
}], resolution=24, smooth_k=0.02)
missing = geom.build_sdf_mesh("MissingNeck", [body, uniform_arm], resolution=24, smooth_k=0.03)
bm = bmesh.new()
bm.from_mesh(missing.data)
doomed = [vert for vert in bm.verts if 0.08 <= vert.co.x <= 0.36 and abs(vert.co.y) <= 0.09]
bmesh.ops.delete(bm, geom=doomed, context="VERTS")
bm.to_mesh(missing.data)
bm.free()
missing.data.update()

partial = geom.build_sdf_mesh("PartialRoots", [body, uniform_arm, {
    "kind": "sweep",
    "name": "armB",
    "points": [[0.12, 0.12, 0.4], [0.18, 0.28, 0.41], [0.22, 0.42, 0.42]],
    "radii": [0.07, 0.06, 0.04],
    "mode": "union",
    "smoothK": 0.02,
}], resolution=24, smooth_k=0.03)
bm = bmesh.new()
bm.from_mesh(partial.data)
doomed = [vert for vert in bm.verts if vert.co.x >= 0.16 and abs(vert.co.y) <= 0.08]
bmesh.ops.delete(bm, geom=doomed, context="VERTS")
bm.to_mesh(partial.data)
bm.free()
partial.data.update()

with open(${JSON.stringify(resultPath)}, "w") as handle:
    json.dump({
        "flared": geom.measure_appendage_roots(flared),
        "uniform": geom.measure_appendage_roots(uniform),
        "pinched": geom.measure_appendage_roots(pinch),
        "blurred": geom.measure_appendage_roots(blurred),
        "siblingPinch": geom.measure_appendage_roots(sibling),
        "missingNeck": geom.measure_appendage_roots(missing),
        "partialRoots": geom.measure_appendage_roots(partial),
    }, handle)
`);
  try {
    await runBlender(scriptPath);
    return JSON.parse(await readFile(resultPath, 'utf8'));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

function child(result) {
  return (result.children ?? []).find(item => item.name === 'armA') ?? result.children?.[0] ?? {};
}

test('root profile metric ranks a pinched join below a flared root and does not reward a blurred blob', { skip: !blenderAvailable }, async () => {
  const measured = await measureCases();
  const flared = child(measured.flared);
  const uniform = child(measured.uniform);
  const pinched = child(measured.pinched);
  const blurred = child(measured.blurred);
  assert.equal(measured.flared.status, 'measured', JSON.stringify(measured.flared));
  assert.equal(flared.flareRatio > uniform.flareRatio, true, JSON.stringify({ flared, uniform }));
  assert.equal(pinched.neckRatio < uniform.neckRatio, true, JSON.stringify({ pinched, uniform }));
  assert.equal(pinched.score < uniform.score, true, JSON.stringify({ pinched, uniform }));
  assert.equal(uniform.score < flared.score, true, JSON.stringify({ uniform, flared }));
  assert.equal(blurred.score <= flared.score, true, JSON.stringify({ blurred, flared }));
  assert.equal(uniform.junctionCurvature > flared.junctionCurvature, true, JSON.stringify({ uniform, flared }));
  assert.equal(measured.missingNeck.children[0].status, 'not_run', JSON.stringify(measured.missingNeck));
  assert.equal(measured.missingNeck.children[0].reason, 'ROOT_NECK_MISSING', JSON.stringify(measured.missingNeck));
  assert.equal(measured.missingNeck.status, 'not_run', JSON.stringify(measured.missingNeck));
  assert.equal(measured.missingNeck.minScore, null);
  assert.equal(measured.partialRoots.status, 'partial', JSON.stringify(measured.partialRoots));
  assert.equal(measured.partialRoots.measuredChildren, 1, JSON.stringify(measured.partialRoots));
  assert.equal(measured.partialRoots.totalChildren, 2, JSON.stringify(measured.partialRoots));
  assert.equal(measured.partialRoots.minScore, null);
  assert.equal(measured.partialRoots.minNeckRatio, null);
  assert.equal(measured.partialRoots.children.find(item => item.name === 'armA').status, 'not_run', JSON.stringify(measured.partialRoots));
  assert.equal(measured.partialRoots.children.find(item => item.name === 'armB').status, 'measured', JSON.stringify(measured.partialRoots));
  assert.equal(measured.siblingPinch.children.find(item => item.name === 'armA').neckRatio < measured.pinched.children.find(item => item.name === 'armA').neckRatio + 0.08, true, JSON.stringify({
    pinched: measured.pinched.children,
    siblingPinch: measured.siblingPinch.children
  }));
});

const SHOWCASE = 'A mysterious deep-sea creature: a spiral-twisted ribbed shell, a soft mantle, and six long tapering tentacles that curl in different directions. Asymmetric and alive. All parts must stay connected.';
const TRUNK = 'Build a trunk with four tapering branches. All parts must stay connected.';

function optInSwept(requirements) {
  return deriveCreativeGeometryStructure(requirements).parts.map(part => ({
    part: part.role,
    count: part.count,
    operation: 'add_sdf_mesh',
    reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
  }));
}

test('swept appendage roots keep a flare, no neck, and a continuous junction', { skip: !blenderAvailable }, async () => {
  const compiled = compileConstructionOperations({
    requirements: TRUNK,
    structure: deriveCreativeGeometryStructure(TRUNK),
    algorithms: optInSwept(TRUNK)
  });
  assert.equal(compiled.qualityPath, 'sdf_swept_skeleton');
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-root-build-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: compiled.operations
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    const roots = built.result?.receipts?.findLast(item => item.op === 'measure_geometry')?.output?.transitions?.appendageRoots;
    const branches = (roots?.children ?? []).filter(item => String(item.name ?? '').startsWith('branch') && item.status === 'measured');
    assert.equal(branches.length, 4, JSON.stringify(roots));
    const minFlare = Math.min(...branches.map(item => item.flareRatio));
    const minNeck = Math.min(...branches.map(item => item.neckRatio));
    const maxJunction = Math.max(...branches.map(item => item.junctionCurvature));
    assert.equal(minFlare >= 1.35, true, JSON.stringify({ minFlare, minNeck, maxJunction, branches }));
    assert.equal(minNeck >= 0.92, true, JSON.stringify({ minFlare, minNeck, maxJunction }));
    assert.equal(maxJunction <= 0.22, true, JSON.stringify({ minFlare, minNeck, maxJunction, branches }));
    const main = {
      branchA: { flareRatio: 1.6338, neckRatio: 1.6901, junctionCurvature: 0.1228 },
      branchB: { flareRatio: 1.5, neckRatio: 1.7178, junctionCurvature: 0.1982 },
      branchC: { flareRatio: 1.3987, neckRatio: 1.5556, junctionCurvature: 0.2027 },
      branchD: { flareRatio: 1.4468, neckRatio: 1.6342, junctionCurvature: 0.2068 }
    };
    for (const branch of branches) {
      const before = main[branch.name];
      assert.equal(branch.flareRatio >= before.flareRatio, true, JSON.stringify({ branch, before }));
      assert.equal(branch.neckRatio >= before.neckRatio, true, JSON.stringify({ branch, before }));
      assert.equal(branch.junctionCurvature <= before.junctionCurvature, true, JSON.stringify({ branch, before }));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Method Memory applies the root flare in base construction of a trunk', () => {
  const compiled = compileConstructionOperations({
    requirements: TRUNK,
    structure: deriveCreativeGeometryStructure(TRUNK),
    algorithms: optInSwept(TRUNK)
  });
  assert.equal(compiled.qualityPath, 'sdf_swept_skeleton');
  assert.equal(compiled.operations.some(item => item.op === 'add_sdf_mesh' && item.method === 'sdf_swept_skeleton'), true);
  const branches = compiled.operations.find(item => item.op === 'add_sdf_mesh').args.primitives.filter(item => item.kind === 'sweep' && item.name.startsWith('branch'));
  assert.equal(branches.length, 4);
  for (const branch of branches) {
    const shaft = branch.radii[Math.min(5, branch.radii.length - 2)];
    assert.equal(Math.max(branch.radii[0], branch.radii[1]) > shaft, true, JSON.stringify({ name: branch.name, radii: branch.radii, shaft }));
  }
  const repairIndex = compiled.operations.findIndex(item => item.op === 'refine_local');
  const buildIndex = compiled.operations.findIndex(item => item.op === 'add_sdf_mesh');
  assert.equal(buildIndex >= 0 && (repairIndex < 0 || buildIndex < repairIndex), true);
});

const SHOWCASE_MAIN = Object.freeze({
  tentacleA: { flareRatio: 1.7775, neckRatio: 1.6438, junctionCurvature: 0.1611 },
  tentacleB: { flareRatio: 1.4474, neckRatio: 1.6128, junctionCurvature: 0.2195 },
  tentacleC: { flareRatio: 1.6029, neckRatio: 1.5946, junctionCurvature: 0.1417 },
  tentacleD: { flareRatio: 1.398, neckRatio: 1.4978, junctionCurvature: 0.2498 },
  tentacleE: { flareRatio: 1.6189, neckRatio: 1.6813, junctionCurvature: 0.1645 },
  tentacleF: { flareRatio: 1.6038, neckRatio: 1.8468, junctionCurvature: 0.2007 }
});

test('showcase tentacles do not regress flare, neck, or junction curvature', { skip: !blenderAvailable }, async () => {
  const compiled = compileConstructionOperations({
    requirements: SHOWCASE,
    structure: deriveCreativeGeometryStructure(SHOWCASE),
    algorithms: optInSwept(SHOWCASE)
  });
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-showcase-roots-'));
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
    const roots = built.result?.receipts?.findLast(item => item.op === 'measure_geometry')?.output?.transitions?.appendageRoots;
    const tentacles = (roots?.children ?? []).filter(item => String(item.name ?? '').startsWith('tentacle') && item.status === 'measured');
    assert.equal(tentacles.length, 6, JSON.stringify(roots));
    for (const tentacle of tentacles) {
      const before = SHOWCASE_MAIN[tentacle.name];
      assert.equal(Boolean(before), true, tentacle.name);
      assert.equal(tentacle.flareRatio >= before.flareRatio, true, JSON.stringify({ tentacle, before }));
      assert.equal(tentacle.neckRatio >= before.neckRatio, true, JSON.stringify({ tentacle, before }));
      assert.equal(tentacle.junctionCurvature <= before.junctionCurvature, true, JSON.stringify({ tentacle, before }));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('showcase tentacles author a root flare from the parent attachment', () => {
  const compiled = compileConstructionOperations({
    requirements: SHOWCASE,
    structure: deriveCreativeGeometryStructure(SHOWCASE),
    algorithms: optInSwept(SHOWCASE)
  });
  const tentacles = compiled.operations.find(item => item.op === 'add_sdf_mesh').args.primitives.filter(item => item.kind === 'sweep' && item.name.startsWith('tentacle'));
  assert.equal(tentacles.length, 6);
  for (const tentacle of tentacles) {
    const shaft = tentacle.radii[Math.min(5, tentacle.radii.length - 2)];
    assert.equal(Math.max(tentacle.radii[0], tentacle.radii[1]) / shaft >= 1.25, true, JSON.stringify({ name: tentacle.name, radii: tentacle.radii, shaft }));
  }
});
