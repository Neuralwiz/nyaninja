/**
 * Deterministic geometry-intelligence experiment for two previously unseen briefs.
 * This is not ordinary-chat autonomy and not a visual-quality certificate.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { deriveCreativeRequirements } from '../src/core/creative-identity.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/adaptive-geometry';
const digest = value => createHash('sha256').update(value).digest('hex');

const BRIEFS = Object.freeze({
  crane: {
    requirements: 'Construct an original asymmetric observatory crane: a triangular iron base, a single hinged boom angled upward, a counterweight hanging below the pivot, the boom must extend farther than the base, and a slow scanning rotation of the boom.',
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cone', name: 'Base', location: [0, 0, 0.18], scale: [0.42, 0.42, 0.18] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Boom', location: [0.55, 0, 0.72], scale: [0.95, 0.08, 0.08] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'Counterweight', location: [-0.28, 0, 0.16], scale: [0.16, 0.16, 0.16] } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Pivot', location: [0, 0, 0.42], scale: [0.06, 0.06, 0.12] } },
      { op: 'add_material', args: { name: 'Iron', object: 'Base', color: [0.25, 0.25, 0.27], metallic: 0.8, roughness: 0.4 } },
      { op: 'add_armature', args: { name: 'Rig', bones: [
        { name: 'pivot', head: [0, 0, 0.3], tail: [0, 0, 0.5] },
        { name: 'boom', parent: 'pivot', head: [0, 0, 0.5], tail: [1.1, 0, 0.85] }
      ] } },
      { op: 'bind_mesh', args: { mesh: 'Base', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'Boom', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'Counterweight', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'Pivot', armature: 'Rig' } },
      { op: 'add_action', args: { armature: 'Rig', name: 'Scan', keyframes: [
        { bone: 'boom', frame: 1, rotation: [0, 0, 0] },
        { bone: 'boom', frame: 16, rotation: [0, 0, 0.25] },
        { bone: 'boom', frame: 32, rotation: [0, 0, 0] }
      ] } },
      { op: 'add_camera', args: { name: 'Camera', location: [2.6, -2.4, 1.5], lookAt: [0.2, 0, 0.4] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } }
    ],
    breakOperation: { op: 'transform', args: { name: 'Counterweight', location: [-0.28, 0, 0.82] } }
  },
  jelly: {
    requirements: 'Build a radially symmetric lantern-jelly: a translucent bell centered above four equal trailing ribbons, a dim inner core, the ribbons must hang below the bell, and a gentle pulsing motion of the bell.',
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_metaball', args: { name: 'Bell', location: [0, 0, 0.95], radius: 0.42 } },
      { op: 'add_metaball', args: { name: 'Core', location: [0, 0, 0.95], radius: 0.16 } },
      { op: 'add_curve', args: { name: 'RibbonA', location: [0.22, 0, 0.42] } },
      { op: 'add_curve', args: { name: 'RibbonB', location: [-0.22, 0, 0.42] } },
      { op: 'add_curve', args: { name: 'RibbonC', location: [0, 0.22, 0.42] } },
      { op: 'add_curve', args: { name: 'RibbonD', location: [0, -0.22, 0.42] } },
      { op: 'transform', args: { name: 'RibbonA', rotation: [1.2, 0, 0.2], scale: [0.12, 0.12, 0.55] } },
      { op: 'transform', args: { name: 'RibbonB', rotation: [1.2, 0, -0.2], scale: [0.12, 0.12, 0.55] } },
      { op: 'transform', args: { name: 'RibbonC', rotation: [1.2, 0, 1.4], scale: [0.12, 0.12, 0.55] } },
      { op: 'transform', args: { name: 'RibbonD', rotation: [1.2, 0, -1.4], scale: [0.12, 0.12, 0.55] } },
      { op: 'add_armature', args: { name: 'Rig', bones: [{ name: 'bell', head: [0, 0, 0.8], tail: [0, 0, 1.15] }] } },
      { op: 'bind_mesh', args: { mesh: 'Bell', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'Core', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'RibbonA', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'RibbonB', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'RibbonC', armature: 'Rig' } },
      { op: 'bind_mesh', args: { mesh: 'RibbonD', armature: 'Rig' } },
      { op: 'add_action', args: { armature: 'Rig', name: 'Pulse', keyframes: [
        { bone: 'bell', frame: 1, rotation: [0, 0, 0] },
        { bone: 'bell', frame: 12, rotation: [0.08, 0, 0] },
        { bone: 'bell', frame: 24, rotation: [0, 0, 0] }
      ] } },
      { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.2, 1.4], lookAt: [0, 0, 0.6] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -1, 4] } }
    ],
    breakOperation: { op: 'transform', args: { name: 'RibbonA', location: [0.22, 0, 1.35] } }
  }
});

async function runBrief(id, brief) {
  const workspace = path.join(artifactDir, id, 'workspace');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender,
    projectId: 'geometry-' + id,
    missionRequirements: brief.requirements,
    getMissionRunFence: () => ({ projectId: 'geometry-' + id, missionId: 'mission-' + id, runId: 'run-' + id })
  }).map(tool => [tool.name, tool]));
  const method = selectCreativeConstructionMethod({ requirements: brief.requirements, blenderAvailable: true });
  const discovered = await tools.application_discover.execute({});
  const constructed = await tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: brief.operations
  });
  if (constructed.status !== 'ok') throw new Error(id + '_CONSTRUCT_FAILED:' + JSON.stringify(constructed));
  const visual = await tools.application_visual_observe.execute({
    views: ['front', 'side', 'three-quarter'],
    requirements: brief.requirements,
    expectedSceneDigest: constructed.sceneDigest
  });
  const broken = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [brief.breakOperation]
  });
  const repaired = broken.structuralRepair?.operations?.length
    ? await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: broken.structuralRepair.operations
    })
    : { status: 'not_run' };
  const exported = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
  });
  const glbBytes = await localBlender.readBytes('assets/application/export.glb');
  const doctor = glbBytes ? inspectChatAssetGlb(glbBytes, { profile: 'generic' }) : { status: 'not_run' };
  await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
  const resumed = await tools.application_observe.execute({});
  for (const render of visual.renders ?? []) {
    await copyFile(path.join(workspace, render.path), path.join(artifactDir, id + '-' + render.view + '.png')).catch(() => {});
  }
  return {
    id,
    requirements: brief.requirements,
    extracted: deriveCreativeRequirements(brief.requirements).structural,
    method: method.method,
    algorithms: method.geometryAlgorithms,
    discoveredMethod: discovered.construction?.method ?? null,
    objects: constructed.observation.objects.map(item => ({
      name: item.name,
      type: item.type,
      location: item.location,
      scale: item.scale,
      parent: item.parent
    })),
    relationships: constructed.observation.objects
      .filter(item => item.parent)
      .map(item => ({ name: item.name, parent: item.parent })),
    verification: constructed.structuralVerification,
    visual: {
      status: visual.status,
      renders: (visual.renders ?? []).map(item => ({ view: item.view, sha256: item.sha256 })),
      independentVisualAssessment: visual.independentVisualAssessment ?? 'not_run'
    },
    broken: {
      status: broken.structuralVerification?.status ?? null,
      unsatisfied: broken.structuralVerification?.unsatisfied ?? [],
      repair: broken.structuralRepair ?? null
    },
    repaired: {
      status: repaired.structuralVerification?.status ?? repaired.status,
      preservedBase: repaired.observation?.objects?.some(item => item.name === 'Base' || item.name === 'Bell') ?? false
    },
    glbSha256: exported.glb?.sha256 ?? null,
    doctor: doctor.status,
    doctorErrors: doctor.errors ?? [],
    resumeSceneDigest: resumed.sceneDigest ?? null,
    exportSceneDigest: exported.sceneDigest ?? null,
    mission: constructed.mission
  };
}

await mkdir(artifactDir, { recursive: true });
const started = Date.now();
const results = {};
for (const [id, brief] of Object.entries(BRIEFS)) {
  results[id] = await runBrief(id, brief);
}
const receipt = {
  schema: 'nyaninja/adaptive-geometry-experiment/v1',
  status: Object.values(results).every(item =>
    item.verification?.status === 'passed' &&
    item.broken?.status === 'failed' &&
    item.repaired?.status === 'passed' &&
    item.doctor === 'passed' &&
    item.resumeSceneDigest === item.exportSceneDigest
  ) ? 'passed' : 'failed',
  results,
  autonomousLiveIntelligence: 'not_run',
  ordinaryChat: 'not_run',
  visualQuality: 'not_run',
  metrics: { elapsedMs: Date.now() - started, modelCalls: 0, costUsd: 0 }
};
receipt.receiptSha256 = digest(JSON.stringify(receipt));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt.status !== 'passed') process.exitCode = 1;
