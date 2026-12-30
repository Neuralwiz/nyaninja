import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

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
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-form-metric-'));
  const scriptPath = path.join(workspace, 'measure.py');
  const resultPath = path.join(workspace, 'result.json');
  await writeFile(scriptPath, `
import json
import sys
sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'src/core'))})
import bpy
import bmesh
import blender_geom_lib as geom

def form_of(obj, parts):
    obj["fusedParts"] = json.dumps(parts)
    return geom.measure_form_definition(obj)

def capsule_parts(ecc=1.0):
    return [
        {"name": "body", "points": [[0.0, 0.0, 0.42]], "radii": [0.16], "size": [0.34, 0.28, 0.42]},
        {"name": "armA", "points": [[0.34, 0.0, 0.46]], "radii": [0.07], "size": [0.28, 0.12 * ecc, 0.12]},
        {"name": "armB", "points": [[-0.34, 0.0, 0.46]], "radii": [0.07], "size": [0.28, 0.12 * ecc, 0.12]},
    ]

smooth = geom.build_sdf_mesh("Smooth", [
    {"kind": "capsule", "start": [0, 0, 0.22], "end": [0, 0, 0.68], "radius": 0.14, "mode": "union", "smoothK": 0.0}
], resolution=28, smooth_k=0.0)
smooth_form = form_of(smooth, [{"name": "body", "points": [[0, 0, 0.45]], "radii": [0.14], "size": [0.28, 0.28, 0.46]}])

noisy = smooth.copy()
noisy.data = smooth.data.copy()
bpy.context.collection.objects.link(noisy)
noisy.name = "Noisy"
mesh = noisy.data
for index, vertex in enumerate(mesh.vertices):
    wobble = 0.012 if index % 2 == 0 else -0.012
    vertex.co = vertex.co + vertex.normal * wobble
mesh.update()
noisy_form = form_of(noisy, [{"name": "body", "points": [[0, 0, 0.45]], "radii": [0.14], "size": [0.28, 0.28, 0.46]}])

circular = geom.build_sdf_mesh("Circular", [
    {"kind": "ellipsoid", "center": [0, 0, 0.42], "radii": [0.18, 0.14, 0.2], "mode": "union", "smoothK": 0.04},
    {"kind": "capsule", "start": [0.12, 0, 0.44], "end": [0.42, 0, 0.46], "radius": 0.06, "mode": "union", "smoothK": 0.04},
    {"kind": "capsule", "start": [-0.12, 0, 0.44], "end": [-0.42, 0, 0.46], "radius": 0.06, "mode": "union", "smoothK": 0.04},
], resolution=28, smooth_k=0.04)
circular_form = form_of(circular, capsule_parts(1.0))

eccentric = geom.build_sdf_mesh("Eccentric", [
    {"kind": "ellipsoid", "center": [0, 0, 0.42], "radii": [0.18, 0.14, 0.2], "mode": "union", "smoothK": 0.04},
    {"kind": "sweep", "name": "armA", "points": [[0.12, 0, 0.44], [0.26, 0, 0.45], [0.42, 0, 0.46]], "radii": [0.06, 0.055, 0.04], "eccentricities": [1.55, 1.7, 1.4], "profiles": [2.2, 2.3, 2.1], "twists": [0, 0.1, 0.16], "mode": "union", "smoothK": 0.04},
    {"kind": "sweep", "name": "armB", "points": [[-0.12, 0, 0.44], [-0.26, 0, 0.45], [-0.42, 0, 0.46]], "radii": [0.06, 0.055, 0.04], "eccentricities": [1.55, 1.7, 1.4], "profiles": [2.2, 2.3, 2.1], "twists": [0, -0.1, -0.16], "mode": "union", "smoothK": 0.04},
], resolution=28, smooth_k=0.04)
eccentric_form = form_of(eccentric, capsule_parts(1.6))

blurred = circular.copy()
blurred.data = circular.data.copy()
bpy.context.collection.objects.link(blurred)
blurred.name = "Blurred"
bm = bmesh.new()
bm.from_mesh(blurred.data)
for _ in range(12):
    bmesh.ops.smooth_vert(bm, verts=bm.verts, factor=0.7, use_axis_x=True, use_axis_y=True, use_axis_z=True)
bm.to_mesh(blurred.data)
bm.free()
blurred.data.update()
blurred_form = form_of(blurred, capsule_parts(1.0))

with open(${JSON.stringify(resultPath)}, "w") as handle:
    json.dump({
        "smooth": smooth_form,
        "noisy": noisy_form,
        "circular": circular_form,
        "eccentric": eccentric_form,
        "blurred": blurred_form,
    }, handle)
`);
  try {
    await runBlender(scriptPath);
    return JSON.parse(await readFile(resultPath, 'utf8'));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

test('form metrics rank smooth, eccentric, and unblurred forms above adversarial damage', { skip: !blenderAvailable }, async () => {
  const measured = await measureCases();
  assert.equal(measured.noisy.curvatureContrast < measured.smooth.curvatureContrast, true, JSON.stringify({
    smooth: measured.smooth.curvatureContrast,
    noisy: measured.noisy.curvatureContrast
  }));
  const armScore = form => Math.min(...(form.sectionEccentricities ?? []).filter(item => item.name !== 'body').map(item => item.eccentricity));
  assert.equal(armScore(measured.eccentric) > armScore(measured.circular), true, JSON.stringify({
    circular: measured.circular.sectionEccentricities,
    eccentric: measured.eccentric.sectionEccentricities
  }));
  assert.equal(measured.eccentric.sectionFidelity > measured.circular.sectionFidelity, true, JSON.stringify({
    circularFidelity: measured.circular.sectionFidelity,
    eccentricFidelity: measured.eccentric.sectionFidelity
  }));
  assert.equal(measured.eccentric.sectionVariation > measured.circular.sectionVariation, true, JSON.stringify({
    circularVariation: measured.circular.sectionVariation,
    eccentricVariation: measured.eccentric.sectionVariation
  }));
  assert.equal(measured.blurred.curvatureContrast < measured.circular.curvatureContrast, true, JSON.stringify({
    base: measured.circular.curvatureContrast,
    blurred: measured.blurred.curvatureContrast
  }));
  assert.equal(measured.blurred.silhouetteContrast < measured.circular.silhouetteContrast, true, JSON.stringify({
    base: measured.circular.silhouetteContrast,
    blurred: measured.blurred.silhouetteContrast
  }));
});
