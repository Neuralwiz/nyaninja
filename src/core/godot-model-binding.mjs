import { createHash } from 'node:crypto';
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';
import { namedProjectMatchesOpenProject } from './chat-asset-bind.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const glb = 'model/gltf-binary';
const refused = reason => ({ status: 'not_run', reason, continueMission: true, gameplay: 'not_run' });

// Only validated identifiers enter the resource text. Keep placement, transforms
// and gameplay logic in the owning scene, outside this create-only resource.
function packedScene(id, source, digest, path) {
  return `[gd_scene load_steps=2 format=3]

[ext_resource type="PackedScene" path="res://${path}" id="1_model"]

[node name="${id}" type="Node3D"]
metadata/nyaninja_source = "${source}"
metadata/nyaninja_sha256 = "${digest}"

[node name="Model" parent="." instance=ExtResource("1_model")]
`;
}

export async function bindGodotModel({ projectId, project, candidateId, candidateSha256,
  files, assets, coordinator, readBytes, getMissionRunFence, beforeGodotBind }) {
  const config = files.find(file => file.path === 'project.godot');
  if (!config) return refused('GODOT_PROJECT_MISSING');
  const name = config.content?.match(/^\s*config\/name\s*=\s*"([^"\n]+)"/m)?.[1] ?? '';
  if (!namedProjectMatchesOpenProject(project, name) &&
      String(project).trim().toLowerCase() !== name.toLowerCase()) return refused('CHAT_ASSET_PROJECT_MISMATCH');
  if (typeof candidateId !== 'string' || !/^candidate-[a-f0-9]{32}$/.test(candidateId) ||
      typeof candidateSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(candidateSha256)) {
    return { ...refused('GODOT_EXACT_CANDIDATE_REQUIRED'), next: 'Pass candidateId and candidateSha256 from the stored candidate receipt.' };
  }
  if (!readBytes || !coordinator.getWorkspaceReferenceSnapshot || !coordinator.getProjectAsset || !coordinator.writeWorkspaceFile) return refused('CHAT_ASSET_BIND_ADAPTERS_MISSING');
  const objectKey = 'projects/' + projectId + '/assets/' + candidateSha256;
  const matches = row => row?.projectId === projectId && row.kind === 'model' &&
    row.contentType === glb && row.sha256 === candidateSha256 && row.objectKey === objectKey;
  const source = await coordinator.getProjectAsset({ projectId, assetId: candidateId });
  if (!matches(source) || source.scope !== 'product' || source.assetId !== candidateId ||
      source.path !== 'public/assets/' + candidateId + '.glb') return refused('GODOT_CANDIDATE_MISMATCH');

  const assetId = 'game-' + hash(candidateId + ':' + candidateSha256).slice(0, 32);
  const path = 'public/assets/' + assetId + '-' + candidateSha256 + '.glb';
  const scenePath = 'scenes/nyaninja/' + assetId + '.tscn';
  const content = packedScene(assetId, candidateId, candidateSha256, path);
  const scene = files.find(file => file.path === scenePath);
  const alias = assets.find(row => row.assetId === assetId);
  const validAlias = row => matches(row) && row.assetId === assetId && row.path === path &&
    row.scope === 'game' && row.binding?.gameObjectId === assetId && row.size === source.size;
  if ((scene && scene.content !== content) || files.some(file => file.path === path) ||
      assets.some(row => row.path === path && row.assetId !== assetId) ||
      (alias && !validAlias(alias))) return refused('GODOT_BIND_CONFLICT');

  const bytes = await readBytes(source);
  if (bytes.length !== source.size || hash(bytes) !== candidateSha256) return refused('CHAT_ASSET_HASH_MISMATCH');
  const doctor = inspectChatAssetGlb(bytes, { profile: 'generic' });
  if (doctor.status !== 'passed') return refused('CHAT_ASSET_DOCTOR_FAILED');

  // Storage and workspace have separate transactions. A retry can reuse a
  // committed alias after a failed scene write, never replace an edited scene.
  const blocked = await beforeGodotBind?.(source);
  if (blocked) return blocked;
  let mutation = false;
  try {
    if (!alias) {
      mutation = true;
      await coordinator.putProjectAsset({ projectId, assetId, path, kind: 'model', scope: 'game',
        role: 'Godot model from ' + candidateId, contentType: glb, binding: { gameObjectId: assetId },
        bytes, expectedSha256: null });
    }
    if (!validAlias(await coordinator.getProjectAsset({ projectId, assetId }))) {
      return { ...refused('GODOT_ALIAS_MISMATCH'), mutation };
    }
    if (!scene) {
      mutation = true;
      await coordinator.writeWorkspaceFile({ path: scenePath, content, mode: 'create', expectedSha256: null,
        ...(getMissionRunFence ? { missionRunFence: getMissionRunFence() } : {}) });
    }
    const current = await coordinator.getWorkspaceReferenceSnapshot();
    if (!current.files.some(file => file.path === scenePath && file.content === content) ||
        !current.files.some(file => file.path === config.path && file.content === config.content)) {
      return { ...refused('GODOT_BIND_READBACK_MISMATCH'), mutation };
    }
  } catch (error) {
    if (!mutation || /FENCE|LEASE/.test(error.message)) throw error;
    return { ...refused('GODOT_BIND_WRITE_UNCONFIRMED'), mutation, next: 'Inspect the workspace and retry the same candidate and hash.' };
  }
  const resource = 'res://' + scenePath;
  return { status: 'bound', mutation, continueMission: true, gameplay: 'not_run',
    chatAsset: { assetId: candidateId, sha256: candidateSha256, path: source.path, doctor: doctor.status },
    bind: { engine: 'godot', assetId, gameObjectId: assetId, path, sha256: candidateSha256,
      sourceAssetId: candidateId, resource, sceneSha256: hash(content), placement: 'not_run', gameplay: 'not_run' },
    next: 'Inspect the intended game scene. Instance ' + resource + ' there with workspace_apply_edits, then run project_build and verify gameplay separately.' };
}
