/**
 * Headless Blender acceptance for Operator-authored construction.
 * Zero paid model calls. Does not execute the NLP skeleton compiler.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.join(repoRoot, 'artifacts/model-authored-blender');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/model-authored-blender';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });
await mkdir(artifactDir, { recursive: true });

const localBlender = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
});
const observed = await localBlender.observe();
if (observed.blenderAvailable !== true) throw new Error('BLENDER_UNAVAILABLE');

const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender,
  projectId: 'model-authored-blender',
  missionRequirements: 'Build an original ceramic pavilion with a copper roof, stone plinth and glazed lantern, then render studio views.'
}).map(tool => [tool.name, tool]));

const planned = await tools.application_invoke.execute({
  applicationId: 'blender',
  useDiscoveredComposition: true
});
if (planned.status !== 'blocked' || planned.reason !== 'BLENDER_PLANNING_COMPOSITION_ONLY') {
  throw new Error('PLANNING_COMPOSITION_EXECUTED:' + JSON.stringify(planned).slice(0, 400));
}

const constructed = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'add_primitive', args: { kind: 'cube', name: 'Plinth', location: [0, 0, 0.08], scale: [1.15, 1.15, 0.08] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'ColumnA', location: [-0.55, -0.55, 0.72], scale: [0.1, 0.1, 0.64] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'ColumnB', location: [0.55, -0.55, 0.72], scale: [0.1, 0.1, 0.64] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'ColumnC', location: [-0.55, 0.55, 0.72], scale: [0.1, 0.1, 0.64] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'ColumnD', location: [0.55, 0.55, 0.72], scale: [0.1, 0.1, 0.64] } },
    { op: 'add_loft', args: { name: 'Roof', profiles: [
      [[-0.82, -0.82, 1.36], [0.82, -0.82, 1.36], [0.82, 0.82, 1.36], [-0.82, 0.82, 1.36]],
      [[-0.18, -0.18, 1.78], [0.18, -0.18, 1.78], [0.18, 0.18, 1.78], [-0.18, 0.18, 1.78]]
    ] } },
    { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Lantern', location: [0, 0, 0.42], scale: [0.16, 0.16, 0.2] } },
    { op: 'bevel', args: { name: 'Plinth', width: 0.018, segments: 2 } },
    { op: 'add_material', args: { name: 'Stone', object: 'Plinth', color: [0.55, 0.53, 0.5], roughness: 0.74 } },
    { op: 'add_material', args: { name: 'Ceramic', object: 'ColumnA', color: [0.86, 0.82, 0.76], roughness: 0.32 } },
    { op: 'add_material', args: { name: 'CeramicB', object: 'ColumnB', color: [0.86, 0.82, 0.76], roughness: 0.32 } },
    { op: 'add_material', args: { name: 'CeramicC', object: 'ColumnC', color: [0.86, 0.82, 0.76], roughness: 0.32 } },
    { op: 'add_material', args: { name: 'CeramicD', object: 'ColumnD', color: [0.86, 0.82, 0.76], roughness: 0.32 } },
    { op: 'add_material', args: { name: 'Copper', object: 'Roof', color: [0.62, 0.34, 0.18], roughness: 0.28, metallic: 0.86 } },
    { op: 'add_material', args: { name: 'Glass', object: 'Lantern', color: [0.95, 0.78, 0.42], roughness: 0.12, transmission: 0.55, emission: [1.0, 0.72, 0.28], emissionStrength: 4.5 } },
    { op: 'add_camera', args: { name: 'Camera', location: [3.6, -3.8, 2.1], lookAt: [0, 0, 0.85] } },
    { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.9, -2.4, 3.4], energy: 1300 } },
    { op: 'add_light', args: { name: 'Fill', kind: 'AREA', location: [-2.6, 2.2, 2.6], energy: 520 } },
    { op: 'render_views', args: { views: ['hero', 'three-quarter', 'front', 'side'], quality: 'preview' } },
    { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
    { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
  ]
});
if (constructed.status !== 'ok') {
  throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 800));
}

const blendPath = path.join(workspace, 'assets/application/scene.blend');
const glbPath = path.join(workspace, 'assets/application/export.glb');
const blend = await readFile(blendPath);
const glb = await readFile(glbPath);
const renders = constructed.renders ?? [];
if (renders.length < 4) throw new Error('RENDERS_MISSING');
for (const render of renders) {
  const bytes = await readFile(path.join(workspace, render.path));
  if (bytes.length < 8000) throw new Error('RENDER_TOO_SMALL:' + render.view);
  if ((render.width ?? 0) < 512 || (render.height ?? 0) < 512) throw new Error('RENDER_RESOLUTION_LOW:' + render.view);
  await copyFile(path.join(workspace, render.path), path.join(artifactDir, render.view + '.png'));
}
await copyFile(blendPath, path.join(artifactDir, 'scene.blend'));
await copyFile(glbPath, path.join(artifactDir, 'export.glb'));

const receipt = {
  schema: 'nyaninja/model-authored-blender-acceptance/v1',
  blenderVersion: observed.toolchain?.find(item => item.name === 'blender')?.version ?? null,
  planningOnly: planned.reason,
  blendSha256: sha256(blend),
  glbSha256: sha256(glb),
  blendBytes: (await stat(blendPath)).size,
  glbBytes: (await stat(glbPath)).size,
  objects: (constructed.observation?.objects ?? []).filter(item => item.type === 'MESH').map(item => item.name),
  renders: renders.map(item => ({ view: item.view, sha256: item.sha256, width: item.width, height: item.height, bytes: item.bytes })),
  visualQuality: 'not_run',
  paidModelCalls: 0
};
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
