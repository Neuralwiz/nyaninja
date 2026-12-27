/**
 * Deterministic adaptive-construction experiment for one previously unseen brief.
 * This is not ordinary-chat autonomy and not a visual-quality certificate.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { createChatAssetTools } from '../src/core/chat-asset-tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/adaptive-construction';
const digest = value => createHash('sha256').update(value).digest('hex');
const requirements = 'Build an original asymmetric tide-crawler: a low mechanical hull offset to the left, three uneven articulated stilts, a translucent organic sail on the right, rusted metal on the hull, wet hide on the sail, the sail must stay above the hull, and a slow scanning motion of the sail spar.';

const method = selectCreativeConstructionMethod({
  requirements,
  blenderAvailable: true,
  falConfigured: true,
  voyagerConfigured: true,
  paidBudgetAuthorized: false,
  remainingUsd: 0
});

await mkdir(artifactDir, { recursive: true });
const workspace = path.join(artifactDir, 'workspace');
await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });
const localBlender = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
});
const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender,
  projectId: 'adaptive-experiment',
  missionRequirements: requirements,
  getMissionRunFence: () => ({ projectId: 'adaptive-experiment', missionId: 'mission-adaptive', runId: 'run-adaptive' })
}).map(tool => [tool.name, tool]));

const started = Date.now();
const discovered = await tools.application_discover.execute({});
if (discovered.construction?.method !== 'structured_blender') {
  throw new Error('METHOD_NOT_NATIVE:' + JSON.stringify(discovered.construction));
}

const constructed = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [-0.25, 0, 0.35], scale: [0.7, 0.38, 0.16] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltA', location: [-0.55, -0.18, 0.18], scale: [0.05, 0.05, 0.22] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltB', location: [-0.1, 0.22, 0.16], scale: [0.045, 0.045, 0.2] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltC', location: [0.18, -0.12, 0.15], scale: [0.04, 0.04, 0.18] } },
    { op: 'add_primitive', args: { kind: 'plane', name: 'Sail', location: [0.42, 0.08, 0.95], scale: [0.28, 0.42, 1] } },
    { op: 'add_material', args: { name: 'RustHull', object: 'Hull', color: [0.42, 0.2, 0.1], roughness: 0.72, metallic: 0.55 } },
    { op: 'add_material', args: { name: 'StiltMetal', object: 'StiltA', color: [0.35, 0.22, 0.14], roughness: 0.6, metallic: 0.7 } },
    { op: 'add_material', args: { name: 'StiltMetal', object: 'StiltB', color: [0.35, 0.22, 0.14], roughness: 0.6, metallic: 0.7 } },
    { op: 'add_material', args: { name: 'StiltMetal', object: 'StiltC', color: [0.35, 0.22, 0.14], roughness: 0.6, metallic: 0.7 } },
    { op: 'add_material', args: { name: 'WetHide', object: 'Sail', color: [0.18, 0.32, 0.34], roughness: 0.35, metallic: 0.05 } },
    { op: 'uv_unwrap', args: { name: 'Hull' } },
    { op: 'uv_unwrap', args: { name: 'StiltA' } },
    { op: 'uv_unwrap', args: { name: 'StiltB' } },
    { op: 'uv_unwrap', args: { name: 'StiltC' } },
    { op: 'uv_unwrap', args: { name: 'Sail' } },
    { op: 'add_armature', args: { name: 'Rig', bones: [
      { name: 'hull', head: [-0.25, 0, 0.2], tail: [-0.25, 0, 0.5] },
      { name: 'stiltA', parent: 'hull', head: [-0.4, -0.1, 0.28], tail: [-0.55, -0.18, 0.02] },
      { name: 'stiltB', parent: 'hull', head: [-0.1, 0.12, 0.26], tail: [-0.1, 0.22, 0.02] },
      { name: 'stiltC', parent: 'hull', head: [0.08, -0.06, 0.24], tail: [0.18, -0.12, 0.02] },
      { name: 'spar', parent: 'hull', head: [0.1, 0.05, 0.55], tail: [0.42, 0.08, 1.15] }
    ] } },
    { op: 'bind_mesh', args: { mesh: 'Hull', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'StiltA', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'StiltB', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'StiltC', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'Sail', armature: 'Rig' } },
    { op: 'add_action', args: { armature: 'Rig', name: 'Scan', keyframes: [
      { bone: 'spar', frame: 1, rotation: [0, 0, 0] },
      { bone: 'spar', frame: 16, rotation: [0, 0.22, 0] },
      { bone: 'spar', frame: 32, rotation: [0, 0, 0] }
    ] } },
    { op: 'add_camera', args: { name: 'Camera', location: [2.8, -2.6, 1.6], lookAt: [0, 0, 0.5] } },
    { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } }
  ]
});
if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED');

const visual = await tools.application_visual_observe.execute({
  views: ['front', 'side', 'three-quarter'],
  requirements,
  expectedSceneDigest: constructed.sceneDigest,
  armature: 'Rig',
  frame: 16
});

let repair = { status: 'not_run' };
if (visual.repair?.operations?.length) {
  const applied = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: visual.repair.operations
  });
  const after = await tools.application_visual_observe.execute({ views: ['front'], requirements });
  repair = {
    status: applied.status,
    beforeDefects: visual.visual?.defects ?? [],
    afterDefects: after.visual?.defects ?? [],
    preservedHull: after.observation.objects.some(item => item.name === 'Hull')
  };
}

const exported = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
});
const glbBytes = await localBlender.readBytes('assets/application/export.glb');
const doctor = inspectChatAssetGlb(glbBytes, { profile: 'generic' });
await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
const resumed = await tools.application_observe.execute({});

const files = new Map();
const assets = new Map();
const blobs = new Map();
const coordinator = {
  listProjectAssets: async () => [...assets.values()],
  getProjectAsset: async ({ assetId }) => assets.get(assetId) ?? null,
  putProjectAsset: async input => {
    const row = { ...input, sha256: digest(input.bytes), objectKey: input.assetId, version: 1 };
    assets.set(input.assetId, row);
    blobs.set(input.assetId, input.bytes);
    return row;
  },
  getWorkspaceReferenceSnapshot: async () => ({ files: [...files.values()] }),
  writeWorkspaceFile: async ({ path: filePath, content }) => {
    const row = { path: filePath, content, sha256: digest(content) };
    files.set(filePath, row);
    return row;
  },
  readWorkspaceFile: async ({ path: filePath, offset = 0, maxChars = 24000 }) => {
    const row = files.get(filePath);
    if (!row) throw new Error('PROJECT_WORKSPACE_FILE_MISSING');
    const content = row.content.slice(offset, offset + maxChars);
    return { ...row, content, nextOffset: offset + content.length < row.content.length ? offset + content.length : null };
  }
};
const copy = async relative => {
  const content = await readFile(path.join(workspace, relative), 'utf8');
  await coordinator.writeWorkspaceFile({ path: relative, content });
};
await copy(exported.packaged.manifestPath);
const manifest = JSON.parse(await readFile(path.join(workspace, exported.packaged.manifestPath), 'utf8'));
for (const chunk of manifest.chunks) await copy(chunk.path);
const imported = await createChatAssetTools({
  projectId: 'adaptive-experiment',
  projectCoordinator: coordinator,
  bucket: { get: async key => ({ arrayBuffer: async () => Uint8Array.from(blobs.get(key)).buffer }) }
}).find(tool => tool.name === 'chat_asset_import_engine_manifest').execute({
  manifestPath: exported.packaged.manifestPath,
  manifestSha256: exported.packaged.manifestSha256,
  sceneDigest: exported.sceneDigest,
  blendSha256: exported.blendSha256
});

for (const render of visual.renders ?? []) {
  await copyFile(path.join(workspace, render.path), path.join(artifactDir, render.view + '.png')).catch(() => {});
}

const receipt = {
  schema: 'nyaninja/adaptive-construction-experiment/v1',
  status: constructed.status === 'ok' && doctor.status === 'passed' &&
    resumed.sceneDigest === exported.sceneDigest && repair.preservedHull !== false &&
    imported.status === 'candidate_stored' &&
    resumed.requirementSatisfaction?.status === 'passed' ? 'passed' : 'failed',
  studio: { status: imported.status, assetId: imported.assetId ?? null, sha256: imported.chatAsset?.sha256 ?? null },
  doctorErrors: doctor.errors ?? [],
  requirementsExtracted: method.requirements,
  structure: method.structure,
  composition: {
    status: method.composition?.status ?? 'not_run',
    reason: method.composition?.reason ?? null,
    phases: method.composition?.phases ?? []
  },
  requirementSatisfaction: resumed.requirementSatisfaction ?? null,
  capabilitiesDiscovered: {
    blender: discovered.applications.find(item => item.applicationId === 'blender')?.available === true,
    operations: discovered.blenderOperationCatalog?.operationNames ?? [],
    method: discovered.construction
  },
  candidateMethods: method.candidateMethods,
  chosenMethod: method.method,
  chosenReason: method.reason,
  operationsExecuted: constructed.receipts?.map(item => item.op) ?? constructed.observation?.objects?.map(item => item.name),
  geometry: constructed.observation.objects.filter(item => item.type === 'MESH').map(item => ({
    name: item.name, vertices: item.vertices, materials: item.materials
  })),
  visual: {
    status: visual.status,
    defects: visual.visual?.defects ?? [],
    independentVisualAssessment: visual.independentVisualAssessment ?? 'not_run'
  },
  repair,
  glbSha256: exported.glb?.sha256 ?? null,
  doctor: doctor.status,
  resumeSceneDigest: resumed.sceneDigest,
  exportSceneDigest: exported.sceneDigest,
  autonomousLiveIntelligence: 'not_run',
  ordinaryChat: 'not_run',
  visualQuality: 'not_run',
  cinematicRequirement: method.feasibility?.cinematicRequirement ?? 'not_requested',
  unauthorizedProvidersSelected: method.selectedProvider,
  metrics: {
    elapsedMs: Date.now() - started,
    modelCalls: 0,
    costUsd: 0
  }
};
receipt.receiptSha256 = digest(JSON.stringify(receipt));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt.status !== 'passed') process.exitCode = 1;
