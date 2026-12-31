import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import { partSituationsFromMeasuredObservation, selectCreativeConstructionMethod, selectGeometryAlgorithms } from '../src/core/creative-construction-method.mjs';
import { proposeStructuralCorrections, verifyStructuralRequirements, compareStructuralRevisions } from '../src/core/creative-structural-verification.mjs';
import {
  assessConstructionMethodReuse,
  createConstructionMethodLibrary,
  createConstructionMethodRecord,
  situationFromMeasurement
} from '../src/core/construction-method-memory.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const BODY = 'Build a body with two arms. All parts must stay connected.';
const HULL = 'Build a low hull with three stilts. All parts must stay connected.';
const ARTIFACTS = '/opt/cursor/artifacts/structural-fuse';

function memory() {
  const rows = [];
  return {
    async remember(record) { rows.push({ ...record, status: 'active' }); return record; },
    async list() { return rows; }
  };
}

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-fuse-'));
  try {
    return await fn(createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    }), workspace);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

function receipt(ran, op) {
  return ran.result?.receipts?.findLast(item => item.op === op)?.output ?? null;
}

async function observeAssembly(runner, operations) {
  const ran = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: [
      ...operations,
      { op: 'measure_geometry', args: {} },
      { op: 'inspect', args: {} }
    ]
  });
  assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 800));
  const measure = receipt(ran, 'measure_geometry');
  const inspect = receipt(ran, 'inspect');
  return { ran, observation: { ...inspect, geometryMeasurements: measure }, measure };
}

test('must stay connected is a structural constraint even without the all-parts phrase', () => {
  const parsed = deriveStructuralRequirements('Build a core and two arms that must stay connected.');
  assert.equal(parsed.constraints.some(item => item.kind === 'connected'), true);
});

test('assembly connectivity failure currently needs a measured fused repair, not an empty proposal', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      { name: 'Body', type: 'MESH', semanticId: 'body', vertices: 80, meshIdentity: 'a'.repeat(64), worldBounds: { min: [-0.28, -0.22, 0.21], max: [0.28, 0.22, 0.69], size: [0.56, 0.44, 0.48] } },
      { name: 'ArmA', type: 'MESH', semanticId: 'arm', vertices: 40, meshIdentity: 'b'.repeat(64), worldBounds: { min: [0.54, -0.08, 0.23], max: [0.7, 0.08, 0.67], size: [0.16, 0.16, 0.44] } },
      { name: 'ArmB', type: 'MESH', semanticId: 'arm', vertices: 40, meshIdentity: 'c'.repeat(64), worldBounds: { min: [-0.7, -0.08, 0.23], max: [-0.54, 0.08, 0.67], size: [0.16, 0.16, 0.44] } }
    ],
    geometryMeasurements: {
      connected: { status: 'measured', connected: false, gaps: [{ a: 'Body', b: 'ArmA', distance: 0.26 }] },
      pairs: []
    }
  };
  const verification = verifyStructuralRequirements({ requirements: BODY, observation });
  assert.equal(verification.status, 'failed');
  const repair = proposeStructuralCorrections({
    verification,
    observation,
    algorithms: selectGeometryAlgorithms({ requirements: BODY, blenderAvailable: true }).parts
  });
  assert.equal(repair.operations.some(item => item.op === 'add_sdf_mesh'), true);
  assert.equal(repair.operations.find(item => item.op === 'add_sdf_mesh')?.args?.smoothK > 0, true);
  assert.equal(repair.grantsPermission, false);
});

