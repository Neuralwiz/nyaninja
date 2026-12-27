/**
 * Bind a stored Blender/GLB revision to Asset DNA using the existing project
 * asset identity. This is derived identity, not a second store.
 */
import { readGlb } from '../../demo/studio/asset3d/asset-gltf-core.js';
import { deriveAssetDNA } from './asset-dna.mjs';
import { inspectMotion } from './motion-inspector.mjs';
import { verifyAssetRevision } from './asset-verifier.mjs';

const sha = async bytes => Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  value => value.toString(16).padStart(2, '0')
).join('');

function identityGraph(bytes) {
  const { doc } = readGlb(bytes);
  return {
    schema: 'nyaninja/blender-glb-identity/v1',
    nodes: (doc.nodes ?? []).map(node => node?.name ?? null),
    meshes: (doc.meshes ?? []).map(mesh => mesh?.name ?? null),
    materials: (doc.materials ?? []).map(material => material?.name ?? null),
    skins: (doc.skins ?? []).map(skin => ({
      joints: Array.isArray(skin?.joints) ? [...skin.joints] : [],
      skeleton: Number.isInteger(skin?.skeleton) ? skin.skeleton : null
    })),
    animations: (doc.animations ?? []).map(clip => clip?.name ?? null)
  };
}

export async function bindStoredGlbDna({
  projectId,
  assetId,
  bytes,
  parentVersionId = null,
  validateBytes = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId || typeof assetId !== 'string' || !assetId) {
    throw new Error('ASSET_IDENTITY_INVALID');
  }
  const copy = new Uint8Array(bytes).slice();
  const graph = identityGraph(copy);
  const graphJson = JSON.stringify(graph);
  const glbSha256 = await sha(copy);
  const graphSha256 = await sha(new TextEncoder().encode(graphJson));
  const versionId = await sha(new TextEncoder().encode(JSON.stringify([
    projectId, assetId, parentVersionId, graphSha256, glbSha256
  ])));
  const revision = Object.freeze({
    projectId, assetId, versionId, parentVersionId, graphSha256, glbSha256
  });
  const candidate = { revision, graphJson, bytes: copy };
  const dna = await deriveAssetDNA(candidate);
  const format = await verifyAssetRevision(candidate, validateBytes);
  let motion;
  try {
    motion = { ...inspectMotion(copy), revision: { ...revision } };
  } catch (error) {
    motion = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 160), revision: { ...revision } };
  }
  return Object.freeze({
    schema: 'nyaninja/stored-glb-dna/v1',
    revision,
    graph,
    graphJson,
    dna,
    format,
    motion,
    independentVerification: format.status === 'passed' ? 'passed' : format.status
  });
}
