#!/usr/bin/env node
/**
 * Deterministic Blender experiments for organic union, mechanical contact and
 * measured repair. No paid model calls. Autonomous xAI acceptance stays not_run.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { groundVisualDefects, proposeTargetedRepairs } from '../src/core/creative-visual-repair.mjs';
import { evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.env.NYANINJA_ALGORITHM_EXPERIMENT_DIR || path.join(repoRoot, 'artifacts/algorithmic-construction');
await mkdir(outDir, { recursive: true });

function rssMb() {
  return Math.round(process.memoryUsage().rss / 1024 / 1024);
}

async function withTools(label, missionRequirements = '') {
  const workspace = path.join(outDir, label);
  await mkdir(workspace, { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender, projectId: label, missionRequirements
  }).map(tool => [tool.name, tool]));
  return { workspace, tools };
}

const started = Date.now();
const blender = await createLocalBlenderRunner({
  workspace: outDir,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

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
} else {
  const organic = await withTools('organic');
  const organicStart = Date.now();
  const organicBuilt = await organic.tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_sdf_mesh', args: {
        name: 'OrganicUnion',
        resolution: 22,
        smoothK: 0.12,
        primitives: [
          { kind: 'sphere', center: [0, 0, 0.55], radius: 0.38 },
          { kind: 'capsule', start: [-0.28, 0, 0.42], end: [-0.62, 0.08, 0.18], radius: 0.09 },
          { kind: 'capsule', start: [0.26, 0.04, 0.48], end: [0.58, -0.1, 0.22], radius: 0.08 }
        ]
      } },
      { op: 'measure_geometry', args: {} }
    ]
  });
  const organicObserved = await organic.tools.application_observe.execute({});
  const organicMesh = organicObserved.observation?.objects?.find(item => item.name === 'OrganicUnion');
  report.experiments.push({
    id: 'organic_sdf_union',
    status: organicBuilt.status === 'ok' && organicMesh?.vertices > 40 && /^[a-f0-9]{64}$/.test(organicMesh?.meshIdentity ?? '') ? 'passed' : 'failed',
    durationMs: Date.now() - organicStart,
    vertices: organicMesh?.vertices ?? null,
    meshIdentity: organicMesh?.meshIdentity ?? null,
    worldBounds: organicMesh?.worldBounds ?? null,
    toolCalls: 2,
    rssMb: rssMb()
  });

  const mechanical = await withTools('mechanical', 'housing connected to axle');
  const mechanicalStart = Date.now();
  const mechanicalBuilt = await mechanical.tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Housing', location: [0, 0, 0.2], scale: [0.4, 0.28, 0.2] } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Axle', location: [0.38, 0, 0.2], scale: [0.08, 0.08, 0.18] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Bracket', location: [-1.4, 0, 0.2], scale: [0.08, 0.16, 0.16] } },
      { op: 'measure_geometry', args: {} }
    ]
  });
  const mechanicalObserved = await mechanical.tools.application_observe.execute({});
  const mechanicalVerification = verifyStructuralRequirements({
    requirements: {
      sourceText: 'housing connected to axle',
      parts: [{ name: 'housing', count: 1 }, { name: 'axle', count: 1 }, { name: 'bracket', count: 1 }],
      constraints: [{ kind: 'connected', subject: 'housing', relation: 'touches', object: 'axle' }]
    },
    observation: {
      ...mechanicalObserved.observation,
      geometryMeasurements: mechanicalBuilt.observation?.geometryMeasurements ?? mechanicalObserved.observation?.geometryMeasurements
    }
  });
  report.experiments.push({
    id: 'mechanical_functional_contact',
    status: mechanicalBuilt.status === 'ok' && ['passed', 'failed', 'not_run'].includes(mechanicalVerification.status) && mechanicalObserved.observation?.geometryMeasurements?.status === 'measured' ? (mechanicalVerification.status === 'passed' ? 'passed' : 'failed') : 'failed',
    verification: mechanicalVerification.status,
    reason: mechanicalVerification.reason,
    durationMs: Date.now() - mechanicalStart,
    toolCalls: 2,
    rssMb: rssMb()
  });

  const repair = await withTools('repair', 'arm connected to core');
  const repairStart = Date.now();
  await repair.tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Core', location: [0, 0, 0.3], scale: [0.4, 0.4, 0.3] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Arm', location: [1.6, 0, 0.3], scale: [0.18, 0.12, 0.12] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Marker', location: [0, 1.1, 0.2], scale: [0.1, 0.1, 0.1] } },
      { op: 'measure_geometry', args: {} }
    ]
  });
  const before = await repair.tools.application_observe.execute({});
  const beforeMeasure = before.observation?.geometryMeasurements;
  const beforeVerification = verifyStructuralRequirements({
    requirements: {
      sourceText: 'arm connected to core',
      parts: [{ name: 'core', count: 1 }, { name: 'arm', count: 1 }, { name: 'marker', count: 1 }],
      constraints: [{ kind: 'connected', subject: 'arm', relation: 'touches', object: 'core' }]
    },
    observation: { ...before.observation, geometryMeasurements: beforeMeasure }
  });
  const grounded = groundVisualDefects({
    defects: [{ kind: 'unnatural_connection', object: 'Arm', parent: 'Core' }],
    observation: before.observation,
    sceneDigest: before.observation.sceneDigest,
    workspaceRevision: before.workspaceRevision ?? before.observation.workspaceRevision ?? null
  });
  const staleProposal = proposeTargetedRepairs({
    grounded,
    observation: { ...before.observation, sceneDigest: '0'.repeat(64) }
  });
  const proposal = proposeTargetedRepairs({ grounded, observation: before.observation });
  const markerBefore = before.observation.objects.find(item => item.name === 'Marker')?.meshIdentity ?? null;
  const worsen = await repair.tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [{ op: 'transform', args: { name: 'Arm', location: [2.4, 0, 0.3] } }]
  });
  const worsened = await repair.tools.application_observe.execute({});
  const repaired = proposal.operations.length
    ? await repair.tools.application_invoke.execute({ applicationId: 'blender', operations: proposal.operations })
    : { status: 'not_run' };
  const after = await repair.tools.application_observe.execute({});
  const afterMeasure = after.observation?.geometryMeasurements;
  const afterVerification = verifyStructuralRequirements({
    requirements: {
      sourceText: 'arm connected to core',
      parts: [{ name: 'core', count: 1 }, { name: 'arm', count: 1 }, { name: 'marker', count: 1 }],
      constraints: [{ kind: 'connected', subject: 'arm', relation: 'touches', object: 'core' }]
    },
    observation: { ...after.observation, geometryMeasurements: afterMeasure }
  });
  const markerAfter = after.observation.objects.find(item => item.name === 'Marker')?.meshIdentity ?? null;
  const beforeGap = beforeVerification.unsatisfied.find(item => item.reason === 'PARTS_NOT_IN_CONTACT')?.distance ?? null;
  const afterGap = afterVerification.unsatisfied.find(item => item.reason === 'PARTS_NOT_IN_CONTACT')?.distance ?? 0;
  report.experiments.push({
    id: 'measured_disconnection_repair',
    beforeStatus: beforeVerification.status,
    beforeReason: beforeVerification.reason,
    beforeGap,
    staleRepairOperations: staleProposal.operations.length,
    proposedOperations: proposal.operations,
    worsenedStatus: worsen.status,
    worsenedArmX: worsened.observation.objects.find(item => item.name === 'Arm')?.worldBounds?.center?.[0] ?? null,
    afterStatus: afterVerification.status,
    afterReason: afterVerification.reason,
    afterGap,
    markerIdentityPreserved: markerBefore != null && markerBefore === markerAfter,
    improvementProven: beforeVerification.status !== 'passed' && afterVerification.status === 'passed' && markerBefore === markerAfter,
    durationMs: Date.now() - repairStart,
    toolCalls: 8,
    rssMb: rssMb()
  });

  const reuse = await withTools('unseen');
  const reuseStart = Date.now();
  const reuseBuilt = await reuse.tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_sdf_mesh', args: {
        name: 'FusedHousing',
        resolution: 20,
        primitives: [
          { kind: 'box', center: [0, 0, 0.28], halfExtents: [0.34, 0.22, 0.18] },
          { kind: 'cylinder', center: [0.3, 0, 0.28], radius: 0.1 }
        ]
      } }
    ]
  });
  report.experiments.push({
    id: 'unseen_sdf_box_rejected_or_built',
    status: reuseBuilt.status === 'failed' || reuseBuilt.status === 'error' || reuseBuilt.code ? 'failed_closed' : reuseBuilt.status,
    note: 'cylinder is not an SDF primitive; the same operator must fail closed or the caller must use a supported primitive',
    durationMs: Date.now() - reuseStart
  });

  const unseenOk = await reuse.tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_sdf_mesh', args: {
        name: 'FusedHousing',
        resolution: 20,
        primitives: [
          { kind: 'box', center: [0, 0, 0.28], halfExtents: [0.34, 0.22, 0.18] },
          { kind: 'capsule', start: [0.22, 0, 0.28], end: [0.48, 0, 0.28], radius: 0.1 }
        ]
      } }
    ]
  });
  const unseenObserved = await reuse.tools.application_observe.execute({});
  const unseenMesh = unseenObserved.observation?.objects?.find(item => item.name === 'FusedHousing');
  report.experiments.push({
    id: 'unseen_mechanical_sdf_housing',
    status: unseenOk.status === 'ok' && unseenMesh?.vertices > 20 ? 'passed' : 'failed',
    vertices: unseenMesh?.vertices ?? null,
    meshIdentity: unseenMesh?.meshIdentity ?? null,
    durationMs: Date.now() - reuseStart,
    toolCalls: 2
  });
}

const algorithm = await evaluateDeclaredAlgorithm({
  algorithmId: 'clamp_value',
  source: 'export function solve(input) {\n  const value = Number(input?.value);\n  if (!Number.isFinite(value)) return { rejected: true };\n  return { value: Math.max(input.min, Math.min(input.max, value)) };\n}\n',
  fixtures: [
    { id: 'high', input: { value: 9, min: 0, max: 5 }, expected: { value: 5 } },
    { id: 'mid', input: { value: 2, min: 0, max: 5 }, expected: { value: 2 } }
  ],
  holdout: [{ id: 'low', input: { value: -4, min: 0, max: 5 }, expected: { value: 0 } }],
  negatives: [{ id: 'nan', input: { value: 'nope', min: 0, max: 5 }, negative: true }]
}).catch(error => ({ status: 'failed', reason: String(error.message ?? error) }));

report.algorithmEvaluation = algorithm;
report.durationMs = Date.now() - started;
const repairExperiment = report.experiments.find(item => item.id === 'measured_disconnection_repair');
report.status = report.experiments.filter(item => item.id !== 'measured_disconnection_repair' && item.id !== 'unseen_sdf_box_rejected_or_built').every(item => item.status === 'passed')
  && repairExperiment?.improvementProven === true
  && report.experiments.find(item => item.id === 'unseen_sdf_box_rejected_or_built')?.status === 'failed_closed'
  && (algorithm.status === 'passed' || algorithm.status === 'not_run')
  ? 'measured'
  : 'failed';

await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.status === 'failed') process.exitCode = 1;
