import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectGeometryAlgorithms } from '../src/core/creative-construction-method.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import {
  assessFormPreservation,
  compareStructuralRevisions,
  measureAssemblyTransitions,
  measureFormDefinition,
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
    const formBefore = measureFormDefinition(observation);
    assert.equal(formBefore.status, 'measured', JSON.stringify(formBefore));
    assert.equal(Number.isFinite(formBefore.silhouetteContrast), true, JSON.stringify(formBefore));
    const repair = proposeStructuralCorrections({
      verification: connected,
      observation,
      algorithms: selectGeometryAlgorithms({ requirements: BODY, blenderAvailable: true }).parts
    });
    assert.equal(repair.operations.some(item => item.op === 'add_sdf_mesh'), true, JSON.stringify(repair));
    assert.equal(repair.method, 'sdf_smooth_transition');
    const sdf = repair.operations.find(item => item.op === 'add_sdf_mesh');
    const joinBlends = sdf.args.primitives.filter(item => item.kind === 'capsule' && item.start && item.end && Math.abs(item.start[0] - item.end[0]) > 0.2);
    const partBlends = sdf.args.primitives.filter(item => !joinBlends.includes(item));
    assert.equal(joinBlends.length >= 2, true, JSON.stringify(sdf.args.primitives));
    assert.equal(new Set(joinBlends.map(item => item.smoothK)).size >= 1, true);
    assert.equal(sdf.args.smoothK <= 0.12, true, 'repair must not apply one wide global blend');
    assert.equal(joinBlends.every(item => item.smoothK <= 0.12), true, JSON.stringify(joinBlends));
    assert.equal(joinBlends.every(item => item.smoothK >= 0.04), true, JSON.stringify(joinBlends));
    assert.equal(partBlends.every(item => item.smoothK <= 0.05), true, JSON.stringify(partBlends));
    assert.equal(joinBlends.every(item => partBlends.every(part => item.smoothK > part.smoothK)), true, JSON.stringify({ joinBlends, partBlends }));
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
    const formAfter = measureFormDefinition({ ...afterInspect, geometryMeasurements: afterMeasure });
    const preservation = assessFormPreservation({ before: formBefore, after: formAfter, beforeTransitions: transitions, afterTransitions: after });
    assert.equal(after.hardTransitions.length, 0, JSON.stringify(after));
    assert.equal(after.minNeckRatio > transitions.minNeckRatio, true, JSON.stringify({ before: transitions, after }));
    assert.equal(preservation.preserved, true, JSON.stringify(preservation));
    assert.equal(formAfter.silhouetteContrast >= formBefore.silhouetteContrast * 0.62, true, JSON.stringify({ formBefore, formAfter }));
    assert.equal(receipt(repaired, 'analyze_topology').components, 1);
    const assembly = afterInspect.objects.find(item => item.name === 'Assembly');
    assert.equal(assembly.fusedParts.every(item => item.present === true), true);
    await writeFile(path.join(ARTIFACTS, 'body-measurements.json'), JSON.stringify({
      fused: transitions,
      repaired: after,
      formBefore,
      formAfter,
      preservation,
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
  const measured = {
    keel: situationFromMeasurement({ object: 'keel', hardTransition: true }),
    lobe: situationFromMeasurement({ object: 'lobe', hardTransition: true })
  };
  const unmeasured = selectGeometryAlgorithms({
    requirements: KEEL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest: ENV
  });
  assert.equal(unmeasured.parts.every(part => part.operation !== 'add_sdf_mesh'), true);
  const fresh = selectGeometryAlgorithms({
    requirements: KEEL,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest: ENV,
    partSituations: measured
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

test('a connected repair that erases form definition is refused as a regression', () => {
  const digest = value => value.repeat(64);
  const form = (silhouette, concavity, contrast) => ({
    status: 'measured',
    prominences: [
      { name: 'Body', radius: 0.38, extent: 0.56 },
      { name: 'ArmA', radius: 0.3, extent: 0.44 },
      { name: 'ArmB', radius: 0.3, extent: 0.44 }
    ],
    concavities: [
      { a: 'Body', b: 'ArmA', depth: concavity },
      { a: 'Body', b: 'ArmB', depth: concavity }
    ],
    meanConcavity: concavity,
    minConcavity: concavity,
    curvatureContrast: contrast,
    silhouetteContrast: silhouette,
    asymmetry: 0,
    asymmetric: false,
    vertices: 2400
  });
  const observation = (scene, neck, formValue) => ({
    sceneDigest: digest(scene),
    objects: [{
      name: 'Assembly',
      type: 'MESH',
      vertices: 2400,
      meshIdentity: digest('a'),
      worldBounds: { min: [-0.7, -0.22, 0.23], max: [0.7, 0.22, 0.67], size: [1.4, 0.44, 0.44] },
      fusedParts: [
        { name: 'Body', semanticId: 'body', present: true, points: [[0, 0, 0.45]], radii: [0.28], size: [0.56, 0.44, 0.48] },
        { name: 'ArmA', semanticId: 'arm', present: true, points: [[0.62, 0, 0.45]], radii: [0.22], size: [0.16, 0.16, 0.44] },
        { name: 'ArmB', semanticId: 'arm', present: true, points: [[-0.62, 0, 0.45]], radii: [0.22], size: [0.16, 0.16, 0.44] }
      ]
    }],
    geometryMeasurements: {
      connected: { status: 'measured', connected: true, gaps: [] },
      pairs: [],
      transitions: {
        status: 'measured',
        hardTransitions: neck < 0.75 ? [{ a: 'Body', b: 'ArmA', neckRatio: neck, reason: 'NECK_PINCH' }] : [],
        pairs: [{ a: 'Body', b: 'ArmA', neckRatio: neck }],
        minNeckRatio: neck,
        form: formValue
      }
    }
  });
  const beforeObs = observation('1', 0.55, form(0.18, 0.34, 0.02));
  const meltedObs = observation('2', 1.05, form(0.04, 0.08, 0.004));
  const before = verifyStructuralRequirements({ requirements: BODY, observation: beforeObs });
  const after = verifyStructuralRequirements({ requirements: BODY, observation: meltedObs });
  const refused = assessFormPreservation({
    before: measureFormDefinition(beforeObs),
    after: measureFormDefinition(meltedObs),
    beforeTransitions: measureAssemblyTransitions(beforeObs),
    afterTransitions: measureAssemblyTransitions(meltedObs)
  });
  assert.equal(refused.preserved, false, JSON.stringify(refused));
  const revision = compareStructuralRevisions({
    before,
    after,
    beforeObservation: beforeObs,
    afterObservation: meltedObs
  });
  assert.equal(revision.status, 'regressed', JSON.stringify({ before, after, revision }));
  assert.match(String(revision.reason), /FORM_DEFINITION/);
});

test('an over-smoothed join repair is refused when it erases form definition', { skip: !blenderAvailable }, async () => {
  await withRunner(async (runner, workspace) => {
    const fused = await observe(runner, [
      { op: 'add_sdf_mesh', args: {
        name: 'Assembly',
        resolution: 24,
        smoothK: 0.1,
        primitives: [
          { kind: 'ellipsoid', center: [0, 0, 0.45], radii: [0.28, 0.22, 0.24], smoothK: 0.1 },
          { kind: 'capsule', start: [0.62, 0, 0.31], end: [0.62, 0, 0.59], radius: 0.08, smoothK: 0.1 },
          { kind: 'capsule', start: [-0.62, 0, 0.31], end: [-0.62, 0, 0.59], radius: 0.08, smoothK: 0.1 },
          { kind: 'capsule', start: [0.2, 0, 0.45], end: [0.56, 0, 0.45], radius: 0.044, smoothK: 0.08 },
          { kind: 'capsule', start: [-0.2, 0, 0.45], end: [-0.56, 0, 0.45], radius: 0.044, smoothK: 0.08 }
        ]
      } },
      { op: 'run_isolated_script', args: {
        path: 'assets/application/scripts/retain-fused-assembly.py',
        inputs: {
          fusedPartsJson: JSON.stringify([
            { name: 'Body', semanticId: 'body', points: [[0, 0, 0.45]], radii: [0.28], size: [0.56, 0.44, 0.48] },
            { name: 'ArmA', semanticId: 'arm', points: [[0.62, 0, 0.45]], radii: [0.22], size: [0.16, 0.16, 0.44] },
            { name: 'ArmB', semanticId: 'arm', points: [[-0.62, 0, 0.45]], radii: [0.22], size: [0.16, 0.16, 0.44] }
          ]),
          remove: []
        },
        source: 'obj = bpy.data.objects.get("Assembly")\nobj["fusedParts"] = inputs["fusedPartsJson"]\nresult = {"ok": True}\n'
      } },
      { op: 'measure_geometry', args: {} },
      { op: 'inspect', args: {} },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
    ]);
    const beforeForm = measureFormDefinition(fused.observation);
    const melted = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resumeBlend: 'assets/application/scene.blend',
      operations: [
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/clear-fused-assembly.py',
          inputs: { name: 'Assembly' },
          source: 'obj = bpy.data.objects.get(inputs["name"])\nif obj is not None:\n    bpy.data.objects.remove(obj, do_unlink=True)\nresult = {"removed": inputs["name"]}\n'
        } },
        { op: 'add_sdf_mesh', args: {
          name: 'Assembly',
          resolution: 24,
          smoothK: 0.45,
          primitives: [
            { kind: 'ellipsoid', center: [0, 0, 0.45], radii: [0.28, 0.22, 0.24], smoothK: 0.45 },
            { kind: 'capsule', start: [0.62, 0, 0.31], end: [0.62, 0, 0.59], radius: 0.08, smoothK: 0.45 },
            { kind: 'capsule', start: [-0.62, 0, 0.31], end: [-0.62, 0, 0.59], radius: 0.08, smoothK: 0.45 },
            { kind: 'capsule', start: [0, 0, 0.45], end: [0.62, 0, 0.45], radius: 0.16, smoothK: 0.45 },
            { kind: 'capsule', start: [0, 0, 0.45], end: [-0.62, 0, 0.45], radius: 0.16, smoothK: 0.45 }
          ]
        } },
        { op: 'run_isolated_script', args: {
          path: 'assets/application/scripts/retain-fused-assembly.py',
          inputs: {
            fusedPartsJson: JSON.stringify([
              { name: 'Body', semanticId: 'body', points: [[0, 0, 0.45]], radii: [0.28], size: [0.56, 0.44, 0.48] },
              { name: 'ArmA', semanticId: 'arm', points: [[0.62, 0, 0.45]], radii: [0.22], size: [0.16, 0.16, 0.44] },
              { name: 'ArmB', semanticId: 'arm', points: [[-0.62, 0, 0.45]], radii: [0.22], size: [0.16, 0.16, 0.44] }
            ]),
            remove: []
          },
          source: 'obj = bpy.data.objects.get("Assembly")\nobj["fusedParts"] = inputs["fusedPartsJson"]\nresult = {"ok": True}\n'
        } },
        { op: 'measure_geometry', args: {} },
        { op: 'inspect', args: {} },
        { op: 'render_views', args: { views: ['front', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(melted.status, 'ok', JSON.stringify(melted).slice(0, 800));
    await mkdir(ARTIFACTS, { recursive: true });
    for (const view of ['front', 'three-quarter', 'closeup', 'wireframe']) {
      await copyFile(path.join(workspace, 'assets/application/renders', view + '.png'), path.join(ARTIFACTS, 'oversmooth-body-' + view + '.png'));
    }
    const afterObs = { ...receipt(melted, 'inspect'), geometryMeasurements: receipt(melted, 'measure_geometry') };
    const refused = assessFormPreservation({
      before: beforeForm,
      after: measureFormDefinition(afterObs),
      beforeTransitions: measureAssemblyTransitions(fused.observation),
      afterTransitions: measureAssemblyTransitions(afterObs)
    });
    assert.equal(refused.preserved, false, JSON.stringify(refused));
    assert.match(String(refused.reason), /FORM_DEFINITION|OVERFILLED|CONCAVITY|PROMINENCE/);
  });
});

test('feed-forward construction builds a hierarchical organic form with varied joins', { skip: !blenderAvailable }, async () => {
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'organic' });
  await library.remember(createConstructionMethodRecord({
    methodId: 'sdf_smooth_transition',
    technique: 'change_method',
    environmentDigest: ENV,
    verifiedCases: [
      { caseId: 'body-arms', object: 'Assembly', situation: situationFromMeasurement({ object: 'Assembly', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 2400 } },
      { caseId: 'keel-lobes', object: 'KeelAssembly', situation: situationFromMeasurement({ object: 'KeelAssembly', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 2500 } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  }));
  const fed = compileConstructionOperations({
    requirements: KEEL,
    structure: deriveCreativeGeometryStructure(KEEL),
    algorithms: selectGeometryAlgorithms({
      requirements: KEEL,
      blenderAvailable: true,
      constructionMethods: library.list(),
      environmentDigest: ENV,
      partSituations: {
        keel: situationFromMeasurement({ object: 'keel', hardTransition: true }),
        lobe: situationFromMeasurement({ object: 'lobe', hardTransition: true })
      }
    }).parts
  });
  const sdf = fed.operations.find(item => item.op === 'add_sdf_mesh');
  assert.equal(sdf.args.primitives.some(item => item.kind === 'polyline'), true, JSON.stringify(sdf.args.primitives));
  assert.equal(fed.operations.some(item => item.op === 'deform_region' && item.args.mode === 'noise'), true);
  assert.equal(fed.operations.some(item => item.op === 'refine_local'), true);
  const blends = sdf.args.primitives.map(item => item.smoothK).filter(Number.isFinite);
  assert.equal(new Set(blends).size >= 2, true, JSON.stringify(blends));
  assert.equal(sdf.args.smoothK < 0.16, true);

  await withRunner(async (runner, workspace) => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...fed.operations,
        { op: 'analyze_curvature', args: { name: 'Assembly' } },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 1200));
    await saveViews(workspace, 'organic-keel');
    const measure = receipt(built, 'measure_geometry');
    const inspect = receipt(built, 'inspect');
    const form = measureFormDefinition({ ...inspect, geometryMeasurements: measure });
    const curvature = receipt(built, 'analyze_curvature');
    assert.equal(form.status, 'measured', JSON.stringify(form));
    assert.equal(form.asymmetric, true, JSON.stringify(form));
    assert.equal(form.curvatureContrast > 0.01, true, JSON.stringify(form));
    assert.equal(Number.isFinite(form.silhouetteContrast) && form.silhouetteContrast > 0.02, true, JSON.stringify(form));
    const lobeExtents = form.prominences.filter(item => /^lobe/i.test(item.name)).map(item => item.extent);
    assert.equal(lobeExtents.length >= 2 && Math.abs(lobeExtents[0] - lobeExtents[1]) > 0.01, true, JSON.stringify(form.prominences));
    assert.equal(curvature.maxCurvature > curvature.meanCurvature, true);
    await writeFile(path.join(ARTIFACTS, 'organic-keel-measurements.json'), JSON.stringify({ form, curvature, transitions: measure.transitions }, null, 2));
  });
});
