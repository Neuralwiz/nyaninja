import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectGeometryAlgorithms } from '../src/core/creative-construction-method.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import {
  measureAssemblyTransitions,
  proposeStructuralCorrections,
  verifyStructuralRequirements
} from '../src/core/creative-structural-verification.mjs';
import {
  createConstructionMethodLibrary,
  createConstructionMethodRecord,
  ingestVerifiedConstructionCases,
  situationFromMeasurement
} from '../src/core/construction-method-memory.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const BODY = 'Build a body with two arms. All parts must stay connected.';
const KEEL = 'Build a swollen keel with two lateral lobes. All parts must stay connected.';
const ARTIFACTS = '/opt/cursor/artifacts/anatomical-transition';
const ENV = 'a'.repeat(64);

function memory() {
  const rows = [];
  return {
    async remember(record) { rows.push({ ...record, status: 'active' }); return record; },
    async list() { return rows; }
  };
}

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-transition-'));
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

async function observe(runner, operations) {
  const ran = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations
  });
  assert.equal(ran.status, 'ok', JSON.stringify(ran).slice(0, 800));
  const measure = receipt(ran, 'measure_geometry');
  const inspect = receipt(ran, 'inspect');
  return { measure, observation: { ...inspect, geometryMeasurements: measure } };
}

async function saveViews(workspace, prefix) {
  await mkdir(ARTIFACTS, { recursive: true });
  for (const view of ['front', 'side', 'three-quarter', 'closeup', 'wireframe']) {
    await copyFile(
      path.join(workspace, 'assets/application/renders', view + '.png'),
      path.join(ARTIFACTS, prefix + '-' + view + '.png')
    );
  }
}

test('a connected fused assembly can still fail anatomical transition measurement', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner, workspace) => {
    const before = await observe(runner, [
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Body', location: [0, 0, 0.45], scale: [0.28, 0.22, 0.24], semanticId: 'body' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'ArmA', location: [0.62, 0, 0.45], scale: [0.08, 0.08, 0.22], semanticId: 'arm' } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'ArmB', location: [-0.62, 0, 0.45], scale: [0.08, 0.08, 0.22], semanticId: 'arm' } },
      { op: 'measure_geometry', args: {} },
      { op: 'inspect', args: {} },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
    ]);
    const failed = verifyStructuralRequirements({ requirements: BODY, observation: before.observation });
    const fuse = proposeStructuralCorrections({
      verification: failed,
      observation: before.observation,
      algorithms: selectGeometryAlgorithms({ requirements: BODY, blenderAvailable: true }).parts
    });
    const fused = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        ...fuse.operations,
        { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.4, 1.4], lookAt: [0, 0, 0.45] } },
        { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.2, -1.6, 2.2], energy: 900 } },
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } },
        { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
      ]
    });
    assert.equal(fused.status, 'ok', JSON.stringify(fused).slice(0, 1200));
    await saveViews(workspace, 'fused-body');
    const measure = receipt(fused, 'measure_geometry');
    const inspect = receipt(fused, 'inspect');
    const observation = { ...inspect, geometryMeasurements: measure };
    const connected = verifyStructuralRequirements({ requirements: BODY, observation });
    assert.equal(measure.connected.connected, true);
    assert.equal(connected.status, 'passed', JSON.stringify(connected.unsatisfied));
    const transitions = measureAssemblyTransitions(observation);
    assert.equal(transitions.status, 'measured', JSON.stringify(transitions));
    assert.equal(transitions.hardTransitions.length > 0, true, JSON.stringify(transitions));
    assert.equal(transitions.hardTransitions.every(item => item.neckRatio < 0.75), true);
    const repair = proposeStructuralCorrections({
      verification: connected,
      observation,
      algorithms: selectGeometryAlgorithms({ requirements: BODY, blenderAvailable: true }).parts
    });
    assert.equal(repair.operations.some(item => item.op === 'add_sdf_mesh'), true, JSON.stringify(repair));
    assert.equal(repair.method, 'sdf_smooth_transition');
    const repaired = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        ...repair.operations,
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'analyze_topology', args: { name: 'Assembly' } },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(repaired.status, 'ok', JSON.stringify(repaired).slice(0, 1200));
    await saveViews(workspace, 'repaired-body');
    const afterMeasure = receipt(repaired, 'measure_geometry');
    const afterInspect = receipt(repaired, 'inspect');
    const after = measureAssemblyTransitions({ ...afterInspect, geometryMeasurements: afterMeasure });
    assert.equal(after.hardTransitions.length, 0, JSON.stringify(after));
    assert.equal(after.minNeckRatio > transitions.minNeckRatio, true, JSON.stringify({ before: transitions, after }));
    assert.equal(receipt(repaired, 'analyze_topology').components, 1);
    const assembly = afterInspect.objects.find(item => item.name === 'Assembly');
    assert.equal(assembly.fusedParts.every(item => item.present === true), true);
    await writeFile(path.join(ARTIFACTS, 'body-measurements.json'), JSON.stringify({
      fused: transitions,
      repaired: after,
      verticesBefore: transitions.vertices,
      verticesAfter: after.vertices
    }, null, 2));
  });
});

