import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createChatAssetTools, chatAssetFromToolReceipts } from '../src/core/chat-asset-tools.mjs';
import { bindStoredGlbDna } from '../src/asset3d/stored-glb-dna.mjs';
import { compareVisualCandidates } from '../src/core/creative-visual-observation.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const digest = value => createHash('sha256').update(value).digest('hex');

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

function createDiskProject({ workspace, projectId, missionId }) {
  const assets = new Map();
  const blobs = new Map();
  let revision = 0;
  let lastDigest = null;
  const fence = { projectId, missionId, runId: 'run-blender-chain', attemptId: 'attempt-1', generation: 1 };
  return {
    fence,
    coordinator: {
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
          path: relative,
          content: slice,
          sha256: digest(bytes),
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
      async getWorkspaceExecutionSnapshot() {
        return this.getWorkspaceSnapshot();
      },
      async listProjectAssets() { return [...assets.values()]; },
      async getProjectAsset({ assetId }) { return assets.get(assetId) ?? null; },
      async putProjectAsset(input) {
        const sha256 = digest(input.bytes);
        const previous = assets.get(input.assetId);
        const row = {
          ...input,
          sha256,
          objectKey: input.assetId,
          version: (previous?.version ?? 0) + 1,
          contentType: input.contentType
        };
        assets.set(input.assetId, row);
        blobs.set(input.assetId, input.bytes);
        revision += 1;
        return row;
      }
    },
    bucket: {
      async get(objectKey) {
        const bytes = blobs.get(objectKey);
        if (!bytes) return null;
        return { async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } };
      }
    }
  };
}

test('stored GLB identity derives Asset DNA without a second vault', async () => {
  const { buildAsset, exportGlb } = await import('../src/assets/factory/asset-factory-core.js');
  const { creatureGraphFromBrief, validateCreatureGraph } = await import('../src/core/creature-graph.mjs');
  const graph = validateCreatureGraph(creatureGraphFromBrief('Skapa en enkel figur'));
  const bytes = exportGlb(buildAsset(graph.recipe));
  const bound = await bindStoredGlbDna({
    projectId: 'project-dna',
    assetId: 'candidate-dna-proof',
    bytes
  });
  assert.equal(bound.dna.schema, 'nyaninja.asset-dna/v1');
  assert.equal(bound.dna.revision.glbSha256, bound.revision.glbSha256);
  assert.equal(bound.format.status, 'not_run');
  assert.equal(bound.revision.parentVersionId, null);
});

test('interrupted Blender timeout stays unknown and does not authorize replay', async () => {
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender: {
      blendExists: async () => true,
      run: async () => ({ status: 'unknown', reason: 'BLENDER_TIMEOUT', reconcile: { replay: false } })
    },
    projectId: 'project-timeout',
    missionId: 'mission-timeout',
    getMissionRunFence: () => ({ projectId: 'project-timeout', missionId: 'mission-timeout', runId: 'run-1' })
  }).map(tool => [tool.name, tool]));
  const result = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [{ op: 'inspect', args: {} }]
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.reason, 'BLENDER_TIMEOUT');
});

