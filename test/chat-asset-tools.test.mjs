import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createChatAssetTools } from '../src/core/chat-asset-tools.mjs';

import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const digest = value => createHash('sha256').update(value).digest('hex');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

test('required Blender engine is available for manifest recovery', () => {
  if (process.env.NYANINJA_REQUIRE_BLENDER === '1') {
    assert.equal(blenderAvailable, true, 'Required Blender engine unavailable; manifest recovery cannot be verified');
  }
});

function memoryCoordinator() {
  const files = new Map();
  const assets = new Map();
  const blobs = new Map();
  return {
    files, assets, blobs,
    coordinator: {
      listProjectAssets: async () => [...assets.values()],
      getProjectAsset: async ({ assetId }) => assets.get(assetId) ?? null,
      putProjectAsset: async input => {
        const row = { ...input, sha256: digest(input.bytes), objectKey: input.assetId, contentType: input.contentType, version: 1 };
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
    bucket: { get: async key => ({ arrayBuffer: async () => Uint8Array.from(blobs.get(key)).buffer }) }
  };
}

test('engine manifest import stores a Blender GLB with DNA and Studio chatAsset', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-import-'));
  try {
    const localBlender = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const app = Object.fromEntries(createApplicationBridgeTools({ localBlender, projectId: 'import-project' }).map(tool => [tool.name, tool]));
    const constructed = await app.application_invoke.execute({
      applicationId: 'blender',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [0, 0, 0.5], scale: [0.8, 0.4, 0.5] } },
        { op: 'add_material', args: { name: 'Plate', object: 'Hull', color: [0.2, 0.22, 0.25], roughness: 0.4, metallic: 0.6 } },
        { op: 'add_armature', args: { name: 'Rig', bones: [{ name: 'root', head: [0, 0, 0.1], tail: [0, 0, 0.7] }] } },
        { op: 'bind_mesh', args: { mesh: 'Hull', armature: 'Rig' } },
        { op: 'add_action', args: { armature: 'Rig', name: 'Idle', keyframes: [
          { bone: 'root', frame: 1, rotation: [0, 0, 0] },
          { bone: 'root', frame: 12, rotation: [0.1, 0, 0] }
        ] } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    });
    assert.equal(constructed.status, 'ok', JSON.stringify(constructed).slice(0, 12000));
    assert.equal(constructed.packaged.status, 'packaged');

    const memory = memoryCoordinator();
    const copyTree = async relative => {
      const source = path.join(workspace, relative);
      const content = await readFile(source, 'utf8');
      await memory.coordinator.writeWorkspaceFile({ path: relative, content });
    };
    await copyTree(constructed.packaged.manifestPath);
    const manifest = JSON.parse(await readFile(path.join(workspace, constructed.packaged.manifestPath), 'utf8'));
    for (const chunk of manifest.chunks) await copyTree(chunk.path);
    await copyTree('assets/application/persist/blend-manifest.json');

    const tools = createChatAssetTools({
      projectId: 'import-project',
      projectCoordinator: memory.coordinator,
      bucket: memory.bucket,
      getMissionRunFence: () => ({ missionId: 'mission-import' })
    });
    const imported = await tools.find(tool => tool.name === 'chat_asset_import_engine_manifest').execute({
      manifestPath: constructed.packaged.manifestPath,
      manifestSha256: constructed.packaged.manifestSha256,
      sceneDigest: constructed.sceneDigest,
      blendSha256: constructed.blendSha256
    });
    assert.equal(imported.status, 'candidate_stored');
    assert.equal(imported.chatAsset.sha256, constructed.glb.sha256);
    assert.equal(imported.assetDna.schema, 'nyaninja.asset-dna/v1');
    assert.equal(imported.independentVerification, 'not_run');
    assert.equal(imported.assetRevision.glbSha256, constructed.glb.sha256);
    assert.equal(memory.files.has(imported.dnaPath), true);

    // Exercise the real importer through Operator without a prior export receipt.
    const registry = new ToolRegistry().register(tools.find(tool => tool.name === 'chat_asset_import_engine_manifest'));
    let turn = 0;
    const recovered = await runAgent({
      runId: 'real-manifest-recovery', goal: 'Import existing model', registry,
      authorizeTool: async () => ({ allowed: true }),
      answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
      policy: runPolicy({ maxSteps: 3, maxToolCalls: 4 }),
      model: { complete: async () => ++turn === 1
        ? { kind: 'tool_calls', calls: [{ id: 'recover-1', name: 'chat_asset_import_engine_manifest', arguments: {
          manifestPath: constructed.packaged.manifestPath, manifestSha256: constructed.packaged.manifestSha256
        } }] }
        : { kind: 'final', text: 'Import completed.' } }
    });
    assert.ok(recovered.receipts.some(row => row.name === 'chat_asset_import_engine_manifest' &&
      row.status === 'ok' && row.output?.chatAsset?.sha256 === constructed.glb.sha256));

    const duplicate = await tools.find(tool => tool.name === 'chat_asset_import_engine_manifest').execute({
      manifestPath: constructed.packaged.manifestPath,
      manifestSha256: constructed.packaged.manifestSha256
    });
    assert.equal(duplicate.status, 'candidate_stored');
    assert.equal(duplicate.assetId, imported.assetId);

    const revised = await app.application_invoke.execute({
      applicationId: 'blender',
      operations: [
        { op: 'transform', args: { name: 'Hull', scale: [0.9, 0.42, 0.52] } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    });
    await copyTree(revised.packaged.manifestPath);
    const revisedManifest = JSON.parse(await readFile(path.join(workspace, revised.packaged.manifestPath), 'utf8'));
    for (const chunk of revisedManifest.chunks) await copyTree(chunk.path);
    const child = await tools.find(tool => tool.name === 'chat_asset_import_engine_manifest').execute({
      manifestPath: revised.packaged.manifestPath,
      manifestSha256: revised.packaged.manifestSha256,
      baselineId: imported.assetId,
      sceneDigest: revised.sceneDigest,
      blendSha256: revised.blendSha256
    });
    assert.equal(child.status, 'candidate_stored');
    assert.equal(child.assetRevision.parentVersionId, imported.assetRevision.versionId);
    assert.notEqual(child.sha256, imported.sha256);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('invalid GLB import fails closed', async () => {
  const memory = memoryCoordinator();
  const bytes = Buffer.from('xxxx');
  const encoded = bytes.toString('base64');
  await memory.coordinator.writeWorkspaceFile({ path: 'assets/construction/bad/chunk-000.txt', content: encoded });
  const tools = createChatAssetTools({
    projectId: 'import-project',
    projectCoordinator: memory.coordinator,
    bucket: memory.bucket
  });
  const result = await tools.find(tool => tool.name === 'chat_asset_import_chunks').execute({
    chunks: [{ path: 'assets/construction/bad/chunk-000.txt', sha256: digest(encoded) }],
    glbSha256: digest(bytes)
  });
  assert.equal(result.status, 'failed');
});
