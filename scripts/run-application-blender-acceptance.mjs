/**
 * Local Blender acceptance for Universal Application Intelligence.
 * This harness proves the Operator tools against real Blender state.
 * It is not a creature generator and not a substitute for ordinary-chat acceptance.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { applyApplicationCognitiveDelta } from '../src/core/application-state.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.join(repoRoot, 'artifacts/application-acceptance');
const started = Date.now();
const metrics = { applicationOperations: 0, blenderInvocations: 0, reusedObservations: 0 };

await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });

const localBlender = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'container/blender-bridge.py')
});
const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender,
  projectId: 'application-acceptance'
}).map(tool => [tool.name, tool]));

const discovered = await tools.application_discover.execute({});
metrics.applicationOperations += 1;
if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
  throw new Error('BLENDER_UNAVAILABLE');
}

const constructOps = [
  { op: 'reset_scene', args: {} },
  { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Mantle', location: [0, 0, 0.7], scale: [1.3, 0.9, 0.55] } },
  { op: 'add_primitive', args: { kind: 'cone', name: 'Sail', location: [0, 0, 1.25], rotation: [0.2, 0, 0], scale: [0.15, 0.7, 0.55] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbFL', location: [0.7, -0.45, 0.28], rotation: [0.6, 0, 0.4], scale: [0.12, 0.12, 0.38] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbFR', location: [0.7, 0.45, 0.28], rotation: [0.6, 0, -0.4], scale: [0.12, 0.12, 0.38] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbML', location: [0, -0.55, 0.26], rotation: [0.7, 0, 0], scale: [0.11, 0.11, 0.34] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbMR', location: [0, 0.55, 0.26], rotation: [0.7, 0, 0], scale: [0.11, 0.11, 0.34] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbHL', location: [-0.7, -0.45, 0.28], rotation: [-0.6, 0, 0.4], scale: [0.12, 0.12, 0.38] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbHR', location: [-0.7, 0.45, 0.28], rotation: [-0.6, 0, -0.4], scale: [0.12, 0.12, 0.38] } },
  { op: 'join', args: { names: ['Mantle', 'Sail', 'LimbFL', 'LimbFR', 'LimbML', 'LimbMR', 'LimbHL', 'LimbHR'], name: 'Crawler' } },
  { op: 'subdivide', args: { name: 'Crawler', cuts: 1 } },
  { op: 'add_material', args: { name: 'Chitin', object: 'Crawler', color: [0.18, 0.32, 0.22], roughness: 0.55, metallic: 0.08 } },
  { op: 'uv_unwrap', args: { name: 'Crawler' } },
  { op: 'geometry_nodes', args: { name: 'Crawler', modifier: 'SurfacePass' } },
  { op: 'add_armature', args: {
    name: 'Rig',
    bones: [
      { name: 'root', head: [0, 0, 0.2], tail: [0, 0, 0.7] },
      { name: 'sail', parent: 'root', head: [0, 0, 0.7], tail: [0, 0, 1.4] },
      { name: 'limbFL', parent: 'root', head: [0.45, -0.25, 0.45], tail: [0.95, -0.6, 0.05] },
      { name: 'limbFR', parent: 'root', head: [0.45, 0.25, 0.45], tail: [0.95, 0.6, 0.05] },
      { name: 'limbHL', parent: 'root', head: [-0.45, -0.25, 0.45], tail: [-0.95, -0.6, 0.05] },
      { name: 'limbHR', parent: 'root', head: [-0.45, 0.25, 0.45], tail: [-0.95, 0.6, 0.05] }
    ]
  } },
  { op: 'bind_mesh', args: { mesh: 'Crawler', armature: 'Rig' } },
  { op: 'add_action', args: {
    armature: 'Rig',
    name: 'Stride',
    keyframes: [
      { bone: 'limbFL', frame: 1, rotation: [0, 0, 0] },
      { bone: 'limbFL', frame: 12, rotation: [0.35, 0, 0] },
      { bone: 'limbFL', frame: 24, rotation: [0, 0, 0] },
      { bone: 'limbHR', frame: 1, rotation: [0, 0, 0] },
      { bone: 'limbHR', frame: 12, rotation: [-0.35, 0, 0] },
      { bone: 'limbHR', frame: 24, rotation: [0, 0, 0] },
      { bone: 'sail', frame: 1, rotation: [0, 0, 0] },
      { bone: 'sail', frame: 12, rotation: [0.12, 0, 0] },
      { bone: 'sail', frame: 24, rotation: [0, 0, 0] }
    ]
  } },
  { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
  { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
];

const constructed = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: constructOps
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 400));

const rendered = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'render_views', args: { views: ['front', 'side', 'three-quarter'], width: 256, height: 256, samples: 4, frame: 12 } }]
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (rendered.status !== 'ok' || rendered.renders.length < 3) throw new Error('RENDER_FAILED');

const inspected = await tools.application_observe.execute({});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
const crawler = inspected.observation.objects.find(item => item.name === 'Crawler');
if (!crawler || crawler.vertices < 50) throw new Error('STRUCTURE_UNVERIFIED');

const revised = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [
    { op: 'transform', args: { name: 'Crawler', scale: [1.08, 1.0, 1.12] } },
    { op: 'add_light', args: { name: 'Fill', kind: 'AREA', location: [-2.5, 2.2, 2.4], energy: 180 } }
  ]
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (revised.status !== 'ok') throw new Error('REVISION_FAILED');

const exported = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (exported.status !== 'ok' || !exported.glb?.sha256) throw new Error('EXPORT_FAILED');
const glbBytes = await localBlender.readBytes('assets/application/export.glb');
const doctor = inspectChatAssetGlb(glbBytes, { profile: 'generic' });
if (doctor.status !== 'passed') throw new Error('GLB_DOCTOR_FAILED:' + doctor.errors.join(','));

const beforeInterrupt = exported.applicationState;
await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
const resumed = await tools.application_observe.execute({});
metrics.applicationOperations += 1;
metrics.blenderInvocations += 1;
if (resumed.status !== 'observed') throw new Error('RESUME_FAILED');
const sameScene = beforeInterrupt.sceneDigest === resumed.applicationState.sceneDigest;
const delta = applyApplicationCognitiveDelta({
  previous: { ...beforeInterrupt, processGeneration: 1 },
  next: { ...resumed.applicationState, processGeneration: 2 },
  observations: [{ id: 'pre-interrupt', contentDigest: beforeInterrupt.contentDigest }]
});
if (sameScene) metrics.reusedObservations += 1;

const receipt = {
  schema: 'nyaninja/application-acceptance/v1',
  status: doctor.status === 'passed' && resumed.observation.objects.some(item => item.name === 'Crawler') &&
    beforeInterrupt.sceneDigest === resumed.applicationState.sceneDigest &&
    delta.restartOnly === true ? 'passed' : 'failed',
  blenderVersion: constructed.observation ? exported.environment.toolchainVersion : null,
  sceneDigest: exported.applicationState.sceneDigest,
  contentDigest: exported.applicationState.contentDigest,
  glbSha256: exported.glb.sha256,
  glbBytes: exported.glb.bytes,
  doctor,
  renders: rendered.renders,
  resume: {
    blendRemoved: true,
    restoredFromChunks: resumed.observation.objects.some(item => item.name === 'Crawler'),
    delta
  },
  metrics: {
    ...metrics,
    elapsedMs: Date.now() - started,
    modelCalls: 0,
    costUsd: 0
  },
  ordinaryChat: 'not_run',
  visualQuality: 'not_run',
  independentStudioDelivery: 'not_run'
};
receipt.receiptSha256 = createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
await writeFile(path.join(workspace, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt.status !== 'passed') process.exit(1);
