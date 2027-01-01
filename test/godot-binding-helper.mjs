import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createChatAssetTools } from '../src/core/chat-asset-tools.mjs';
import { createDurableObjectProjectAssetStore } from '../src/core/durable-object-project-asset-store.mjs';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';
import { godotBuildInputs } from '../src/runner/project-binary-assets.mjs';
import { projectMutation } from '../src/runner/project-outcome.mjs';

export async function setupBinding(bytes, beforeGodotBind, engineFiles) {
  const projectId = 'c'.repeat(32);
  const rows = new Map(), objects = new Map();
  const storage = { transactionSync: fn => fn(), kv: {
    get: key => structuredClone(rows.get(key)),
    put: (key, value) => rows.set(key, structuredClone(value)),
    list: ({ prefix }) => [...rows].filter(([key]) => key.startsWith(prefix)).values()
  } };
  const bucket = {
    get: key => objects.get(key), head: key => objects.get(key),
    put: (key, data, { customMetadata }) => objects.set(key, {
      customMetadata, size: data.length, arrayBuffer: () => new Uint8Array(data).buffer
    })
  };
  const store = createDurableObjectProjectAssetStore({ storage, projectId, bucket });
  const workspace = createDurableObjectProjectWorkspaceStore({ storage });
  const coordinator = {
    getWorkspaceReferenceSnapshot: () => workspace.getReferenceSnapshot(),
    readWorkspaceFile: input => workspace.readFile(input),
    writeWorkspaceFile: input => workspace.writeFile(input),
    getProjectAsset: input => store.getAsset(input),
    putProjectAsset: input => store.putAsset(input),
    listProjectAssets: () => store.listAssets()
  };
  const tools = Object.fromEntries(createChatAssetTools({ projectCoordinator: coordinator, projectId, bucket, beforeGodotBind })
    .map(tool => [tool.name, tool.execute]));
  const create = (path, content) => workspace.writeFile({ path, content, mode: 'create' });
  await create('project.godot', 'config_version=5\n[application]\nconfig/name="Citadel"\n');
  let imported;
  if (engineFiles) {
    const manifestPath = 'assets/construction/' + createHash('sha256').update(bytes).digest('hex') + '/manifest.json';
    const manifest = await create(manifestPath, engineFiles.get(manifestPath));
    for (const { path } of JSON.parse(engineFiles.get(manifestPath)).chunks) {
      await create(path, engineFiles.get(path));
    }
    imported = await tools.chat_asset_import_engine_manifest({ manifestPath, manifestSha256: manifest.sha256 });
    assert.equal(imported.sha256, createHash('sha256').update(bytes).digest('hex'));
  } else {
    const payloadPath = 'assets/model.b64';
    const payload = await create(payloadPath, Buffer.from(bytes).toString('base64'));
    imported = await tools.chat_asset_import_candidate({ payloadPath, payloadSha256: payload.sha256 });
  }
  assert.equal(imported.status, 'candidate_stored', JSON.stringify(imported).slice(0, 400));
  assert.equal(imported.godotBinding.candidateId, imported.assetId);
  assert.equal(imported.godotBinding.candidateSha256, imported.sha256);
  const bind = overrides => tools.chat_asset_bind({ brief: 'Bind model', project: 'Citadel',
    candidateId: imported.assetId, candidateSha256: imported.sha256, ...overrides });
  const hydrate = async () => godotBuildInputs(coordinator, bucket, projectId,
    (await workspace.getReferenceSnapshot()).files, 'game');
  return { bind, hydrate, workspace, store, coordinator, imported, objects, create };
}

export const changed = output => projectMutation({ kind: 'tool', status: 'ok', name: 'chat_asset_bind', output });

export async function checkGodotBinding(bytes, directory, godot) {
  const { bind, hydrate, workspace } = await setupBinding(bytes);
  const result = await bind();
  assert.ok(result.bind, JSON.stringify(result));
  const { assets } = await hydrate();
  assert.equal(assets.length, 1);
  assert.deepEqual(Buffer.from(assets[0].contentBase64, 'base64'), bytes);
  for (const file of [...(await workspace.getReferenceSnapshot()).files, ...assets]) {
    const target = join(directory, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content ?? Buffer.from(file.contentBase64, 'base64'));
  }
  await writeFile(join(directory, 'check.gd'), `extends SceneTree
func _initialize():
    var scene = load("${result.bind.resource}").instantiate()
    root.add_child(scene)
    var meshes = scene.find_children("*", "MeshInstance3D", true, false)
    var rigs = scene.find_children("*", "Skeleton3D", true, false)
    var players = scene.find_children("*", "AnimationPlayer", true, false)
    if meshes.size() and meshes[0].mesh and rigs.size() and rigs[0].get_bone_count() >= 2 and players.size() and players[0].has_animation("Attack"):
        print("BOUND_ATTACK_OK")
    quit()
`);
  const run = args => execFileSync(godot, ['--headless', '--path', directory, ...args],
    { timeout: 60000, encoding: 'utf8' });
  run(['--import']);
  assert.match(run(['--script', 'res://check.gd']), /BOUND_ATTACK_OK/);
  return Buffer.from(assets[0].contentBase64, 'base64');
}
