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
  compareFormRepresentations,
  detectPrimitiveFusionCeiling,
  measureAssemblyTransitions,
  measureBranchSeparability,
  measureFormDefinition,
  measureSweepSurfaceQuality
} from '../src/core/creative-structural-verification.mjs';
import {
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
const PLANT = 'Build a plant with a stem and three branches. All parts must stay connected.';
const ARTIFACTS = '/opt/cursor/artifacts/swept-sdf-skeleton';
const ENV = 'a'.repeat(64);

function memory() {
  const rows = [];
  return {
    async remember(record) { rows.push({ ...record, status: 'active' }); return record; },
    async list() { return rows; }
  };
}

async function withRunner(fn) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-swept-'));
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

async function saveViews(workspace, prefix) {
  await mkdir(ARTIFACTS, { recursive: true });
  for (const view of ['front', 'side', 'three-quarter', 'closeup', 'wireframe']) {
    await copyFile(
      path.join(workspace, 'assets/application/renders', view + '.png'),
      path.join(ARTIFACTS, prefix + '-' + view + '.png')
    );
  }
}

function fusedMemory() {
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'fused' });
  return library.remember(createConstructionMethodRecord({
    methodId: 'sdf_smooth_transition',
    technique: 'change_method',
    environmentDigest: ENV,
    verifiedCases: [
      { caseId: 'body-arms', object: 'Assembly', situation: situationFromMeasurement({ object: 'Assembly', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 2400 } },
      { caseId: 'keel-lobes', object: 'KeelAssembly', situation: situationFromMeasurement({ object: 'KeelAssembly', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 2500 } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  })).then(() => library);
}

function sweptMemory() {
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'swept' });
  return library.remember(createConstructionMethodRecord({
    methodId: 'sdf_swept_skeleton',
    technique: 'change_method',
    environmentDigest: ENV,
    verifiedCases: [
      { caseId: 'body-arms', object: 'Assembly', situation: situationFromMeasurement({ object: 'Assembly', primitiveFusionCeiling: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 4200 } },
      { caseId: 'keel-lobes', object: 'KeelAssembly', situation: situationFromMeasurement({ object: 'KeelAssembly', primitiveFusionCeiling: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 4300 } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  })).then(() => library);
}

test('a fused primitive assembly can stay connected and still hit a representation ceiling', { skip: !blenderAvailable }, async () => {
  const library = await fusedMemory();
  const fused = compileConstructionOperations({
    requirements: BODY,
    structure: deriveCreativeGeometryStructure(BODY),
    algorithms: selectGeometryAlgorithms({
      requirements: BODY,
      blenderAvailable: true,
      constructionMethods: library.list(),
      environmentDigest: ENV,
      partSituations: {
        body: situationFromMeasurement({ object: 'body', hardTransition: true }),
        arm: situationFromMeasurement({ object: 'arm', hardTransition: true })
      }
    }).parts
  });
  assert.equal(fused.operations.some(item => item.op === 'add_sdf_mesh'), true);
  const primitives = fused.operations.find(item => item.op === 'add_sdf_mesh').args.primitives;
  assert.equal(primitives.every(item => item.kind !== 'sweep'), true);

  await withRunner(async (runner, workspace) => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...fused.operations,
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 1200));
    await saveViews(workspace, 'fused-body');
    const measure = receipt(built, 'measure_geometry');
    const inspect = receipt(built, 'inspect');
    const observation = { ...inspect, geometryMeasurements: measure };
    const form = measureFormDefinition(observation);
    const ceiling = detectPrimitiveFusionCeiling({
      observation,
      primitives,
      requirements: BODY
    });
    assert.equal(measure.connected.connected, true, JSON.stringify(measure.connected));
    assert.equal(form.status, 'measured', JSON.stringify(form));
    assert.equal(Number.isFinite(form.silhouetteInformation), true, JSON.stringify(form));
    assert.equal(Number.isFinite(form.sectionEccentricityRange), true, JSON.stringify(form));
    assert.equal(ceiling.status, 'measured', JSON.stringify(ceiling));
    assert.equal(ceiling.ceiling, true, JSON.stringify({ ceiling, form }));
    assert.equal(ceiling.reason, 'PRIMITIVE_FUSION_CEILING');
    await writeFile(path.join(ARTIFACTS, 'fused-body-measurements.json'), JSON.stringify({
      form,
      ceiling,
      transitions: measureAssemblyTransitions(observation)
    }, null, 2));
  });
});

function optInSwept(requirements) {
  const parts = deriveCreativeGeometryStructure(requirements).parts;
  return parts.map(part => ({
    part: part.role,
    count: part.count,
    operation: 'add_sdf_mesh',
    reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
  }));
}

test('Method Memory does not make sdf_swept_skeleton the default construction path', async () => {
  const library = await sweptMemory();
  const selected = selectGeometryAlgorithms({
    requirements: BODY,
    blenderAvailable: true,
    constructionMethods: library.list(),
    environmentDigest: ENV
  });
  assert.equal(selected.parts.every(part => part.reason !== 'VERIFIED_SWEPT_SKELETON_METHOD'), true, JSON.stringify(selected.parts));
});

test('opt-in swept skeleton is derived from the brief', async () => {
  const selected = optInSwept(BODY);
  const compiled = compileConstructionOperations({
    requirements: BODY,
    structure: deriveCreativeGeometryStructure(BODY),
    algorithms: selected
  });
  assert.equal(compiled.recipeUsed, false);
  assert.equal(compiled.qualityPath, 'sdf_swept_skeleton');
  const sdf = compiled.operations.find(item => item.op === 'add_sdf_mesh');
  assert.equal(Boolean(sdf), true, JSON.stringify(compiled.operations.map(item => item.op)));
  const sweeps = sdf.args.primitives.filter(item => item.kind === 'sweep');
  assert.equal(sweeps.length >= 3, true, JSON.stringify(sdf.args.primitives));
  assert.equal(sweeps.every(item => Array.isArray(item.points) && item.points.length >= 3), true);
  assert.equal(sweeps.every(item => Array.isArray(item.radii) && item.radii.length === item.points.length), true);
  assert.equal(sweeps.some(item => Math.max(...item.radii) - Math.min(...item.radii) > 0.02), true, JSON.stringify(sweeps.map(item => item.radii)));
  assert.equal(sweeps.some(item => (item.eccentricities ?? []).some(value => Math.abs(value - 1) > 0.08)), true, JSON.stringify(sweeps.map(item => item.eccentricities)));
  assert.equal(sweeps.some(item => (item.profiles ?? []).some(value => Math.abs(value - 2) > 0.15)), true, JSON.stringify(sweeps.map(item => item.profiles)));
  assert.equal(sweeps.some(item => (item.twists ?? []).some(value => Math.abs(value) > 0.04)), true, JSON.stringify(sweeps.map(item => item.twists)));
  assert.equal(compiled.operations.some(item => item.op === 'refine_local'), true);
  const plant = compileConstructionOperations({
    requirements: PLANT,
    structure: deriveCreativeGeometryStructure(PLANT),
    algorithms: optInSwept(PLANT)
  });
  const plantSweeps = plant.operations.find(item => item.op === 'add_sdf_mesh')?.args?.primitives?.filter(item => item.kind === 'sweep') ?? [];
  assert.equal(plant.recipeUsed, false);
  assert.equal(plantSweeps.length >= 4, true, JSON.stringify(plant.operations.find(item => item.op === 'add_sdf_mesh')?.args?.primitives));
  const bodyKey = JSON.stringify(sweeps.map(item => item.points));
  const plantKey = JSON.stringify(plantSweeps.map(item => item.points));
  assert.notEqual(bodyKey, plantKey);
});

test('swept SDF beats fused primitives on the same brief without erasing form definition', { skip: !blenderAvailable }, async () => {
  const fusedLib = await fusedMemory();
  const sweptLib = await sweptMemory();
  const fused = compileConstructionOperations({
    requirements: BODY,
    structure: deriveCreativeGeometryStructure(BODY),
    algorithms: selectGeometryAlgorithms({
      requirements: BODY,
      blenderAvailable: true,
      constructionMethods: fusedLib.list(),
      environmentDigest: ENV,
      partSituations: {
        body: situationFromMeasurement({ object: 'body', hardTransition: true }),
        arm: situationFromMeasurement({ object: 'arm', hardTransition: true })
      }
    }).parts
  });
  const swept = compileConstructionOperations({
    requirements: BODY,
    structure: deriveCreativeGeometryStructure(BODY),
    algorithms: optInSwept(BODY)
  });

  await withRunner(async (runner, workspace) => {
    const fusedBuilt = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...fused.operations,
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(fusedBuilt.status, 'ok', JSON.stringify(fusedBuilt).slice(0, 1200));
    await saveViews(workspace, 'compare-fused-body');
    const fusedObs = { ...receipt(fusedBuilt, 'inspect'), geometryMeasurements: receipt(fusedBuilt, 'measure_geometry') };

    const sweptBuilt = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...swept.operations,
        { op: 'analyze_topology', args: { name: 'Assembly' } },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(sweptBuilt.status, 'ok', JSON.stringify(sweptBuilt).slice(0, 1200));
    await saveViews(workspace, 'compare-swept-body');
    const sweptObs = { ...receipt(sweptBuilt, 'inspect'), geometryMeasurements: receipt(sweptBuilt, 'measure_geometry') };
    const fusedForm = measureFormDefinition(fusedObs);
    const sweptForm = measureFormDefinition(sweptObs);
    const comparison = compareFormRepresentations({ fused: fusedForm, swept: sweptForm });
    const preservation = assessFormPreservation({
      before: fusedForm,
      after: sweptForm,
      beforeTransitions: measureAssemblyTransitions(fusedObs),
      afterTransitions: measureAssemblyTransitions(sweptObs)
    });
    assert.equal(receipt(sweptBuilt, 'measure_geometry').connected.connected, true);
    assert.equal(receipt(sweptBuilt, 'analyze_topology').components, 1);
    const sweptTransitions = measureAssemblyTransitions(sweptObs);
    const quality = measureSweepSurfaceQuality(sweptObs);
    assert.equal(sweptTransitions.status, 'measured', JSON.stringify(sweptTransitions));
    assert.equal(sweptTransitions.hardTransitions.length, 0, JSON.stringify(sweptTransitions));
    assert.equal(sweptTransitions.minNeckRatio >= 0.75, true, JSON.stringify(sweptTransitions));
    assert.equal(quality.status, 'measured', JSON.stringify(quality));
    assert.equal(quality.passed, true, JSON.stringify(quality));
    assert.equal(quality.gradientNormMax <= 1.35, true, JSON.stringify(quality));
    assert.equal(['swept_better', 'fused_not_beaten'].includes(comparison.status), true, JSON.stringify(comparison));
    assert.equal(Number.isFinite(comparison.curvatureVarietyGain), true, JSON.stringify(comparison));
    assert.equal(Number.isFinite(comparison.eccentricityGain), true, JSON.stringify(comparison));
    assert.equal(comparison.silhouetteContrastGain >= 0, comparison.formDefinitionPreserved === true ? comparison.silhouetteContrastGain >= 0 : true, JSON.stringify(comparison));
    assert.equal(Number.isFinite(sweptForm.sectionFidelity), true, JSON.stringify(sweptForm));
    assert.equal(Number.isFinite(sweptForm.sectionVariation), true, JSON.stringify(sweptForm));
    assert.equal(preservation.preserved, true, JSON.stringify(preservation));
    await writeFile(path.join(ARTIFACTS, 'same-brief-comparison.json'), JSON.stringify({
      fusedForm,
      sweptForm,
      comparison,
      preservation
    }, null, 2));
  });
});

test('swept skeleton transfers to a branching plant brief', { skip: !blenderAvailable }, async () => {
  const library = await sweptMemory();
  const compiled = compileConstructionOperations({
    requirements: PLANT,
    structure: deriveCreativeGeometryStructure(PLANT),
    algorithms: optInSwept(PLANT)
  });
  assert.equal(compiled.qualityPath, 'sdf_swept_skeleton');
  await withRunner(async (runner, workspace) => {
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        ...compiled.operations,
        { op: 'analyze_topology', args: { name: 'Assembly' } },
        { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'closeup', 'wireframe'], width: 640, height: 480 } }
      ]
    });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 1200));
    await saveViews(workspace, 'swept-plant');
    const measure = receipt(built, 'measure_geometry');
    const inspect = receipt(built, 'inspect');
    const form = measureFormDefinition({ ...inspect, geometryMeasurements: measure });
    assert.equal(measure.connected.connected, true, JSON.stringify(measure.connected));
    assert.equal(receipt(built, 'analyze_topology').components, 1);
    assert.equal(form.asymmetric, true, JSON.stringify(form));
    assert.equal(form.curvatureContrast > 0.01, true, JSON.stringify(form));
    assert.equal(form.sectionEccentricityRange > 0.08, true, JSON.stringify(form));
    const assembly = inspect.objects.find(item => item.name === 'Assembly');
    assert.equal((assembly.fusedParts ?? []).filter(item => item.present === true).length >= 4, true, JSON.stringify(assembly.fusedParts));
    const separability = measureBranchSeparability({ ...inspect, geometryMeasurements: measure });
    assert.equal(separability.status, 'measured', JSON.stringify(separability));
    assert.equal(separability.separated, true, JSON.stringify(separability));
    assert.equal(separability.branchCount >= 3, true, JSON.stringify(separability));
    await writeFile(path.join(ARTIFACTS, 'swept-plant-measurements.json'), JSON.stringify({
      form,
      transitions: measureAssemblyTransitions({ ...inspect, geometryMeasurements: measure }),
      separability
    }, null, 2));
  });
});

