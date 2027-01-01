#!/usr/bin/env node
/**
 * Deterministic Blender experiments for organic union, mechanical contact and
 * measured repair. No paid model calls. Autonomous xAI acceptance stays not_run.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { compareStructuralRevisions, verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { groundVisualDefects, proposeTargetedRepairs } from '../src/core/creative-visual-repair.mjs';
import { evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(repoRoot, 'src/core/blender-bridge.py');
const outDir = process.env.NYANINJA_ALGORITHM_EXPERIMENT_DIR || path.join(repoRoot, 'artifacts/algorithmic-construction');
await mkdir(outDir, { recursive: true });

async function session(label, missionRequirements = '') {
  const workspace = path.join(outDir, label);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const localBlender = createLocalBlenderRunner({ workspace, scriptPath });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender, projectId: label, missionRequirements
  }).map(tool => [tool.name, tool]));
  const state = { calls: 0, started: Date.now() };
  const call = async (name, input) => {
    state.calls += 1;
    return tools[name].execute(input);
  };
  // This isolated experiment has no production workspace coordinator.
  // Track local observation epochs from measured scene and native artifact identity.
  let observedIdentity = null;
  let observationRevision = -1;
  return {
    invoke: (operations, extra = {}) => call('application_invoke', { applicationId: 'blender', operations, ...extra }),
    observe: async () => {
      const result = await call('application_observe', {});
      if (result.status !== 'observed' ||
          !/^[a-f0-9]{64}$/.test(result.sceneDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(result.blendSha256 ?? '') ||
          result.observation?.sceneDigest !== result.sceneDigest) {
        throw new Error('EXPERIMENT_OBSERVATION_IDENTITY_MISSING');
      }
      const identity = result.sceneDigest + ':' + result.blendSha256;
      if (identity !== observedIdentity) {
        observationRevision += 1;
        observedIdentity = identity;
      }
      return { ...result, workspaceRevision: observationRevision,
        observation: { ...result.observation, workspaceRevision: observationRevision } };
    },
    metrics: () => ({
      durationMs: Date.now() - state.started,
      toolCalls: state.calls,
      hostRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024)
    })
  };
}

const mesh = (observed, name) => observed.observation?.objects?.find(item => item.name === name) ?? null;
const pair = (observed, a, b) => observed.observation?.geometryMeasurements?.pairs?.find(row =>
  row.kind === 'non_penetration' && [row.a, row.b].includes(a) && [row.a, row.b].includes(b)) ?? null;
const islands = (observed, name) => observed.observation?.geometryMeasurements?.instances?.find(row => row.name === name)?.islands ?? null;

const started = Date.now();
const blender = await createLocalBlenderRunner({ workspace: outDir, scriptPath })
  .observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const report = {
  schema: 'nyaninja/algorithmic-construction-experiments/v1',
  blenderAvailable: blender,
  modelCalls: 0,
  autonomousXaiAcceptance: 'not_run',
  experiments: []
};

if (!blender) {
  report.status = 'not_run';
  report.reason = 'BLENDER_UNAVAILABLE';
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

const organicOps = [
  { op: 'reset_scene', args: {} },
  { op: 'add_sdf_mesh', args: {
    name: 'OrganicUnion', resolution: 22, smoothK: 0.12,
    primitives: [
      { kind: 'sphere', center: [0, 0, 0.55], radius: 0.38 },
      { kind: 'capsule', start: [-0.28, 0, 0.42], end: [-0.62, 0.08, 0.18], radius: 0.09 },
      { kind: 'capsule', start: [0.26, 0.04, 0.48], end: [0.58, -0.1, 0.22], radius: 0.08 }
    ]
  } }
];
const organic = await session('organic');
const organicBuilt = await organic.invoke(organicOps, { resetScene: true });
const organicObserved = await organic.observe();
const organicMesh = mesh(organicObserved, 'OrganicUnion');
const repeat = await session('organic-repeat');
const repeated = await repeat.invoke(organicOps, { resetScene: true });
const repeatIdentity = repeated.observation?.objects?.find(item => item.name === 'OrganicUnion')?.meshIdentity ?? null;
report.blenderVersion = organicObserved.blenderVersion ?? null;
report.experiments.push({
  id: 'organic_sdf_union',
  status: organicBuilt.status === 'ok' && organicMesh?.vertices > 40 && islands(organicObserved, 'OrganicUnion') === 1 &&
    repeatIdentity === organicMesh.meshIdentity ? 'passed' : 'failed',
  vertices: organicMesh?.vertices ?? null,
  components: islands(organicObserved, 'OrganicUnion'),
  meshIdentity: organicMesh?.meshIdentity ?? null,
  reproducible: repeatIdentity != null && repeatIdentity === organicMesh?.meshIdentity,
  blendSha256: organicObserved.blendSha256 ?? null,
  ...organic.metrics()
});

const mechanicalRequirements = {
  sourceText: 'housing connected to axle',
  parts: [{ name: 'housing', count: 1 }, { name: 'axle', count: 1 }, { name: 'bracket', count: 1 }],
  constraints: [
    { kind: 'connected', subject: 'axle', relation: 'touches', object: 'housing' },
    { kind: 'elevation', subject: 'bracket', relation: 'above', object: 'housing' }
  ]
};
const mechanical = await session('mechanical');
const mechanicalBuilt = await mechanical.invoke([
  { op: 'reset_scene', args: {} },
  { op: 'add_sdf_mesh', args: {
    name: 'Housing', resolution: 24, smoothK: 0.02,
    primitives: [
      { kind: 'box', center: [0, 0, 0.3], halfExtents: [0.4, 0.28, 0.3] },
      { kind: 'capsule', start: [-0.6, 0, 0.3], end: [0.6, 0, 0.3], radius: 0.08, mode: 'subtract' }
    ]
  } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'Axle', location: [0.3, 0, 0.3], rotation: [0, Math.PI / 2, 0], scale: [0.09, 0.09, 0.35] } },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Bracket', location: [0, 0, 0.75], scale: [0.2, 0.2, 0.1] } }
], { resetScene: true });
const mechanicalObserved = await mechanical.observe();
const mechanicalVerification = verifyStructuralRequirements({ requirements: mechanicalRequirements, observation: mechanicalObserved.observation });
report.experiments.push({
  id: 'mechanical_functional_relations',
  status: mechanicalBuilt.status === 'ok' && mechanicalVerification.status === 'passed' ? 'passed' : 'failed',
  verification: mechanicalVerification.status,
  reason: mechanicalVerification.reason,
  unsatisfied: mechanicalVerification.unsatisfied ?? [],
  axleContact: pair(mechanicalObserved, 'Axle', 'Housing'),
  housingComponents: islands(mechanicalObserved, 'Housing'),
  ...mechanical.metrics()
});

const repairRequirements = {
  sourceText: 'arm connected to core',
  parts: [{ name: 'core', count: 1 }, { name: 'arm', count: 1 }, { name: 'marker', count: 1 }],
  constraints: [{ kind: 'connected', subject: 'arm', relation: 'touches', object: 'core' }]
};
const repair = await session('repair');
await repair.invoke([
  { op: 'reset_scene', args: {} },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Core', location: [0, 0, 0.3], scale: [0.4, 0.4, 0.3] } },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Arm', location: [1.6, 0, 0.3], scale: [0.18, 0.12, 0.12] } },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Marker', location: [0, 1.1, 0.2], scale: [0.1, 0.1, 0.1] } }
], { resetScene: true });
const verify = observed => verifyStructuralRequirements({ requirements: repairRequirements, observation: observed.observation });
const ground = (observed, verification) => groundVisualDefects({
  defects: verification.unsatisfied.filter(row => row.reason === 'PARTS_NOT_IN_CONTACT')
    .map(row => ({ kind: 'unnatural_connection', object: row.instance, parent: row.object })),
  observation: observed.observation,
  sceneDigest: observed.sceneDigest,
  workspaceRevision: observed.workspaceRevision
});
const compare = (before, beforeVerification, after, afterVerification) => compareStructuralRevisions({
  before: beforeVerification, after: afterVerification,
  beforeObservation: before.observation, afterObservation: after.observation,
  targetedObjects: ['Arm'], artifactSha256: after.blendSha256
});

const before = await repair.observe();
const beforeVerification = verify(before);
const beforeGrounded = ground(before, beforeVerification);
const staleOps = proposeTargetedRepairs({ grounded: beforeGrounded, observation: before.observation }).operations;
if (!staleOps.length) throw new Error('EXPERIMENT_INITIAL_REPAIR_NOT_PROPOSED');

await repair.invoke([{ op: 'transform', args: { name: 'Arm', location: [2.4, 0, 0.3] } }], { expectedSceneDigest: before.sceneDigest });
const worsened = await repair.observe();
const worsenedVerification = verify(worsened);
const worsening = compare(before, beforeVerification, worsened, worsenedVerification);
const staleProposal = proposeTargetedRepairs({ grounded: beforeGrounded, observation: worsened.observation });
const staleApply = await repair.invoke(staleOps, { expectedSceneDigest: before.sceneDigest });

await repair.invoke([{ op: 'transform', args: { name: 'Arm', location: [2.2, 0, 0.3] } }], { expectedSceneDigest: worsened.sceneDigest });
const partial = await repair.observe();
const partialVerification = verify(partial);
const partialRevision = compare(worsened, worsenedVerification, partial, partialVerification);

const proposal = proposeTargetedRepairs({ grounded: ground(partial, partialVerification), observation: partial.observation });
const repaired = proposal.operations.length
  ? await repair.invoke(proposal.operations, { expectedSceneDigest: partial.sceneDigest })
  : { status: 'not_run' };
const after = await repair.observe();
const afterVerification = verify(after);
const revision = compare(partial, partialVerification, after, afterVerification);
const afterPair = pair(after, 'Arm', 'Core');
const repairPassed = beforeVerification.status === 'failed' && worsening.status === 'regressed' &&
  worsened.workspaceRevision > before.workspaceRevision &&
  staleProposal.operations.length === 0 && staleApply.status !== 'ok' &&
  partialVerification.status === 'failed' && repaired.status === 'ok' &&
  afterVerification.status === 'passed' && revision.status === 'improved' && revision.regressions.length === 0;
report.experiments.push({
  id: 'measured_disconnection_repair',
  status: repairPassed ? 'passed' : 'failed',
  beforeGap: pair(before, 'Arm', 'Core')?.distance ?? null,
  worsenedGap: pair(worsened, 'Arm', 'Core')?.distance ?? null,
  worsening: worsening.status,
  staleRepairOperations: staleProposal.operations.length,
  staleApplyStatus: staleApply.status,
  partialGap: pair(partial, 'Arm', 'Core')?.distance ?? null,
  partialVerification: partialVerification.status,
  partialRevision: partialRevision.reason,
  proposedOperations: proposal.operations,
  afterGap: afterPair?.distance ?? null,
  afterVerification: afterVerification.status,
  revision,
  ...repair.metrics()
});

const unseen = await session('unseen');
const rejected = await unseen.invoke([
  { op: 'reset_scene', args: {} },
  { op: 'add_sdf_mesh', args: { name: 'Bad', primitives: [{ kind: 'unknown_shape', center: [0, 0, 0], radius: 0.1 }] } }
], { resetScene: true });
const unseenBuilt = await unseen.invoke([
  { op: 'reset_scene', args: {} },
  { op: 'run_isolated_script', args: {
    path: 'assets/application/scripts/unseen.py',
    source: [
      'def ring(count, radius):',
      '    angles = numpy.linspace(0, 2 * math.pi, count, endpoint=False)',
      '    return [[float(radius * math.cos(a)), float(radius * math.sin(a)), 0.4] for a in angles]',
      "parts = [{'kind': 'sphere', 'center': [0, 0, 0.4], 'radius': 0.25}]",
      "for tip in ring(5, 0.55):",
      "    parts.append({'kind': 'capsule', 'start': [0, 0, 0.4], 'end': tip, 'radius': 0.08})",
      "geom.build_sdf_mesh('RadialForm', parts, resolution=24, smooth_k=0.06)"
    ].join('\n')
  } }
], { resetScene: true });
const unseenObserved = await unseen.observe();
const unseenMesh = mesh(unseenObserved, 'RadialForm');
report.experiments.push({
  id: 'unseen_scripted_sdf_form',
  status: rejected.status !== 'ok' && unseenBuilt.status === 'ok' && unseenMesh?.vertices > 40 &&
    islands(unseenObserved, 'RadialForm') === 1 ? 'passed' : 'failed',
  invalidPrimitiveRejected: rejected.status !== 'ok',
  buildStatus: unseenBuilt.status,
  buildReason: unseenBuilt.reason ?? unseenBuilt.error ?? null,
  vertices: unseenMesh?.vertices ?? null,
  components: islands(unseenObserved, 'RadialForm'),
  meshIdentity: unseenMesh?.meshIdentity ?? null,
  ...unseen.metrics()
});

const algorithm = await evaluateDeclaredAlgorithm({
  algorithmId: 'clamp_value',
  source: 'export function solve(input) {\n  const value = Number(input?.value);\n  if (!Number.isFinite(value)) return { rejected: true };\n  return { value: Math.max(input.min, Math.min(input.max, value)) };\n}\n',
  fixtures: [
    { id: 'high', input: { value: 9, min: 0, max: 5 }, expected: { value: 5 } },
    { id: 'mid', input: { value: 2, min: 0, max: 5 }, expected: { value: 2 } }
  ],
  holdout: [{ id: 'low', input: { value: -4, min: 0, max: 5 }, expected: { value: 0 } }],
  negatives: [{ id: 'nan', input: { value: 'nope', min: 0, max: 5 } }]
}).catch(error => ({ status: 'failed', reason: String(error.message ?? error) }));

report.algorithmEvaluation = algorithm;
report.durationMs = Date.now() - started;
report.status = report.experiments.every(item => item.status === 'passed') && algorithm.status !== 'failed' ? 'measured' : 'failed';

await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.status === 'failed') process.exitCode = 1;
