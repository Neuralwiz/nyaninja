/**
 * Deterministic Blender production-chain acceptance.
 * Uses real application operations. Ordinary live chat stays not_run without model credits.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createChatAssetTools, chatAssetFromToolReceipts } from '../src/core/chat-asset-tools.mjs';
import { compareVisualCandidates } from '../src/core/creative-visual-observation.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.join(repoRoot, 'artifacts/blender-production-chain');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/blender-production-chain';
const projectId = 'project-blender-chain';
const missionId = 'mission-blender-chain';
const digest = value => createHash('sha256').update(value).digest('hex');
const started = Date.now();

await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true });
await mkdir(artifactDir, { recursive: true });

async function walkFiles(root, prefix = '') {
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) files.push(...await walkFiles(root, relative));
    else files.push(relative);
  }
  return files;
}

const assets = new Map();
const blobs = new Map();
let revision = 0;
let lastDigest = null;
const fence = { projectId, missionId, runId: 'run-blender-chain', attemptId: 'attempt-1', generation: 1 };
const coordinator = {
  async listWorkspaceFiles() {
    const paths = await walkFiles(workspace);
    const files = [];
    for (const relative of paths) {
      const bytes = await readFile(path.join(workspace, relative));
      if (bytes.includes(0)) continue;
      files.push({ path: relative, sha256: digest(bytes), size: bytes.length });
    }
    return files;
  },
  async readWorkspaceFile({ path: relative, offset = 0, maxChars = 24000 }) {
    const bytes = await readFile(path.join(workspace, relative));
    const content = bytes.toString('utf8');
    const slice = content.slice(offset, offset + maxChars);
    return {
      path: relative, content: slice, sha256: digest(bytes),
      nextOffset: offset + slice.length < content.length ? offset + slice.length : null
    };
  },
  async writeWorkspaceFile({ path: relative, content }) {
    const target = path.join(workspace, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
    revision += 1;
    return { path: relative, sha256: digest(content) };
  },
  async getWorkspaceSnapshot() {
    const files = await this.listWorkspaceFiles();
    const digestNow = digest(JSON.stringify(files.map(file => [file.path, file.sha256])));
    if (digestNow !== lastDigest) {
      revision += 1;
      lastDigest = digestNow;
    }
    return { revision, files };
  },
  async listProjectAssets() { return [...assets.values()]; },
  async getProjectAsset({ assetId }) { return assets.get(assetId) ?? null; },
  async putProjectAsset(input) {
    const sha256 = digest(input.bytes);
    const previous = assets.get(input.assetId);
    const row = { ...input, sha256, objectKey: input.assetId, version: (previous?.version ?? 0) + 1 };
    assets.set(input.assetId, row);
    blobs.set(input.assetId, input.bytes);
    revision += 1;
    return row;
  }
};
const bucket = {
  async get(objectKey) {
    const bytes = blobs.get(objectKey);
    if (!bytes) return null;
    return { async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } };
  }
};

const localBlender = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
});
const tools = Object.fromEntries(createApplicationBridgeTools({
  localBlender, projectCoordinator: coordinator, projectId, missionId,
  getMissionRunFence: () => fence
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
    { op: 'uv_unwrap', args: { name: 'Body' } },
    { op: 'add_material', args: { name: 'Clay', object: 'Body', color: [0.62, 0.38, 0.22], roughness: 0.48 } },
    { op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 0.6] } },
    { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } }
  ]
});
if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED');

await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
const resumed = await tools.application_observe.execute({});
if (resumed.status !== 'observed' || resumed.applicationState.blendSha256 !== constructed.blend.sha256) {
  throw new Error('RESUME_FAILED');
}

const before = await tools.application_visual_observe.execute({
  views: ['front', 'side', 'three-quarter'],
  expectedSceneDigest: resumed.observation.sceneDigest
});
if (before.status !== 'ok' || !before.visual.defects.some(defect => defect.kind === 'faceted_surface')) {
  throw new Error('VISUAL_DEFECT_NOT_OBSERVED');
}

const repaired = await tools.application_invoke.execute({
  applicationId: 'blender',
  expectedSceneDigest: before.observation.sceneDigest,
  operations: before.repair.operations
});
if (repaired.status !== 'ok' || repaired.observation.objects.find(item => item.name === 'Body')?.shadeSmooth !== true) {
  throw new Error('REPAIR_FAILED');
}

const after = await tools.application_visual_observe.execute({ views: ['front', 'side', 'three-quarter'] });
if (after.visual.defects.some(defect => defect.kind === 'faceted_surface')) throw new Error('REPAIR_NOT_VERIFIED');
const comparison = compareVisualCandidates({ baseline: before.visual, candidate: after.visual });

const exported = await tools.application_invoke.execute({
  applicationId: 'blender',
  operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
});
if (exported.status !== 'ok' || !exported.glb?.sha256 || exported.packaged?.status !== 'packaged') {
  throw new Error('EXPORT_FAILED');
}

await rm(path.join(workspace, 'assets/application/export.glb'), { force: true });
const roundTrip = path.join(workspace, 'round-trip');
await mkdir(path.join(roundTrip, 'assets/application/persist'), { recursive: true });
for (const relative of await walkFiles(path.join(workspace, 'assets/application/persist'))) {
  const source = path.join(workspace, 'assets/application/persist', relative);
  if ((await stat(source)).isFile()) {
    await mkdir(path.dirname(path.join(roundTrip, 'assets/application/persist', relative)), { recursive: true });
    await writeFile(path.join(roundTrip, 'assets/application/persist', relative), await readFile(source));
  }
}
const importer = Object.fromEntries(createApplicationBridgeTools({
  localBlender: createLocalBlenderRunner({
    workspace: roundTrip,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  }),
  projectId, missionId, getMissionRunFence: () => fence
}).map(tool => [tool.name, tool]));
const reimported = await importer.application_invoke.execute({
  applicationId: 'blender',
  resetScene: true,
  operations: [
    { op: 'reset_scene', args: {} },
    { op: 'import_mesh', args: { path: 'assets/application/export.glb' } }
  ]
});
if (reimported.status !== 'ok') throw new Error('REIMPORT_FAILED');

const chatTools = Object.fromEntries(createChatAssetTools({
  projectCoordinator: coordinator, projectId, bucket, getMissionRunFence: () => fence
}).map(tool => [tool.name, tool]));
const stored = await chatTools.chat_asset_import_engine_manifest.execute({
  manifestPath: exported.packaged.manifestPath,
  manifestSha256: exported.packaged.manifestSha256
});
if (stored.status !== 'candidate_stored' || stored.sha256 !== exported.glb.sha256) throw new Error('STUDIO_IMPORT_FAILED');
const studioAsset = chatAssetFromToolReceipts([{
  kind: 'tool', name: 'chat_asset_import_engine_manifest', status: 'ok', output: stored
}]);

const glbBytes = blobs.get(stored.assetId);
await writeFile(path.join(artifactDir, 'delivered.glb'), glbBytes);
await writeFile(path.join(workspace, 'delivered.glb'), glbBytes);
for (const render of after.renders) {
  const png = await localBlender.readBytes(render.path);
  if (png) await writeFile(path.join(artifactDir, path.basename(render.path)), png);
}

const receipt = {
  schema: 'nyaninja/blender-production-chain/v1',
  status: 'passed',
  blenderVersion: constructed.environment?.toolchainVersion ?? null,
  missionId,
  projectId,
  sceneDigestBeforeRepair: before.observation.sceneDigest,
  sceneDigestAfterRepair: after.observation.sceneDigest,
  blendSha256: constructed.blend.sha256,
  resumedBlendSha256: resumed.applicationState.blendSha256,
  glbSha256: exported.glb.sha256,
  assetId: stored.assetId,
  versionId: stored.assetRevision.versionId,
  assetDnaSchema: stored.assetDna.schema,
  renders: after.renders.map(item => ({
    view: item.view, sha256: item.sha256, sceneDigest: item.sceneDigest,
    workspaceRevision: item.workspaceRevision, objects: item.objects
  })),
  visualRepair: {
    defect: 'faceted_surface',
    object: 'Body',
    beforeShadeSmooth: false,
    afterShadeSmooth: true,
    comparison
  },
  reimport: {
    mesh: reimported.observation.objects.find(item => item.type === 'MESH')?.name ?? null,
    vertices: reimported.observation.objects.find(item => item.type === 'MESH')?.vertices ?? 0
  },
  studioDelivery: {
    chatAsset: studioAsset,
    inspectablePath: studioAsset.path,
    hashBound: studioAsset.sha256 === exported.glb.sha256
  },
  ordinary_chat_live: 'not_run',
  visualQuality: 'not_run',
  independentKhronos: stored.formatVerification?.status ?? 'not_run',
  metrics: { elapsedMs: Date.now() - started, modelCalls: 0, costUsd: 0 }
};
receipt.receiptSha256 = digest(JSON.stringify(receipt));
await writeFile(path.join(workspace, 'receipt.json'), JSON.stringify(receipt, null, 2));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));