test('verified fused repairs feed forward into later base construction and transfer to a different brief', async () => {
  const environmentDigest = 'e'.repeat(64);
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'p-fuse' });
  const first = createConstructionMethodRecord({
    methodId: 'sdf_fuse_disconnected',
    technique: 'change_method',
    environmentDigest,
    verifiedCases: [
      {
        caseId: 'body-arms',
        object: 'Body',
        situation: situationFromMeasurement({ object: 'Body', disconnected: true, lostFeatures: [], coveragePercent: 100 }),
        quality: { coveragePercent: 100, preserved: true },
        cost: { vertices: 1800, elapsedMs: 900 }
      },
      {
        caseId: 'hull-stilts',
        object: 'Hull',
        situation: situationFromMeasurement({ object: 'Hull', disconnected: true, lostFeatures: [], coveragePercent: 100 }),
        quality: { coveragePercent: 100, preserved: true },
        cost: { vertices: 2100, elapsedMs: 1100 }
      }
    ],
    quality: { coveragePercent: 100, preserved: true },
    cost: { vertices: 2100, elapsedMs: 1100 }
  });
  await library.remember(first);
  const reuse = library.assess(first.identity, {
    situation: situationFromMeasurement({ object: 'Canopy', disconnected: true }),
    environmentDigest
  });
  assert.equal(reuse.reusable, true);
  const measured = {
    hull: situationFromMeasurement({ object: 'hull', disconnected: true }),
    stilt: situationFromMeasurement({ object: 'stilt', disconnected: true })
  };
  const cold = selectGeometryAlgorithms({ requirements: HULL, blenderAvailable: true });
  const unmeasured = selectGeometryAlgorithms({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest
  });
  const warmed = selectGeometryAlgorithms({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest,
    partSituations: measured
  });
  assert.equal(cold.parts.every(part => part.operation !== 'add_sdf_mesh'), true);
  assert.equal(unmeasured.parts.every(part => part.operation !== 'add_sdf_mesh'), true);
  assert.equal(warmed.parts.every(part => part.operation === 'add_sdf_mesh'), true);
  const unmeasuredMethod = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest
  });
  assert.equal(unmeasuredMethod.reusedMethod, null);
  const method = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest,
    partSituations: measured
  });
  assert.equal(method.geometryAlgorithms.parts.every(part => part.operation === 'add_sdf_mesh'), true);
  assert.equal(method.reusedMethod?.identity, first.identity);
  assert.equal(method.composition.grantsPermission, false);
  const stale = selectGeometryAlgorithms({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest: 'f'.repeat(64),
    partSituations: measured
  });
  assert.equal(stale.parts.every(part => part.operation !== 'add_sdf_mesh'), true);
});