test('real Blender chain binds one Mission through repair, DNA and Studio delivery', { skip: !blenderAvailable, timeout: 180000 }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-blender-chain-'));
  const projectId = 'project-blender-chain';
  const missionId = 'mission-blender-chain';
  try {
    const project = createDiskProject({ workspace, projectId, missionId });
    const localBlender = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const tools = Object.fromEntries(createApplicationBridgeTools({
      localBlender,
      projectCoordinator: project.coordinator,
      projectId,
      missionId,
      getMissionRunFence: () => project.fence
    }).map(tool => [tool.name, tool]));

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
    assert.equal(constructed.status, 'ok');
    assert.equal(constructed.missionBinding.missionId, missionId);
    assert.equal(constructed.missionBinding.projectId, projectId);
    assert.equal(constructed.observation.objects.find(item => item.name === 'Body')?.shadeSmooth, false);
    const firstDigest = constructed.observation.sceneDigest;
    const blendSha256 = constructed.blend.sha256;

    await rm(path.join(workspace, 'assets/application/scene.blend'), { force: true });
    const resumed = await tools.application_observe.execute({});
    assert.equal(resumed.status, 'observed');
    assert.equal(resumed.observation.objects.some(item => item.name === 'Body'), true);
    assert.equal(resumed.applicationState.blendSha256, blendSha256);
    assert.equal(resumed.missionBinding.missionId, missionId);

    const stale = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: 'a'.repeat(64),
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(stale.status, 'failed');

    const before = await tools.application_visual_observe.execute({
      views: ['front', 'side', 'three-quarter'],
      expectedSceneDigest: resumed.observation.sceneDigest
    });
    assert.equal(before.status, 'ok');
    assert.equal(before.missionBinding.missionId, missionId);
    assert.equal(before.renders.every(render => render.sceneDigest === before.observation.sceneDigest), true);
    assert.equal(before.renders.every(render => Array.isArray(render.objects) && render.objects.includes('Body')), true);
    assert.equal(before.renders.every(render => Number.isSafeInteger(render.workspaceRevision) && render.workspaceRevision > 0), true);
    assert.equal(before.visual.defects.some(defect => defect.kind === 'faceted_surface' && defect.object === 'Body'), true);
    assert.equal(before.grounded.defects.some(defect => defect.kind === 'faceted_surface' && defect.object === 'Body'), true);
    assert.equal(before.repair.operations.some(operation => operation.op === 'shade_smooth' && operation.args.name === 'Body'), true);

    const repaired = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: before.observation.sceneDigest,
      operations: before.repair.operations
    });
    assert.equal(repaired.status, 'ok');
    assert.equal(repaired.observation.objects.find(item => item.name === 'Body')?.shadeSmooth, true);
    assert.notEqual(repaired.observation.sceneDigest, firstDigest);

    const after = await tools.application_visual_observe.execute({
      views: ['front', 'side', 'three-quarter']
    });
    assert.equal(after.visual.defects.some(defect => defect.kind === 'faceted_surface'), false);
    const comparison = compareVisualCandidates({ baseline: before.visual, candidate: after.visual });
    assert.equal(comparison.status, 'measured');
    assert.equal(after.observation.objects.find(item => item.name === 'Body')?.shadeSmooth, true);

    const exported = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
    });
    assert.equal(exported.status, 'ok');
    assert.equal(typeof exported.glb.sha256, 'string');
    assert.equal(exported.packaged?.status, 'packaged');
    const firstGlb = exported.glb.sha256;

    const replayExport = await tools.application_invoke.execute({
      applicationId: 'blender',
      expectedSceneDigest: exported.observation.sceneDigest,
      operations: [{ op: 'export_glb', args: { path: 'assets/application/export.glb' } }]
    });
    assert.equal(replayExport.glb.sha256, firstGlb);
    assert.equal(replayExport.observation.objects.filter(item => item.name === 'Body').length, 1);

    await rm(path.join(workspace, 'assets/application/export.glb'), { force: true });
    const roundTrip = path.join(workspace, 'round-trip');
    await mkdir(path.join(roundTrip, 'assets/application/persist'), { recursive: true });
    const persistFiles = await walkFiles(path.join(workspace, 'assets/application/persist'));
    for (const relative of persistFiles) {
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
      projectId,
      missionId,
      getMissionRunFence: () => project.fence
    }).map(tool => [tool.name, tool]));
    const reimported = await importer.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'import_mesh', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(reimported.status, 'ok');
    const importedMesh = reimported.observation.objects.find(item => item.type === 'MESH');
    assert.ok(importedMesh);
    assert.equal(importedMesh.vertices > 0, true);
    assert.equal(reimported.missionBinding.missionId, missionId);

    const chatTools = Object.fromEntries(createChatAssetTools({
      projectCoordinator: project.coordinator,
      projectId,
      bucket: project.bucket,
      getMissionRunFence: () => project.fence
    }).map(tool => [tool.name, tool]));
    const manifest = JSON.parse(await readFile(path.join(workspace, exported.packaged.manifestPath), 'utf8'));
    const stored = await chatTools.chat_asset_import_engine_manifest.execute({
      manifestPath: exported.packaged.manifestPath,
      manifestSha256: exported.packaged.manifestSha256
    });
    assert.equal(stored.status, 'candidate_stored');
    assert.equal(stored.sha256, firstGlb);
    assert.equal(stored.assetDna.schema, 'nyaninja.asset-dna/v1');
    assert.equal(stored.assetDna.revision.glbSha256, firstGlb);
    assert.equal(stored.chatAsset.path.startsWith('public/assets/'), true);
    const dnaFile = JSON.parse(await readFile(path.join(workspace, stored.dnaPath), 'utf8'));
    assert.equal(dnaFile.missionId, missionId);
    assert.equal(dnaFile.revision.versionId, stored.assetRevision.versionId);

    const duplicate = await chatTools.chat_asset_import_engine_manifest.execute({
      manifestPath: exported.packaged.manifestPath,
      manifestSha256: exported.packaged.manifestSha256
    });
    assert.equal(duplicate.status, 'candidate_stored');
    assert.equal(duplicate.assetId, stored.assetId);
    assert.equal((await project.coordinator.listProjectAssets()).filter(item => item.contentType === 'model/gltf-binary').length, 1);

    const studioAsset = chatAssetFromToolReceipts([{
      kind: 'tool', name: 'chat_asset_import_engine_manifest', status: 'ok', output: stored
    }]);
    assert.equal(studioAsset.sha256, firstGlb);
    assert.equal(studioAsset.assetId, stored.assetId);
    const studioPath = studioAsset.path.replace(/^public\//, '');
    assert.match(studioPath, /^assets\/[A-Za-z0-9_./-]+\.glb$/);
    assert.equal(manifest.glbSha256, firstGlb);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
