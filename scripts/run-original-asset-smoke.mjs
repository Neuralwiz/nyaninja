/**
 * Zero-credit, authored-brief smoke test using the REAL NyaNinja application bridge.
 * This intentionally does not claim autonomous planning or independent visual quality.
 * Designed for the NyaNinja headless Blender Laboratory CI image.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, copyFile, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.env.NYANINJA_CREATION_SMOKE_OUTPUT ?? path.join(root, 'artifacts/original-asset-smoke'));
const workspace = path.join(out, 'workspace');
const started = Date.now();
const sha256 = value => createHash('sha256').update(value).digest('hex');
await rm(out, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });

const blender = createLocalBlenderRunner({
  workspace, scriptPath: path.join(root, 'src/core/blender-bridge.py')
});
const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender: blender, projectId: 'original-asset-smoke'
}).map(item => [item.name, item]));

const discovered = await tools.application_discover.execute({});
if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
  throw new Error('BLENDER_NOT_DISCOVERED');
}

// The artistic choices below define only THIS test brief. They are NOT
// integrated into NyaNinja's general decision, geometry or routing logic.
const instructions = 'Build a floating arcane orbital beacon: a bright central relic enclosed by three differently tilted metal rings, held over a weathered mechanical pedestal. Original prop, not a game character.';
const add = (kind, name, location, scale, rotation = [0, 0, 0]) =>
  ({ op: 'add_primitive', args: { kind, name, location, scale, rotation } });
const material = (name, object, color, metallic = 0.6, roughness = 0.34, emission = null) =>
  ({ op: 'add_material', args: { name, object, color, metallic, roughness,
    ...(emission ? { emission, emissionStrength: 3 } : {}) } });

const operations = [
  { op: 'reset_scene', args: {} },
  add('cylinder', 'StonePlinth', [0, 0, 0.12], [0.74, 0.74, 0.13]),
  material('SlateStone', 'StonePlinth', [0.11, 0.13, 0.17], 0.15, 0.8),
  add('cylinder', 'MechanicalCollar', [0, 0, 0.28], [0.45, 0.45, 0.11]),
  material('AgedBronzeCollar', 'MechanicalCollar', [0.38, 0.23, 0.10], 0.85, 0.3),
  add('cylinder', 'SuspensionSpindle', [0, 0, 0.76], [0.055, 0.055, 0.44]),
  material('DarkSteel', 'SuspensionSpindle', [0.17, 0.23, 0.29], 0.9, 0.32),
  add('ico_sphere', 'LuminousHeart', [0, 0, 1.53], [0.28, 0.28, 0.33]),
  material('AzureHeart', 'LuminousHeart', [0.07, 0.55, 0.93], 0.2, 0.13, [0.06, 0.65, 1.0]),
  add('torus', 'MeridianRing', [0, 0, 1.53], [0.94, 0.94, 0.12], [Math.PI / 2, 0.09, 0]),
  material('WarmBronze', 'MeridianRing', [0.56, 0.33, 0.11], 0.9, 0.28),
  add('torus', 'ObliqueRing', [0, 0, 1.53], [0.83, 0.83, 0.11], [Math.PI / 2, 0, 1.03]),
  material('DarkenedCopper', 'ObliqueRing', [0.29, 0.40, 0.48], 0.82, 0.24),
  add('torus', 'EquatorRing', [0, 0, 1.53], [0.75, 0.75, 0.1], [0.35, 0.08, 0.26]),
  material('SilverEquator', 'EquatorRing', [0.72, 0.68, 0.55], 0.8, 0.24),
  add('cone', 'BeaconFinA', [0.58, 0.0, 1.55], [0.095, 0.095, 0.34], [0, 0.78, 0]),
  material('FinBronzeA', 'BeaconFinA', [0.45, 0.3, 0.16], 0.82, 0.36),
  add('cone', 'BeaconFinB', [-0.48, 0.25, 1.38], [0.09, 0.09, 0.29], [0.42, -0.75, 0]),
  material('FinBronzeB', 'BeaconFinB', [0.48, 0.28, 0.13], 0.82, 0.36),
  add('cone', 'BeaconFinC', [-0.17, -0.52, 1.6], [0.095, 0.095, 0.24], [-0.65, 0.1, 0]),
  material('FinBronzeC', 'BeaconFinC', [0.4, 0.22, 0.10], 0.82, 0.36),
  { op: 'add_camera', args: { name: 'Camera', location: [3.7, -4.1, 2.4], lookAt: [0, 0, 1.32] } },
  { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.4, -2.7, 4], energy: 850 } },
  { op: 'add_light', args: { name: 'Rim', kind: 'AREA', location: [-2.5, 1.5, 2.8], energy: 700 } }
];

const built = await tools.application_invoke.execute({
  applicationId: 'blender', resetScene: true, operations
});
if (built.status !== 'ok') throw new Error('NINJA_BUILD_FAILED: ' + JSON.stringify(built).slice(0, 1200));
const meshes = built.observation?.objects?.filter(obj => obj.type === 'MESH') ?? [];
if (meshes.length < 6) throw new Error('TOO_FEW_CREATED_MESHES: ' + meshes.length);
if (!/^[a-f0-9]{64}$/.test(built.sceneDigest ?? '')) throw new Error('UNBOUND_SCENE');

const rendered = await tools.application_invoke.execute({
  applicationId: 'blender', expectedSceneDigest: built.sceneDigest,
  operations: [{ op: 'render_views', args: { views: ['front', 'three-quarter', 'closeup'], width: 384, height: 384, samples: 8 } }]
});
if (rendered.status !== 'ok' || rendered.renders?.length < 3) {
  throw new Error('NINJA_RENDER_FAILED: ' + JSON.stringify(rendered).slice(0, 1000));
}
for (const item of rendered.renders) {
  if (!/^[a-f0-9]{64}$/.test(item.sha256 ?? '')) throw new Error('RENDER_HASH_MISSING');
  const bytes = await blender.readBytes(item.path);
  if (!bytes || sha256(bytes) !== item.sha256) throw new Error('RENDER_BYTES_HASH_MISMATCH');
  await writeFile(path.join(out, item.view + '.png'), bytes);
}

const exported = await tools.application_invoke.execute({
  applicationId: 'blender', expectedSceneDigest: rendered.sceneDigest,
  operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
});
if (exported.status !== 'ok' || !exported.glb?.sha256) {
  throw new Error('NINJA_EXPORT_FAILED: ' + JSON.stringify(exported).slice(0, 900));
}
const glb = await blender.readBytes('assets/application/export.glb');
if (!glb || sha256(glb) !== exported.glb.sha256) throw new Error('GLB_HASH_MISMATCH');
const doctor = inspectChatAssetGlb(glb, { profile: 'generic' });
await writeFile(path.join(out, 'orbital-beacon.glb'), glb);
const blend = await blender.readBytes('assets/application/scene.blend');
if (blend?.length) await writeFile(path.join(out, 'orbital-beacon.blend'), blend);

const receipt = {
  schema: 'nyaninja/zero-credit-original-asset-smoke/v1',
  status: doctor.status === 'passed' ? 'passed' : 'technical_warning',
  instructions,
  executionPath: 'application_discover -> application_invoke -> render_views -> export_glb -> chat_asset_doctor',
  sceneDigest: built.sceneDigest,
  renderSceneDigest: rendered.sceneDigest,
  exportedSceneDigest: exported.sceneDigest,
  blenderVersion: exported.environment?.toolchainVersion ?? null,
  meshCount: meshes.length,
  meshNames: meshes.map(mesh => mesh.name),
  renders: rendered.renders.map(item => ({ view: item.view, sha256: item.sha256, file: item.view + '.png' })),
  glbSha256: exported.glb.sha256,
  glbDoctor: { status: doctor.status, errors: doctor.errors ?? [] },
  nativeBlend: blend?.length ? { sha256: sha256(blend), bytes: blend.length } : null,
  cost: { xaiCalls: 0, usd: 0 },
  elapsedMs: Date.now() - started,
  independentVisualQuality: 'not_run',
  ordinaryStudioChat: 'not_run',
  autonomousArtDirection: 'not_run',
  note: 'Authored test brief executed through the real NyaNinja application tools, not generated by the language model.'
};
await writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log('NYANINJA_ORIGINAL_ASSET_SMOKE ' + JSON.stringify(receipt));
if (doctor.status !== 'passed') throw new Error('GLB_DOCTOR_NOT_PASSED');