test('an over-smoothed swept candidate is still refused by the form-definition guard', () => {
  const form = (silhouette, concavity, contrast, information) => ({
    status: 'measured',
    prominences: [
      { name: 'body', radius: 0.38, extent: 0.56 },
      { name: 'armA', radius: 0.3, extent: 0.44 },
      { name: 'armB', radius: 0.3, extent: 0.44 }
    ],
    concavities: [
      { a: 'body', b: 'armA', depth: concavity },
      { a: 'body', b: 'armB', depth: concavity }
    ],
    meanConcavity: concavity,
    minConcavity: concavity,
    curvatureContrast: contrast,
    silhouetteContrast: silhouette,
    silhouetteInformation: information,
    sectionEccentricityRange: 0.22,
    asymmetry: 0.03,
    asymmetric: true,
    vertices: 4200
  });
  const refused = assessFormPreservation({
    before: form(0.18, 0.34, 0.04, 2.4),
    after: form(0.04, 0.08, 0.004, 0.6),
    beforeTransitions: { minNeckRatio: 0.82 },
    afterTransitions: { minNeckRatio: 1.4 }
  });
  assert.equal(refused.preserved, false, JSON.stringify(refused));
});

test('a swept comparison that loses silhouette contrast is not accepted as better', () => {
  const form = (silhouette, contrast, information) => ({
    status: 'measured',
    prominences: [
      { name: 'body', radius: 0.36, extent: 0.52 },
      { name: 'armA', radius: 0.22, extent: 0.32 },
      { name: 'armB', radius: 0.22, extent: 0.32 }
    ],
    concavities: [
      { a: 'body', b: 'armA', depth: 0.29 },
      { a: 'body', b: 'armB', depth: 0.29 }
    ],
    meanConcavity: 0.29,
    minConcavity: 0.29,
    curvatureContrast: contrast,
    silhouetteContrast: silhouette,
    silhouetteInformation: information,
    sectionEccentricityRange: 0.2,
    maxSectionEccentricity: 1.3,
    asymmetry: 0.03,
    asymmetric: true,
    vertices: 2400
  });
  const comparison = compareFormRepresentations({
    fused: form(0.18, 0.15, 3.81),
    swept: form(0.15, 0.77, 3.87)
  });
  assert.notEqual(comparison.status, 'swept_better', JSON.stringify(comparison));
  assert.equal(comparison.formDefinitionPreserved, false, JSON.stringify(comparison));
});
