import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const holdouts = [
  { id: 'torus', primitives: [{ kind: 'torus', center: [0, 0, 0.28], majorRadius: 0.28, minorRadius: 0.08 }] },
  { id: 'capsule', primitives: [{ kind: 'capsule', start: [0, 0, 0.16], end: [0, 0, 0.52], radius: 0.12 }] },
  { id: 'cylinder', primitives: [{ kind: 'cylinder', start: [0, 0, 0.1], end: [0, 0, 0.5], radius: 0.18 }] },
  { id: 'ellipsoid', primitives: [{ kind: 'ellipsoid', center: [0, 0, 0.32], radii: [0.28, 0.18, 0.22] }] },
  { id: 'shell', primitives: [
    { kind: 'sphere', center: [0, 0, 0.4], radius: 0.36 },
    { kind: 'sphere', center: [0, 0, 0.4], radius: 0.33, mode: 'subtract' }
  ] },
  { id: 'lattice', primitives: [
    { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.42, minorRadius: 0.035 },
    { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.22, minorRadius: 0.03 }
  ] }
];

function receipt(ran, op) {
  return ran.result?.receipts?.findLast(item => item.op === op)?.output ?? null;
}

function blenderFailure(ran) {
  const stdout = String(ran.terminal?.stdout || '');
  const stderr = String(ran.terminal?.stderr || '');
  return JSON.stringify({
    status: ran.status,
    reason: ran.reason,
    diagnostic: ran.diagnostic,
    timedOut: ran.terminal?.timedOut ?? null,
    exitCode: ran.terminal?.exitCode ?? null,
    stderrTail: stderr.slice(-2000),
    stdoutTail: stdout.slice(-4000)
  });
}

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-reuse-holdout-'));
  try {
    return await fn(createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    }));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

const compareScript = [
  'import blender_geom_lib as geom',
  'obj = bpy.data.objects["Body"]',
  'identity = geom.observation_identity(obj)',
  'compared = geom.compare_observation_identity(identity, identity, require=["sourceDigest", "meshIdentity", "capabilityVersion"])',
  'missing = geom.compare_observation_identity({"sourceDigest": identity.get("sourceDigest")}, identity, require=["sourceDigest", "meshIdentity", "capabilityVersion"])',
  'impact = geom.observation_impact(obj)',
  'full = geom.measure_feature_report(obj, reuse=False)',
  'reused = geom.measure_feature_report(obj, reuse=True)',
  'full_cov = geom.measure_surface_coverage(obj, reuse=False)',
  'reused_cov = geom.measure_surface_coverage(obj, reuse=True)',
  'result = {',
  '  "identityState": compared.get("state"),',
  '  "missingState": missing.get("state"),',
  '  "fullPreserved": full.get("preserved"),',
  '  "reusedPreserved": reused.get("preserved"),',
  '  "fullLost": full.get("lostFeatures"),',
  '  "reusedLost": reused.get("lostFeatures"),',
  '  "fullPassed": full.get("surfaceAgreement", {}).get("passed"),',
  '  "reusedPassed": reused.get("surfaceAgreement", {}).get("passed"),',
  '  "fullCoverage": full_cov.get("percent"),',
  '  "reusedCoverage": reused_cov.get("percent"),',
  '  "reuse": geom.computation_reuse_stats(),',
  '  "impact": impact',
  '}'
].join('\n');

test('reuse identity uses evidence-scope same/changed/unknown and refuses missing identity', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 20, smoothK: 0, maxVertices: 6000, primitives: holdouts[0].primitives } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    const mesh = receipt(built, 'add_sdf_mesh');
    assert.equal(mesh.computationReuse.identityState, 'same', JSON.stringify(mesh.computationReuse));
    assert.deepEqual(mesh.computationReuse.requiredIdentities, ['sourceDigest', 'meshIdentity', 'capabilityVersion']);
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/compare-identity.py', source: compareScript } }]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 1200));
    const compare = receipt(ran, 'run_isolated_script')?.result;
    assert.equal(compare.identityState, 'same', JSON.stringify(compare));
    assert.equal(compare.missingState, 'unknown', JSON.stringify(compare));
  });
});

test('incremental and full verification agree on varied holdout constructions', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const rows = [];
    for (const item of holdouts) {
      const built = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resetScene: true,
        operations: [
          { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 20, smoothK: 0, maxVertices: 6000, primitives: item.primitives } },
          { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
        ]
      });
      assert.equal(built.status, 'ok', item.id + ' ' + blenderFailure(built));
      const ran = await runner.run({
        schema: 'nyaninja/blender-bridge-request/v1',
        resumeBlend: 'assets/application/scene.blend',
        operations: [{ op: 'run_isolated_script', args: { path: 'assets/application/scripts/compare-holdout.py', source: compareScript } }]
      });
      assert.equal(ran.status, 'ok', item.id + ' ' + blenderFailure(ran));
      const compare = receipt(ran, 'run_isolated_script')?.result;
      const agreed = compare.fullPreserved === compare.reusedPreserved
        && JSON.stringify(compare.fullLost) === JSON.stringify(compare.reusedLost)
        && compare.fullPassed === compare.reusedPassed
        && compare.fullCoverage === compare.reusedCoverage;
      rows.push({ id: item.id, agreed, compare });
      assert.equal(agreed, true, item.id + ' ' + JSON.stringify(compare));
    }
    const agreed = rows.filter(row => row.agreed).length;
    assert.equal(agreed, holdouts.length);
    assert.equal(agreed / rows.length, 1);
  });
});

test('a local vertex change reports a known impact region and still matches full recompute', { skip: !blenderAvailable }, async () => {
  await withRunner(async runner => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'add_sdf_mesh', args: { name: 'Body', resolution: 20, smoothK: 0, maxVertices: 6000, primitives: holdouts[3].primitives } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/local-dent.py',
          source: [
            'obj = bpy.data.objects["Body"]',
            'moved = 0',
            'for v in obj.data.vertices:',
            '    if v.co.z > 0.48:',
            '        v.co.z -= 0.02',
            '        moved += 1',
            'obj.data.update()',
            'result = {"moved": moved}'
          ].join('\n')
        } },
        { op: 'run_isolated_script', args: { path: 'assets/application/scripts/compare-local.py', source: compareScript } }
      ]
    });
    assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 1200));
    const compare = receipt(ran, 'run_isolated_script')?.result;
    assert.equal(compare.fullPreserved, compare.reusedPreserved, JSON.stringify(compare));
    assert.deepEqual(compare.fullLost, compare.reusedLost, JSON.stringify(compare));
    assert.equal(compare.impact?.state === 'local' || compare.impact?.state === 'unknown', true, JSON.stringify(compare.impact));
    if (compare.impact?.state === 'unknown') {
      assert.equal(compare.impact.fallback, 'full', JSON.stringify(compare.impact));
    } else {
      assert.ok(compare.impact.changedFaces > 0, JSON.stringify(compare.impact));
    }
  });
});
