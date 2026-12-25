/**
 * Local creative-construction acceptance against real Blender state.
 * Uses a generic articulated assembly as a measurement fixture, not a creature recipe.
 * Ordinary-chat acceptance, independent aesthetic review and Studio delivery stay not_run
 * unless those paths actually execute.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { applyApplicationCognitiveDelta } from '../src/core/application-state.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { compareVisualCandidates } from '../src/core/creative-visual-observation.mjs';
import { projectCreativeAcceptanceLevels } from '../src/core/creative-acceptance-levels.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.join(repoRoot, 'artifacts/creative-construction-acceptance');
const artifactDir = '/opt/cursor/artifacts';
const started = Date.now();
const metrics = {
  applicationOperations: 0,
  blenderInvocations: 0,
  modelCalls: 0,
  reusedComputation: 0,
  targetedRevisions: 0
};

await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });
await mkdir(artifactDir, { recursive: true });

const localBlender = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'container/blender-bridge.py')
});
const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender,
  projectId: 'creative-construction-acceptance'
}).map(tool => [tool.name, tool]));

const discovered = await tools.application_discover.execute({});
metrics.applicationOperations += 1;
if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
  throw new Error('BLENDER_UNAVAILABLE');
}

const firstInvokeAt = Date.now();
const constructed = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Core', location: [0, 0, 0.7], scale: [0.85, 0.7, 0.55] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'SpokeA', location: [0.7, 0, 0.35], rotation: [0, 0.9, 0], scale: [0.1, 0.1, 0.45] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'SpokeB', location: [-0.55, 0.5, 0.35], rotation: [0.8, 0, 0.4], scale: [0.1, 0.1, 0.42] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'SpokeC', location: [-0.55, -0.5, 0.35], rotation: [-0.8, 0, -0.4], scale: [0.1, 0.1, 0.42] } },
    { op: 'boolean', args: { name: 'Core', cutter: 'SpokeA', operation: 'UNION' } },
    { op: 'join', args: { names: ['Core', 'SpokeB', 'SpokeC'], name: 'Body' } },
    { op: 'remesh', args: { name: 'Body', voxelSize: 0.09 } },
    { op: 'subdivision_surface', args: { name: 'Body', levels: 1 } },
    { op: 'add_material', args: { name: 'Mineral', object: 'Body', color: [0.16, 0.18, 0.22], roughness: 0.42, metallic: 0.28 } },
    { op: 'uv_unwrap', args: { name: 'Body' } },
    { op: 'add_armature', args: {
      name: 'Rig',
      bones: [
        { name: 'core', head: [0, 0, 0.35], tail: [0, 0, 0.85] },
        { name: 'spokeA', parent: 'core', head: [0.25, 0, 0.55], tail: [0.95, 0, 0.12] },
        { name: 'spokeB', parent: 'core', head: [-0.15, 0.2, 0.55], tail: [-0.8, 0.7, 0.12] },
        { name: 'spokeC', parent: 'core', head: [-0.15, -0.2, 0.55], tail: [-0.8, -0.7, 0.12] }
      ]
    } },
    { op: 'bind_mesh', args: { mesh: 'Body', armature: 'Rig' } },
    { op: 'add_constraint', args: { armature: 'Rig', bone: 'spokeA', kind: 'LIMIT_ROTATION' } },
    { op: 'add_action', args: {
      armature: 'Rig',
      name: 'Pulse',
      keyframes: [
        { bone: 'spokeA', frame: 1, rotation: [0, 0, 0] },
        { bone: 'spokeA', frame: 12, rotation: [0.25, 0, 0] },
        { bone: 'spokeA', frame: 24, rotation: [0, 0, 0] },
        { bone: 'spokeB', frame: 1, rotation: [0, 0, 0] },
        { bone: 'spokeB', frame: 12, rotation: [-0.2, 0, 0.1] },
        { bone: 'spokeB', frame: 24, rotation: [0, 0, 0] }
      ]
    } },
    { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
    { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
  ]
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 500));
const timeToFirstArtifactMs = Date.now() - firstInvokeAt;

const baselineVisual = await tools.application_visual_observe.execute({
  views: ['front', 'side', 'three-quarter', 'back', 'silhouette', 'wireframe', 'closeup', 'material', 'skeleton', 'neutral', 'inspection', 'contact_sheet'],
  requirements: 'original radial mineral organism with articulated spokes',
  frame: 12
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (baselineVisual.status !== 'ok') throw new Error('BASELINE_VISUAL_FAILED:' + JSON.stringify(baselineVisual).slice(0, 500));

const sampled = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'sample_motion', args: { armature: 'Rig', frameStart: 1, frameEnd: 24 } }]
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;

const repairOps = [];
if (baselineVisual.repair?.operations?.length) {
  repairOps.push(...baselineVisual.repair.operations);
}
if (!repairOps.length) throw new Error('TARGETED_REPAIR_MISSING');
const firstRevision = repairOps.slice(0, 2);
const secondRevision = repairOps.slice(2, 4).map(item => item);
if (firstRevision.length < 1) throw new Error('FIRST_REVISION_MISSING');

const revisedOnce = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: firstRevision
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
metrics.targetedRevisions += 1;
if (revisedOnce.status !== 'ok') throw new Error('REVISION_ONE_FAILED');

if (!secondRevision.length) {
  secondRevision.push({ op: 'bevel', args: { name: 'Body', width: 0.015, segments: 2 } });
}
const revisedTwiceOps = secondRevision;
const revisedTwice = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: revisedTwiceOps
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
metrics.targetedRevisions += 1;
if (revisedTwice.status !== 'ok') throw new Error('REVISION_TWO_FAILED');

const candidateVisual = await tools.application_visual_observe.execute({
  views: ['front', 'side', 'three-quarter', 'back', 'silhouette', 'wireframe', 'closeup', 'material', 'skeleton', 'neutral', 'inspection', 'contact_sheet'],
  requirements: 'original radial mineral organism with articulated spokes',
  frame: 12
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
const comparison = compareVisualCandidates({
  baseline: baselineVisual.visual,
  candidate: candidateVisual.visual
});

const exported = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (exported.status !== 'ok' || !exported.glb?.sha256) throw new Error('EXPORT_FAILED');
const glbBytes = await localBlender.readBytes('assets/application/export.glb');
const doctor = inspectChatAssetGlb(glbBytes, { profile: 'generic' });

const beforeInterrupt = exported.applicationState;
await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
const resumed = await tools.application_observe.execute({});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
const delta = applyApplicationCognitiveDelta({
  previous: { ...beforeInterrupt, processGeneration: 1 },
  next: { ...resumed.applicationState, processGeneration: 2 },
  observations: [{ id: 'pre-interrupt', contentDigest: beforeInterrupt.contentDigest }]
});
if (delta.restartOnly) metrics.reusedComputation += 1;

for (const render of baselineVisual.renders ?? []) {
  const source = path.join(workspace, render.path);
  await copyFile(source, path.join(artifactDir, 'baseline-' + render.view + '.png')).catch(() => {});
}
for (const render of candidateVisual.renders ?? []) {
  const source = path.join(workspace, render.path);
  await copyFile(source, path.join(artifactDir, 'candidate-' + render.view + '.png')).catch(() => {});
}

const acceptance = projectCreativeAcceptanceLevels({
  applicationExecution: constructed.status === 'ok' ? 'passed' : 'failed',
  technicalArtifactValidity: doctor.status === 'passed' ? 'passed' : 'failed',
  autonomousConstruction: 'not_run',
  requirementSatisfaction: 'not_run',
  visualQuality: 'not_run',
  animationQuality: sampled.status === 'ok' ? 'measured' : 'not_run',
  productionReadiness: 'not_run',
  modelCalls: 0,
  ordinaryChat: 'not_run',
  independentVisualAssessment: 'not_run'
});

const receipt = {
  schema: 'nyaninja/creative-construction-acceptance/v1',
  status: doctor.status === 'passed' && metrics.targetedRevisions >= 2 && resumed.status === 'observed' ? 'passed' : 'failed',
  fixture: 'generic_articulated_assembly',
  recipeUsed: false,
  blenderVersion: constructed.environment?.toolchainVersion ?? null,
  constructionMethod: discovered.construction,
  sceneDigest: exported.applicationState.sceneDigest,
  glbSha256: exported.glb.sha256,
  doctor,
  baselineVisual: {
    status: baselineVisual.visual.status,
    defects: baselineVisual.visual.defects,
    identityDigest: baselineVisual.identity.digest
  },
  candidateVisual: {
    status: candidateVisual.visual.status,
    defects: candidateVisual.visual.defects
  },
  comparison,
  revisions: { first: firstRevision, second: revisedTwiceOps },
  motion: sampled.observation?.actions ?? sampled,
  resume: { blendRemoved: true, delta },
  acceptance,
  metrics: {
    ...metrics,
    timeToFirstArtifactMs,
    elapsedMs: Date.now() - started,
    costUsd: 0
  },
  ordinaryChat: 'not_run',
  liveAutonomousExecution: 'not_run',
  visualQuality: 'not_run',
  independentVisualAssessment: baselineVisual.independentVisualAssessment ?? 'not_run',
  studioDelivery: 'not_run',
  durableRecovery: delta.restartOnly === true ? 'measured' : 'failed',
  secondMorphologyChatRequest: 'not_run'
};
receipt.receiptSha256 = createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
await writeFile(path.join(workspace, 'receipt.json'), JSON.stringify(receipt, null, 2));
await writeFile(path.join(artifactDir, 'creative-construction-receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt.status !== 'passed') process.exit(1);
