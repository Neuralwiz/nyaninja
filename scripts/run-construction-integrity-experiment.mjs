/**
 * Deterministic construction-integrity experiment for one previously unseen brief.
 * Scripted Blender operations, not autonomous xAI execution.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { createChatAssetTools } from '../src/core/chat-asset-tools.mjs';
import { evaluateCreativeStructureSatisfaction } from '../src/core/creative-geometry-structure.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/construction-integrity';
const digest = value => createHash('sha256').update(value).digest('hex');
const requirements = 'Build an original asymmetric fen-warden: a cracked ceramic carapace offset to the rear, two uneven jointed feelers on the left, a single hooked claw on the right, a translucent dorsal vane that must stay above the carapace, oxidized bronze on the carapace, wet membrane on the vane, and a slow scanning motion of the vane.';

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
  projectId: 'integrity-experiment',
  missionRequirements: requirements,
  getMissionRunFence: () => ({ projectId: 'integrity-experiment', missionId: 'mission-integrity', runId: 'run-integrity' })
}).map(tool => [tool.name, tool]));

const started = Date.now();
const constructed = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'add_primitive', args: { kind: 'cube', name: 'Carapace', location: [0.04, 0.18, 0.32], scale: [0.42, 0.34, 0.16] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'FeelerA', location: [-0.38, 0.08, 0.34], scale: [0.035, 0.035, 0.2] } },
    { op: 'add_primitive', args: { kind: 'cylinder', name: 'FeelerB', location: [-0.34, 0.22, 0.3], scale: [0.03, 0.03, 0.16] } },
    { op: 'add_primitive', args: { kind: 'cone', name: 'Claw', location: [0.4, 0.1, 0.28], scale: [0.08, 0.08, 0.18] } },
    { op: 'add_primitive', args: { kind: 'cube', name: 'Vane', location: [0.02, 0.16, 0.58], scale: [0.18, 0.26, 0.04] } },
    { op: 'add_material', args: { name: 'BronzeShell', object: 'Carapace', color: [0.46, 0.32, 0.16], roughness: 0.48, metallic: 0.62 } },
    { op: 'add_material', args: { name: 'FeelerHide', object: 'FeelerA', color: [0.28, 0.22, 0.18], roughness: 0.7, metallic: 0.08 } },
    { op: 'add_material', args: { name: 'FeelerHide', object: 'FeelerB', color: [0.28, 0.22, 0.18], roughness: 0.7, metallic: 0.08 } },
    { op: 'add_material', args: { name: 'ClawHorn', object: 'Claw', color: [0.22, 0.18, 0.14], roughness: 0.4, metallic: 0.2 } },
    { op: 'add_material', args: { name: 'WetMembrane', object: 'Vane', color: [0.2, 0.34, 0.32], roughness: 0.3, metallic: 0.04 } },
    { op: 'add_armature', args: { name: 'Rig', bones: [
      { name: 'carapace', head: [0.04, 0.18, 0.18], tail: [0.04, 0.18, 0.46] },
      { name: 'feelerA', parent: 'carapace', head: [-0.18, 0.1, 0.34], tail: [-0.42, 0.06, 0.36] },
      { name: 'feelerB', parent: 'carapace', head: [-0.16, 0.22, 0.3], tail: [-0.38, 0.24, 0.28] },
      { name: 'claw', parent: 'carapace', head: [0.22, 0.12, 0.28], tail: [0.46, 0.08, 0.22] },
      { name: 'vane', parent: 'carapace', head: [0.02, 0.16, 0.46], tail: [0.02, 0.16, 0.72] }
    ] } },
    { op: 'bind_mesh', args: { mesh: 'Carapace', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'FeelerA', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'FeelerB', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'Claw', armature: 'Rig' } },
    { op: 'bind_mesh', args: { mesh: 'Vane', armature: 'Rig' } },
    { op: 'add_action', args: { armature: 'Rig', name: 'Scan', keyframes: [
      { bone: 'vane', frame: 1, rotation: [0, 0, 0] },
      { bone: 'vane', frame: 16, rotation: [0.42, 0.18, 0] },
      { bone: 'vane', frame: 32, rotation: [0, 0, 0] }
    ] } },
    { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.2, 1.5], lookAt: [0, 0.1, 0.4] } },
    { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } }
  ]
});
if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed));

const baseline = await tools.application_observe.execute({});
const baselineLegacy = evaluateCreativeStructureSatisfaction({
  requirements,
  observation: {
    ...baseline.observation,
    objects: (baseline.observation.objects ?? []).map(object => ({
      name: object.name,
      type: object.type,
      location: object.location,
      worldLocation: object.worldLocation,
      materials: object.materials,
      bones: object.bones,
      vertexGroups: object.vertexGroups,
      weightSummary: object.weightSummary
    }))
  },
  motionSamples: []
});

const defect = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'transform', args: { name: 'Claw', location: [2.6, 0.1, 0.28] } }]
});
if (defect.status !== 'ok') throw new Error('DEFECT_FAILED');
const broken = await tools.application_visual_observe.execute({
  views: ['front', 'side'],
  requirements,
  armature: 'Rig'
});

const repairOps = (broken.repair?.operations ?? []).filter(item => item.op === 'transform' && item.args?.name === 'Claw');
if (!repairOps.length) throw new Error('REPAIR_NOT_PROPOSED:' + JSON.stringify(broken.requirementSatisfaction));
const repaired = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: repairOps
});
const after = await tools.application_observe.execute({});

const exported = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [
    { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
    { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
  ]
});
const glbBytes = await localBlender.readBytes('assets/application/export.glb');
const doctor = inspectChatAssetGlb(glbBytes, { profile: 'generic' });
const resumedSaved = await tools.application_observe.execute({});
await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
const resumed = await tools.application_observe.execute({});

const reimported = await tools.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'import_mesh', args: { path: 'assets/application/export.glb' } }
  ]
});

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
  projectId: 'integrity-experiment',
  projectCoordinator: coordinator,
  bucket: { get: async key => ({ arrayBuffer: async () => Uint8Array.from(blobs.get(key)).buffer }) }
}).find(tool => tool.name === 'chat_asset_import_engine_manifest').execute({
  manifestPath: exported.packaged.manifestPath,
  manifestSha256: exported.packaged.manifestSha256,
  sceneDigest: exported.sceneDigest,
  blendSha256: exported.blendSha256
});

const meshes = (after.observation?.objects ?? []).filter(item => item.type === 'MESH');
const receipt = {
  schema: 'nyaninja/construction-integrity-experiment/v1',
  status: constructed.status === 'ok' &&
    baseline.requirementSatisfaction?.status === 'passed' &&
    broken.requirementSatisfaction?.status === 'failed' &&
    after.requirementSatisfaction?.status === 'passed' &&
    doctor.status === 'passed' &&
    resumedSaved.requirementSatisfaction?.status === 'passed' &&
    resumed.requirementSatisfaction?.status === 'passed' &&
    resumed.sceneDigest === resumedSaved.sceneDigest &&
    reimported.status === 'ok' &&
    imported.status === 'candidate_stored' ? 'passed' : 'failed',
  brief: requirements,
  method: method.method,
  structure: method.structure,
  composition: { status: method.composition?.status ?? 'not_run', reason: method.composition?.reason ?? null },
  before: {
    status: baseline.requirementSatisfaction?.status ?? 'not_run',
    measurements: baseline.requirementSatisfaction?.measurements ?? null,
    matchedParts: baseline.requirementSatisfaction?.matchedParts ?? null
  },
  beforeWithoutMeasuredGeometry: {
    status: baselineLegacy.status,
    reason: baselineLegacy.reason
  },
  defect: {
    status: broken.requirementSatisfaction?.status ?? 'not_run',
    failedConnections: broken.requirementSatisfaction?.failedConnections ?? [],
    repair: repairOps
  },
  after: {
    status: after.requirementSatisfaction?.status ?? 'not_run',
    failedConnections: after.requirementSatisfaction?.failedConnections ?? [],
    preservedFeelerA: meshes.some(item => item.name === 'FeelerA'),
    preservedVane: meshes.some(item => item.name === 'Vane'),
    clawIdentity: meshes.find(item => item.name === 'Claw')?.meshIdentity ?? null
  },
  resume: {
    status: resumed.requirementSatisfaction?.status ?? 'not_run',
    savedStatus: resumedSaved.requirementSatisfaction?.status ?? 'not_run',
    sceneDigest: resumed.sceneDigest,
    savedSceneDigest: resumedSaved.sceneDigest,
    exportSceneDigest: exported.sceneDigest,
    persistRestore: resumed.sceneDigest === resumedSaved.sceneDigest
  },
  reimportMeshCount: (reimported.observation?.objects ?? []).filter(item => item.type === 'MESH').length,
  studio: { status: imported.status, assetId: imported.assetId ?? null, sha256: imported.chatAsset?.sha256 ?? null },
  doctor: doctor.status,
  doctorErrors: doctor.errors ?? [],
  importStatus: imported.status,
  importReason: imported.reason ?? imported.status,
  glbSha256: exported.glb?.sha256 ?? digest(glbBytes),
  autonomousLiveIntelligence: 'not_run',
  ordinaryChat: 'not_run',
  visualQuality: 'not_run',
  metrics: { elapsedMs: Date.now() - started, modelCalls: 0, costUsd: 0 }
};
receipt.receiptSha256 = digest(JSON.stringify(receipt));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt.status !== 'passed') process.exitCode = 1;
