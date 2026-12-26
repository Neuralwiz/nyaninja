/**
 * No-AI Blender + Studio delivery acceptance.
 * Technical fixture only. Does not claim autonomous creative quality.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.join(repoRoot, 'artifacts/zero-credit-blender');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/zero-credit-blender';
const started = Date.now();

await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });
await mkdir(artifactDir, { recursive: true });

const localBlender = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
});
const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender,
  projectId: 'zero-credit-blender'
}).map(tool => [tool.name, tool]));

const discovered = await tools.application_discover.execute({});
if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
  throw new Error('BLENDER_UNAVAILABLE');
}

const constructed = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'add_primitive', args: { kind: 'cube', name: 'Body', location: [0, 0, 0.6], scale: [0.7, 0.45, 0.9] } },
    { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Head', location: [0, 0, 1.35], scale: [0.38, 0.38, 0.38] } },
    { op: 'join', args: { names: ['Body', 'Head'], name: 'Hero' } },
    { op: 'uv_unwrap', args: { name: 'Hero' } },
    { op: 'add_material', args: { name: 'Clay', object: 'Hero', color: [0.62, 0.38, 0.22], roughness: 0.48, metallic: 0.05 } },
    { op: 'add_armature', args: {
      name: 'Rig',
      bones: [
        { name: 'root', head: [0, 0, 0.1], tail: [0, 0, 0.7] },
        { name: 'spine', parent: 'root', head: [0, 0, 0.7], tail: [0, 0, 1.15] },
        { name: 'head', parent: 'spine', head: [0, 0, 1.15], tail: [0, 0, 1.55] }
      ]
    } },
    { op: 'bind_mesh', args: { mesh: 'Hero', armature: 'Rig' } },
    { op: 'add_action', args: {
      armature: 'Rig',
      name: 'Idle',
      keyframes: [
        { bone: 'spine', frame: 1, rotation: [0, 0, 0] },
        { bone: 'spine', frame: 12, rotation: [0.18, 0, 0.05] },
        { bone: 'spine', frame: 24, rotation: [0, 0, 0] },
        { bone: 'head', frame: 1, rotation: [0, 0, 0] },
        { bone: 'head', frame: 12, rotation: [-0.12, 0, 0] },
        { bone: 'head', frame: 24, rotation: [0, 0, 0] }
      ]
    } },
    { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.8] } },
    { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
  ]
});
if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 500));

const rendered = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'render_views', args: { views: ['front', 'side', 'three-quarter'], width: 256, height: 256, samples: 4, frame: 12 } }]
});
if (rendered.status !== 'ok' || rendered.renders.length < 3) throw new Error('RENDER_FAILED');

const exported = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [
    { op: 'sample_motion', args: { armature: 'Rig' } },
    { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
  ]
});
if (exported.status !== 'ok' || !exported.glb?.sha256) throw new Error('EXPORT_FAILED');
if (exported.packaged?.status !== 'packaged') throw new Error('STUDIO_PACKAGE_FAILED:' + JSON.stringify(exported.packaged));

const glbBytes = await localBlender.readBytes('assets/application/export.glb');
const doctor = inspectChatAssetGlb(glbBytes, { profile: 'generic' });
if (doctor.status !== 'passed') throw new Error('GLB_DOCTOR_FAILED:' + doctor.errors.join(','));

const blendBytes = await localBlender.readBytes('assets/application/scene.blend');
if (!blendBytes?.length) throw new Error('BLEND_MISSING');

// Round-trip in a separate workspace so Blender cannot overwrite the master.
const roundTrip = path.join(workspace, 'round-trip');
await mkdir(path.join(roundTrip, 'assets/application'), { recursive: true });
await writeFile(path.join(roundTrip, 'assets/application/export.glb'), glbBytes);
const importer = createApplicationBridgeTools({
  localBlender: createLocalBlenderRunner({
    workspace: roundTrip,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  }),
  projectId: 'zero-credit-round-trip'
}).find(tool => tool.name === 'application_invoke');
const reimported = await importer.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'import_mesh', args: { path: 'assets/application/export.glb' } }
  ]
});
if (reimported.status !== 'ok') throw new Error('REIMPORT_FAILED:' + JSON.stringify(reimported).slice(0, 400));
const importedMesh = reimported.observation.objects.find(item => item.type === 'MESH');
const importedArmature = reimported.observation.objects.find(item => item.type === 'ARMATURE');
if (!importedMesh || importedMesh.vertices < 8) throw new Error('REIMPORT_MESH_MISSING');

if (importedArmature?.bones?.length !== 3) throw new Error('REIMPORT_RIG_MISMATCH');
if (!doctor.clips.includes('Idle') || !reimported.observation.actions.some(action => /^Idle(?:_|$)/.test(action.name))) {
  throw new Error('REIMPORT_IDLE_MISSING');
}

const manifest = JSON.parse(await readFile(path.join(workspace, exported.packaged.manifestPath), 'utf8'));
const assembled = [];
for (const chunk of manifest.chunks) {
  const encoded = await readFile(path.join(workspace, chunk.path), 'utf8');
  if (createHash('sha256').update(encoded).digest('hex') !== chunk.sha256) throw new Error('CHUNK_HASH_MISMATCH');
  assembled.push(Buffer.from(encoded, 'base64'));
}
const delivered = Buffer.concat(assembled);
const deliveredSha = createHash('sha256').update(delivered).digest('hex');
if (deliveredSha !== exported.glb.sha256 || deliveredSha !== manifest.glbSha256) throw new Error('STUDIO_DELIVERY_HASH_MISMATCH');
const deliveredDoctor = inspectChatAssetGlb(delivered, { profile: 'generic' });
if (deliveredDoctor.status !== 'passed') throw new Error('STUDIO_DOCTOR_FAILED');

async function deliver(source, expectedSha) {
  const target = path.join(artifactDir, path.basename(source));
  await cp(path.join(workspace, source), target);
  const actual = createHash('sha256').update(await readFile(target)).digest('hex');
  if (actual !== expectedSha) throw new Error('ARTIFACT_HASH_MISMATCH:' + source);
}

const blendSha256 = createHash('sha256').update(blendBytes).digest('hex');
for (const render of rendered.renders) await deliver(render.path, render.sha256);
await deliver('assets/application/scene.blend', blendSha256);
await deliver('assets/application/export.glb', deliveredSha);

const receipt = {
  schema: 'nyaninja/zero-credit-blender-acceptance/v1',
  status: 'passed',
  blenderVersion: exported.environment?.toolchainVersion ?? constructed.environment?.toolchainVersion ?? null,
  blendSha256,
  glbSha256: exported.glb.sha256,
  deliveredSha256: deliveredSha,
  doctor,
  deliveredDoctor,
  renders: rendered.renders.map(item => ({ view: item.view, sha256: item.sha256, path: path.basename(item.path) })),
  reimport: {
    mesh: importedMesh.name,
    vertices: importedMesh.vertices,
    armature: importedArmature?.name ?? null,
    bones: importedArmature?.bones?.length ?? 0
  },
  studioDelivery: {
    packaged: exported.packaged.status,
    manifestPath: exported.packaged.manifestPath,
    next: exported.delivery?.next ?? 'chat_asset_import_engine_manifest',
    hashBound: true
  },
  metrics: { elapsedMs: Date.now() - started, modelCalls: 0, costUsd: 0 },
  ordinaryChat: 'not_run',
  visualQuality: 'not_run',
  autonomousConstruction: 'not_run'
};
receipt.receiptSha256 = createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
await writeFile(path.join(workspace, 'receipt.json'), JSON.stringify(receipt, null, 2));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