test('Blender fuses a disconnected primitive assembly and reuses the method on a different form', { skip: !blenderAvailable }, async () => {
  await mkdir(ARTIFACTS, { recursive: true });
  await withRunner(async (runner, workspace) => {
    const before = await observeAssembly(runner, [
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Body', location: [0, 0, 0.45], scale: [0.28, 0.22, 0.24], semanticId: 'body' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'ArmA', location: [0.62, 0, 0.45], scale: [0.08, 0.08, 0.22], semanticId: 'arm' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'ArmB', location: [-0.62, 0, 0.45], scale: [0.08, 0.08, 0.22], semanticId: 'arm' } },
      { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.4, 1.4], lookAt: [0, 0, 0.45] } },
      { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.2, -1.6, 2.2], energy: 900 } },
      { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
    ]);
    assert.equal(before.measure.connected.connected, false);
    for (const view of ['front', 'side', 'three-quarter', 'closeup', 'wireframe']) {
      await copyFile(path.join(workspace, 'assets/application/renders', view + '.png'), path.join(ARTIFACTS, 'before-body-' + view + '.png'));
    }
    const failed = verifyStructuralRequirements({ requirements: BODY, observation: before.observation });
    assert.equal(failed.status, 'failed');
    const repair = proposeStructuralCorrections({
      verification: failed,
      observation: before.observation,
      algorithms: selectGeometryAlgorithms({ requirements: BODY, blenderAvailable: true }).parts
    });
    assert.equal(repair.operations.some(item => item.op === 'add_sdf_mesh'), true);
    const repaired = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        ...repair.operations,
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'analyze_topology', args: { name: 'Assembly' } },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(repaired.status, 'ok', JSON.stringify(repaired).slice(0, 1200));
    const afterMeasure = receipt(repaired, 'measure_geometry');
    const afterInspect = receipt(repaired, 'inspect');
    const afterObs = { ...afterInspect, geometryMeasurements: afterMeasure };
    const passed = verifyStructuralRequirements({ requirements: BODY, observation: afterObs });
    const topology = receipt(repaired, 'analyze_topology');
    assert.equal(afterMeasure.connected.connected, true, JSON.stringify(afterMeasure.connected));
    assert.equal(topology.components, 1);
    assert.equal(passed.status, 'passed', JSON.stringify({ unsatisfied: passed.unsatisfied, missing: passed.missing, bindings: passed.bindings }));
    const revision = compareStructuralRevisions({
      before: failed,
      after: passed,
      beforeObservation: before.observation,
      afterObservation: afterObs
    });
    assert.equal(revision.improved, true, JSON.stringify(revision));
    const afterRenders = receipt(repaired, 'render_views');
    for (const item of afterRenders.renders) {
      await copyFile(path.join(workspace, item.path), path.join(ARTIFACTS, 'after-body-' + item.view + '.png'));
    }
  });

  await withRunner(async (runner, workspace) => {
    const before = await observeAssembly(runner, [
      { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [0, 0, 0.42], scale: [0.42, 0.22, 0.1], semanticId: 'hull' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltA', location: [-0.28, 0.12, 0.12], scale: [0.04, 0.04, 0.1], semanticId: 'stilt' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltB', location: [0.28, 0.12, 0.12], scale: [0.04, 0.04, 0.1], semanticId: 'stilt' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltC', location: [0, -0.16, 0.12], scale: [0.04, 0.04, 0.1], semanticId: 'stilt' } },
      { op: 'add_camera', args: { name: 'Camera', location: [2.2, -2.2, 1.3], lookAt: [0, 0, 0.22] } },
      { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.0, -1.4, 2.0], energy: 900 } },
      { op: 'render_views', args: { views: ['front', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
    ]);
    assert.equal(before.measure.connected.connected, false);
    for (const view of ['front', 'three-quarter', 'closeup', 'wireframe']) {
      await copyFile(path.join(workspace, 'assets/application/renders', view + '.png'), path.join(ARTIFACTS, 'before-hull-' + view + '.png'));
    }
    const failed = verifyStructuralRequirements({ requirements: HULL, observation: before.observation });
    const repair = proposeStructuralCorrections({
      verification: failed,
      observation: before.observation,
      algorithms: selectGeometryAlgorithms({
        requirements: HULL,
        blenderAvailable: true,
        constructionMethods: [createConstructionMethodRecord({
          methodId: 'sdf_fuse_disconnected',
          technique: 'change_method',
          environmentDigest: 'e'.repeat(64),
          verifiedCases: [
            { caseId: 'body-arms', object: 'Body', situation: situationFromMeasurement({ object: 'Body', disconnected: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1800 } },
            { caseId: 'other-arms', object: 'Core', situation: situationFromMeasurement({ object: 'Core', disconnected: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1900 } }
          ],
          quality: { coveragePercent: 100, preserved: true }
        })],
        environmentDigest: 'e'.repeat(64),
        partSituations: partSituationsFromMeasuredObservation(HULL, before.observation)
      }).parts
    });
    assert.equal(repair.operations.some(item => item.op === 'add_sdf_mesh'), true);
    const repaired = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        ...repair.operations,
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'analyze_topology', args: { name: 'Assembly' } },
        { op: 'render_views', args: { views: ['front', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(repaired.status, 'ok', JSON.stringify(repaired).slice(0, 1200));
    const afterMeasure = receipt(repaired, 'measure_geometry');
    const afterInspect = receipt(repaired, 'inspect');
    const verified = verifyStructuralRequirements({
      requirements: HULL,
      observation: { ...afterInspect, geometryMeasurements: afterMeasure }
    });
    assert.equal(afterMeasure.connected.connected, true, JSON.stringify(afterMeasure.connected));
    assert.equal(receipt(repaired, 'analyze_topology').components, 1);
    assert.equal(verified.unsatisfied.some(item => item.kind === 'connected'), false, JSON.stringify(verified.unsatisfied));
    assert.equal(verified.missing.length, 0, JSON.stringify(verified.bindings));
    for (const view of ['front', 'three-quarter', 'closeup', 'wireframe']) {
      await copyFile(path.join(workspace, 'assets/application/renders', view + '.png'), path.join(ARTIFACTS, 'after-hull-' + view + '.png'));
    }
  });
});
