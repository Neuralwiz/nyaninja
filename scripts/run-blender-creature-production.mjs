/**
 * Deterministic Blender production acceptance for two structurally different briefs.
 * This is not ordinary-chat autonomy and not a visual-quality certificate.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createChatAssetTools } from '../src/core/chat-asset-tools.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { bindStoredGlbDna } from '../src/asset3d/stored-glb-dna.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/blender-creature-production';
const digest = value => createHash('sha256').update(value).digest('hex');

const BRIEFS = Object.freeze({
  armored: {
    id: 'brief-a',
    requirements: 'original asymmetric armored creature with articulated limbs, plated shell, offset jaw and a striding action',
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Carapace', location: [0.12, 0, 0.72], scale: [1.15, 0.72, 0.48] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'PlateL', location: [-0.15, -0.42, 0.78], scale: [0.42, 0.08, 0.22] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'PlateR', location: [0.28, 0.38, 0.7], scale: [0.34, 0.07, 0.18] } },
      { op: 'add_primitive', args: { kind: 'cone', name: 'Jaw', location: [0.82, -0.08, 0.58], rotation: [0, 1.2, 0], scale: [0.16, 0.16, 0.28] } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbFL', location: [0.55, -0.38, 0.28], rotation: [0.7, 0, 0.35], scale: [0.09, 0.09, 0.34] } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbFR', location: [0.5, 0.42, 0.26], rotation: [0.65, 0, -0.4], scale: [0.1, 0.1, 0.32] } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbHL', location: [-0.55, -0.34, 0.27], rotation: [-0.7, 0, 0.3], scale: [0.09, 0.09, 0.33] } },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'LimbHR', location: [-0.48, 0.46, 0.25], rotation: [-0.62, 0, -0.28], scale: [0.08, 0.08, 0.3] } },
      { op: 'join', args: { names: ['Carapace', 'PlateL', 'PlateR', 'Jaw', 'LimbFL', 'LimbFR', 'LimbHL', 'LimbHR'], name: 'AsymArmor' } },
      { op: 'add_material', args: { name: 'IronPlate', object: 'AsymArmor', color: [0.22, 0.24, 0.27], roughness: 0.38, metallic: 0.72 } },
      { op: 'add_material', args: { name: 'JointHide', object: 'AsymArmor', color: [0.28, 0.16, 0.12], roughness: 0.7, metallic: 0.05 } },
      { op: 'uv_unwrap', args: { name: 'AsymArmor' } },
      { op: 'add_armature', args: { name: 'Rig', bones: [
        { name: 'root', head: [0, 0, 0.2], tail: [0.1, 0, 0.7] },
        { name: 'jaw', parent: 'root', head: [0.55, -0.05, 0.62], tail: [0.95, -0.1, 0.5] },
        { name: 'limbFL', parent: 'root', head: [0.35, -0.22, 0.48], tail: [0.78, -0.55, 0.04] },
        { name: 'limbFR', parent: 'root', head: [0.32, 0.24, 0.46], tail: [0.72, 0.6, 0.04] },
        { name: 'limbHL', parent: 'root', head: [-0.32, -0.2, 0.46], tail: [-0.78, -0.5, 0.04] },
        { name: 'limbHR', parent: 'root', head: [-0.28, 0.26, 0.44], tail: [-0.7, 0.62, 0.04] }
      ] } },
      { op: 'bind_mesh', args: { mesh: 'AsymArmor', armature: 'Rig' } },
      { op: 'add_action', args: { armature: 'Rig', name: 'Stride', keyframes: [
        { bone: 'limbFL', frame: 1, rotation: [0, 0, 0] },
        { bone: 'limbFL', frame: 12, rotation: [0.32, 0, 0] },
        { bone: 'limbFL', frame: 24, rotation: [0, 0, 0] },
        { bone: 'limbHR', frame: 1, rotation: [0, 0, 0] },
        { bone: 'limbHR', frame: 12, rotation: [-0.28, 0, 0] },
        { bone: 'limbHR', frame: 24, rotation: [0, 0, 0] }
      ] } },
      { op: 'add_camera', args: { name: 'Camera', location: [3.4, -3.1, 1.9], lookAt: [0.1, 0, 0.6] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
    ],
    mesh: 'AsymArmor',
    armature: 'Rig'
  },
  lantern: {
    id: 'brief-b',
    requirements: 'original hanging non-humanoid articulated lantern with three unequal shutters and a swaying action',
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Stem', location: [0, 0, 1.35], scale: [0.06, 0.06, 0.28] } },
      { op: 'add_primitive', args: { kind: 'uv_sphere', name: 'Core', location: [0, 0, 0.85], scale: [0.38, 0.38, 0.46] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'ShutterA', location: [0.42, 0, 0.85], scale: [0.05, 0.28, 0.42] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'ShutterB', location: [-0.22, 0.36, 0.82], rotation: [0, 0, 0.9], scale: [0.05, 0.24, 0.36] } },
      { op: 'add_primitive', args: { kind: 'cube', name: 'ShutterC', location: [-0.18, -0.4, 0.8], rotation: [0, 0, -0.7], scale: [0.05, 0.3, 0.4] } },
      { op: 'join', args: { names: ['Stem', 'Core', 'ShutterA', 'ShutterB', 'ShutterC'], name: 'Lantern' } },
      { op: 'add_material', args: { name: 'Bronze', object: 'Lantern', color: [0.45, 0.28, 0.12], roughness: 0.35, metallic: 0.8 } },
      { op: 'add_material', args: { name: 'Glow', object: 'Lantern', color: [0.85, 0.55, 0.18], roughness: 0.2, metallic: 0.1 } },
      { op: 'uv_unwrap', args: { name: 'Lantern' } },
      { op: 'add_armature', args: { name: 'Rig', bones: [
        { name: 'stem', head: [0, 0, 1.55], tail: [0, 0, 1.15] },
        { name: 'core', parent: 'stem', head: [0, 0, 1.15], tail: [0, 0, 0.7] },
        { name: 'shutterA', parent: 'core', head: [0.12, 0, 0.9], tail: [0.48, 0, 0.78] },
        { name: 'shutterB', parent: 'core', head: [-0.08, 0.1, 0.88], tail: [-0.28, 0.46, 0.74] },
        { name: 'shutterC', parent: 'core', head: [-0.06, -0.1, 0.86], tail: [-0.24, -0.5, 0.72] }
      ] } },
      { op: 'bind_mesh', args: { mesh: 'Lantern', armature: 'Rig' } },
      { op: 'add_action', args: { armature: 'Rig', name: 'Sway', keyframes: [
        { bone: 'shutterA', frame: 1, rotation: [0, 0, 0] },
        { bone: 'shutterA', frame: 16, rotation: [0, 0.25, 0] },
        { bone: 'shutterA', frame: 32, rotation: [0, 0, 0] },
        { bone: 'core', frame: 1, rotation: [0, 0, 0] },
        { bone: 'core', frame: 16, rotation: [0.08, 0, 0.05] },
        { bone: 'core', frame: 32, rotation: [0, 0, 0] }
      ] } },
      { op: 'add_camera', args: { name: 'Camera', location: [2.8, -2.6, 1.6], lookAt: [0, 0, 0.9] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -1, 4] } }
    ],
    mesh: 'Lantern',
    armature: 'Rig'
  }
});

function memoryStore(projectId) {
  const files = new Map();
  const assets = new Map();
  const blobs = new Map();
  return {
    files, assets,
    coordinator: {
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
    },
    bucket: { get: async key => ({ arrayBuffer: async () => Uint8Array.from(blobs.get(key)).buffer }) },
    projectId
  };
}

async function runBrief(brief, artifactRoot) {
  const workspace = path.join(artifactRoot, brief.id);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender, projectId: brief.id,
    getMissionRunFence: () => ({ projectId: brief.id, missionId: 'mission-' + brief.id, runId: 'run-' + brief.id })
  }).map(tool => [tool.name, tool]));

  const discovered = await tools.application_discover.execute({});
  if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
    throw new Error('BLENDER_UNAVAILABLE');
  }
  const constructed = await tools.application_invoke.execute({
    applicationId: 'blender', resetScene: true, operations: brief.operations
  });
  if (constructed.status !== 'ok') throw new Error(brief.id + '_CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 400));
  const mesh = constructed.observation.objects.find(item => item.name === brief.mesh);
  if (!mesh) throw new Error(brief.id + '_MESH_MISSING');

  const visual = await tools.application_visual_observe.execute({
    views: ['front', 'side', 'three-quarter'],
    requirements: brief.requirements,
    expectedSceneDigest: constructed.applicationState.sceneDigest,
    armature: brief.armature,
    frame: 12
  });
  const sampled = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [{ op: 'sample_motion', args: { armature: brief.armature, frameStart: 1, frameEnd: 24 } }]
  });

  let repair = { status: 'not_run' };
  if (visual.repair?.operations?.length) {
    const applied = await tools.application_invoke.execute({
      applicationId: 'blender', operations: visual.repair.operations
    });
    const after = await tools.application_visual_observe.execute({ views: ['front'], requirements: brief.requirements });
    repair = {
      status: applied.status,
      beforeDefects: visual.visual.defects,
      afterDefects: after.visual.defects,
      shadeSmooth: after.observation.objects.find(item => item.name === brief.mesh)?.shadeSmooth === true
    };
  }

  const exported = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
  });
  if (exported.status !== 'ok' || !exported.glb?.sha256) throw new Error(brief.id + '_EXPORT_FAILED');
  const glbBytes = await localBlender.readBytes('assets/application/export.glb');
  const doctor = inspectChatAssetGlb(glbBytes, { profile: 'generic' });
  const dna = await bindStoredGlbDna({
    projectId: brief.id, assetId: 'candidate-' + exported.glb.sha256.slice(0, 32),
    bytes: glbBytes, sceneDigest: exported.sceneDigest, blendSha256: exported.blendSha256
  });

  const blendHash = exported.blend?.sha256;
  await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
  const resumed = await tools.application_observe.execute({});
  await rm(path.join(workspace, 'assets/application/export.glb'), { force: true });
  const reimported = await tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'import_mesh', args: { path: 'assets/application/export.glb' } },
      { op: 'inspect', args: {} }
    ]
  });

  const store = memoryStore(brief.id);
  const copy = async relative => {
    const content = await readFile(path.join(workspace, relative), 'utf8');
    await store.coordinator.writeWorkspaceFile({ path: relative, content });
  };
  await copy(exported.packaged.manifestPath);
  const manifest = JSON.parse(await readFile(path.join(workspace, exported.packaged.manifestPath), 'utf8'));
  for (const chunk of manifest.chunks) await copy(chunk.path);
  const imported = await createChatAssetTools({
    projectId: brief.id, projectCoordinator: store.coordinator, bucket: store.bucket
  }).find(tool => tool.name === 'chat_asset_import_engine_manifest').execute({
    manifestPath: exported.packaged.manifestPath,
    manifestSha256: exported.packaged.manifestSha256,
    sceneDigest: exported.sceneDigest,
    blendSha256: exported.blendSha256
  });

  for (const render of visual.renders ?? []) {
    await copyFile(path.join(workspace, render.path), path.join(artifactRoot, brief.id + '-' + render.view + '.png')).catch(() => {});
  }

  const motionMoved = (sampled.motionSamples ?? []).some(item => item.frozenMotion === false || item.peakBoneStep > 0);
  return {
    brief: brief.id,
    requirements: brief.requirements,
    mesh: brief.mesh,
    vertices: mesh.vertices,
    materials: mesh.materials,
    bones: constructed.observation.objects.find(item => item.name === brief.armature)?.bones?.map(item => item.name) ?? [],
    sceneDigest: exported.sceneDigest,
    blendSha256: blendHash,
    resumeBlendSha256: resumed.blendSha256 ?? null,
    resumeSceneDigest: resumed.sceneDigest ?? resumed.observation?.sceneDigest ?? null,
    glbSha256: exported.glb.sha256,
    doctor: doctor.status,
    dna: { versionId: dna.revision.versionId, clips: dna.dna.clips, joints: dna.dna.joints, materials: dna.dna.materials },
    visual: { status: visual.status, defects: visual.visual?.defects ?? [], independentVisualAssessment: visual.independentVisualAssessment },
    repair,
    motion: sampled.motionSamples,
    motionMoved,
    reimport: { status: reimported.status, meshes: reimported.observation?.objects?.filter(item => item.type === 'MESH').length ?? 0 },
    studio: { status: imported.status, assetId: imported.assetId, path: imported.chatAsset?.path, sha256: imported.chatAsset?.sha256 },
    blenderVersion: constructed.environment?.toolchainVersion ?? null
  };
}

await mkdir(artifactDir, { recursive: true });
const started = Date.now();
const armored = await runBrief(BRIEFS.armored, artifactDir);
const lantern = await runBrief(BRIEFS.lantern, artifactDir);

const timeoutTools = Object.fromEntries(createApplicationBridgeTools({
  localBlender: {
    observe: async () => ({ blenderAvailable: true, toolchain: [{ name: 'blender', available: true }] }),
    blendExists: async () => true,
    run: async () => ({ status: 'unknown', reason: 'BLENDER_TIMEOUT' })
  }
}).map(tool => [tool.name, tool]));
const interrupted = await timeoutTools.application_invoke.execute({
  applicationId: 'blender', operations: [{ op: 'inspect', args: {} }]
});

const budget = selectCreativeConstructionMethod({
  requirements: BRIEFS.armored.requirements,
  blenderAvailable: true,
  creativeComputeAvailable: true,
  falConfigured: true,
  paidBudgetAuthorized: false,
  remainingUsd: 0
});

const receipt = {
  schema: 'nyaninja/blender-creature-production/v1',
  status: armored.doctor === 'passed' && lantern.doctor === 'passed' &&
    armored.studio.status === 'candidate_stored' && lantern.studio.status === 'candidate_stored' &&
    armored.reimport.status === 'ok' && lantern.reimport.status === 'ok' &&
    armored.motionMoved && lantern.motionMoved &&
    armored.resumeBlendSha256 === armored.blendSha256 && lantern.resumeBlendSha256 === lantern.blendSha256 &&
    armored.resumeSceneDigest === armored.sceneDigest && lantern.resumeSceneDigest === lantern.sceneDigest ? 'passed' : 'failed',
  briefs: { armored, lantern },
  failures: {
    interruptedExportOrInvoke: interrupted,
    staleSceneDigest: 'covered_by_application-bridge-tools.test.mjs',
    budgetExhaustedNeural: budget,
    invalidGlb: inspectChatAssetGlb(Buffer.from('not-a-glb'), { profile: 'generic' }).status
  },
  ordinaryChat: 'not_run',
  independentVisualAssessment: 'not_run',
  neuralProduction: 'not_run',
  gameplay: 'not_run',
  independentKhronos: 'not_run',
  metrics: { elapsedMs: Date.now() - started, modelCalls: 0, costUsd: 0 }
};
receipt.receiptSha256 = digest(JSON.stringify(receipt));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt.status !== 'passed') process.exit(1);