test('verified smooth transitions feed a fresh brief and transfer to a different form', { skip: !blenderAvailable }, async () => {
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'transition' });
  const cases = [
    { caseId: 'body-arms', object: 'Assembly', situation: situationFromMeasurement({ object: 'Assembly', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 2400 } },
    { caseId: 'keel-lobes', object: 'KeelAssembly', situation: situationFromMeasurement({ object: 'KeelAssembly', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 2500 } }
  ];
  await library.remember(createConstructionMethodRecord({
    methodId: 'sdf_smooth_transition',
    technique: 'change_method',
    environmentDigest: ENV,
    verifiedCases: cases,
    quality: { coveragePercent: 100, preserved: true }
  }));
  const fresh = selectGeometryAlgorithms({
    requirements: KEEL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest: ENV
  });
  assert.equal(fresh.parts.every(part => part.operation === 'add_sdf_mesh'), true);
  assert.equal(fresh.parts.every(part => part.reason === 'VERIFIED_SMOOTH_TRANSITION_METHOD'), true);
  const baseline = compileConstructionOperations({
    requirements: KEEL,
    structure: deriveCreativeGeometryStructure(KEEL),
    algorithms: selectGeometryAlgorithms({ requirements: KEEL, blenderAvailable: true }).parts
  });
  const fed = compileConstructionOperations({
    requirements: KEEL,
    structure: deriveCreativeGeometryStructure(KEEL),
    algorithms: fresh.parts
  });
  assert.equal(baseline.operations.some(item => item.op === 'add_sdf_mesh'), false);
  assert.equal(fed.operations.some(item => item.op === 'add_sdf_mesh'), true);
  assert.equal(fed.recipeUsed, false);

  await withRunner(async (runner, workspace) => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...fed.operations.filter(item => !['export_glb', 'add_armature', 'bind_mesh'].includes(item.op)),
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 1200));
    await saveViews(workspace, 'feedforward-keel');
    const measure = receipt(built, 'measure_geometry');
    const inspect = receipt(built, 'inspect');
    const transitions = measureAssemblyTransitions({ ...inspect, geometryMeasurements: measure });
    assert.equal(measure.connected.connected, true, JSON.stringify(measure.connected));
    assert.equal(transitions.hardTransitions.length, 0, JSON.stringify(transitions));
    assert.equal(transitions.pairs.filter(item => item.a === 'keel' || item.b === 'keel').every(item => item.neckRatio >= 0.75 && item.neckRatio <= 1.35), true, JSON.stringify(transitions));
    const assembly = inspect.objects.find(item => item.name === 'Assembly');
    assert.equal(assembly.fusedParts.filter(item => item.present === true).length >= 3, true);
    await writeFile(path.join(ARTIFACTS, 'keel-measurements.json'), JSON.stringify(transitions, null, 2));
  });

  const ingested = await ingestVerifiedConstructionCases(library, [], { environmentDigest: ENV });
  assert.equal(typeof ingested.stored, 'number');
});
