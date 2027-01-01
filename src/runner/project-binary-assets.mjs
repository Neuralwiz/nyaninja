import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { referencedProjectAssetPaths } from '../core/project-asset-audit.mjs';
import { canonicalJson } from '../core/journal.mjs';

export const MAX_PROJECT_BINARY_ASSET_IMPORT_BYTES = 8 * 1024 * 1024;
const MAX_PROJECT_BINARY_ASSET_IMPORT_FILES = 100;


/** Stable identity for the exact binary inputs copied into the build sandbox. Workspace revisions
 * do not advance for every R2 object update, so the build cache must bind to these content hashes too. */
export function projectBinaryAssetInputDigest(assets) {
  if (!Array.isArray(assets)) throw new Error('PROJECT_BINARY_ASSET_DIGEST_INPUT_INVALID');
  const rows = [...assets].sort((a, b) => {
    const left = String(a?.path ?? ''), right = String(b?.path ?? '');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const digest = createHash('sha256');
  if (typeof assets.inventoryDigest === 'string' && /^[a-f0-9]{64}$/.test(assets.inventoryDigest)) {
    digest.update(assets.inventoryDigest, 'utf8');
    digest.update('\n');
  }
  for (const asset of rows) {
    if (typeof asset?.path !== 'string' ||
        !/^public\/assets\/[A-Za-z0-9._/-]+$/.test(asset.path) ||
        asset.path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
        typeof asset?.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) {
      throw new Error('PROJECT_BINARY_ASSET_DIGEST_INPUT_INVALID');
    }
    digest.update(asset.path, 'utf8');
    digest.update('\0');
    digest.update(asset.sha256, 'utf8');
    digest.update('\n');
  }
  return digest.digest('hex');
}

export function computeAssetInventoryDigest(scopedAssets) {
  // The cache binds to the complete selected-scope inventory, including unreferenced metadata,
  // because the final audit reports those rows too. Other project scopes stay isolated.
  const inventory = scopedAssets.map(asset => ({
    assetId: asset?.assetId ?? null, kind: asset?.kind ?? null, role: asset?.role ?? null,
    path: asset?.path ?? null, binding: asset?.binding ?? null, contentType: asset?.contentType ?? null,
    sha256: asset?.sha256 ?? null, size: Number.isSafeInteger(asset?.size) ? asset.size : null,
    scope: asset?.scope ?? 'game', version: Number.isSafeInteger(asset?.version) ? asset.version : null
  }));
  inventory.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return createHash('sha256').update(canonicalJson(inventory)).digest('hex');
}

export async function loadProjectBinaryAssetsForExecution(projectCoordinator, bucket, projectId, {
  workspaceFiles = null,
  assetScope = 'game',
  includeUnreferencedModels = false,
  maxTotalBytes = MAX_PROJECT_BINARY_ASSET_IMPORT_BYTES
} = {}) {
  if (typeof bucket?.get !== 'function') throw new Error('PROJECT_ASSET_BUCKET_NOT_CONFIGURED');
  if (!['game', 'product', 'all'].includes(assetScope)) throw new Error('PROJECT_BINARY_ASSET_SCOPE_INVALID');
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
      typeof projectCoordinator?.listProjectAssets !== 'function') {
    throw new Error('PROJECT_BINARY_ASSET_METADATA_INVALID');
  }
  const listed = await projectCoordinator.listProjectAssets({ projectId });
  if (!Array.isArray(listed) || listed.some(asset => asset?.scope !== undefined && !['game', 'product'].includes(asset.scope))) {
    throw new Error('PROJECT_BINARY_ASSET_METADATA_INVALID');
  }

  // Product/web art shares the durable inventory, but must never leak into a game build.
  // When a source snapshot is available, hydrate only exact asset paths it actually references;
  // stale and unused art must not consume the build transfer budget or shadow current assets.
  const referencedPaths = Array.isArray(workspaceFiles) ? referencedProjectAssetPaths(workspaceFiles) : null;
  const scopedAssets = listed.filter(asset => assetScope === 'all' ||
    (assetScope === 'product' ? asset?.scope === 'product' : asset?.scope !== 'product'));
  const assets = scopedAssets.filter(asset => {
    if (!referencedPaths || referencedPaths.has(asset?.path)) return true;
    return includeUnreferencedModels === true && asset?.contentType === 'model/gltf-binary';
  });
  if (assets.length > MAX_PROJECT_BINARY_ASSET_IMPORT_FILES) {
    throw new Error('PROJECT_BINARY_ASSET_IMPORT_LIMIT_EXCEEDED');
  }
  const extensions = Object.freeze({
    'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'], 'image/avif': ['avif'],
    'model/gltf-binary': ['glb'], 'audio/mpeg': ['mp3'], 'audio/ogg': ['ogg'],
    'audio/wav': ['wav'], 'video/mp4': ['mp4'], 'font/woff2': ['woff2']
  });
  const output = [];
  const paths = new Set();
  const ids = new Set();
  let totalBytes = 0;
  for (const asset of assets) {
    const expectedObjectKey = typeof asset?.sha256 === 'string'
      ? 'projects/' + projectId + '/assets/' + asset.sha256 : '';
    const allowedExtensions = extensions[asset?.contentType];
    const extension = typeof asset?.path === 'string' ? asset.path.split('.').pop().toLowerCase() : '';
    const scopeMatches = asset?.scope === undefined
      ? assetScope !== 'product'
      : ['game', 'product'].includes(asset.scope) && (assetScope === 'all' || asset.scope === assetScope);
    if (!asset || typeof asset.assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(asset.assetId) ||
        typeof asset.path !== 'string' || asset.path.length > 220 ||
        !/^public\/assets\/[A-Za-z0-9._/-]+$/.test(asset.path) ||
        asset.path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
        !allowedExtensions?.includes(extension) ||
        typeof asset.objectKey !== 'string' || asset.objectKey !== expectedObjectKey ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 24 * 1024 * 1024 ||
        !scopeMatches) {
      throw new Error('PROJECT_BINARY_ASSET_METADATA_INVALID');
    }
    if (ids.has(asset.assetId) || paths.has(asset.path)) {
      throw new Error('PROJECT_BINARY_ASSET_DUPLICATE_IDENTITY');
    }
    ids.add(asset.assetId);
    paths.add(asset.path);
    totalBytes += asset.size;
    if (totalBytes > maxTotalBytes) {
      throw new Error('PROJECT_BINARY_ASSET_IMPORT_LIMIT_EXCEEDED');
    }
    const object = await bucket.get(asset.objectKey);
    if (!object || object.size !== asset.size || object.customMetadata?.sha256 !== asset.sha256 ||
        object.customMetadata?.projectId !== projectId) {
      throw new Error('PROJECT_BINARY_ASSET_OBJECT_INTEGRITY_FAILED');
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== asset.size || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
      throw new Error('PROJECT_BINARY_ASSET_HASH_MISMATCH');
    }
    output.push({ path: asset.path, sha256: asset.sha256, contentBase64: Buffer.from(bytes).toString('base64') });
  }
  Object.defineProperty(output, 'inventoryDigest', {
    value: computeAssetInventoryDigest(scopedAssets),
    enumerable: false
  });
  return output;
}

// Keep Godot paths relative to /workspace. The text snapshot is authoritative
// for source files, and a binary must never shadow one of them.
export async function godotBuildInputs(coordinator, bucket, projectId, workspaceFiles, assetScope) {
  const references = referencedProjectAssetPaths(workspaceFiles);
  if (!references.size) return { assets: [], digest: null };
  const assets = await loadProjectBinaryAssetsForExecution(coordinator, bucket, projectId, { workspaceFiles, assetScope });
  // Generated PackedScenes pin the GLB by content even if the inventory row
  // is subsequently deleted or replaced with another internally valid object.
  for (const path of references) {
    const pin = /^public\/assets\/game-[a-f0-9]{32}-([a-f0-9]{64})\.glb$/.exec(path);
    if (pin && !assets.some(asset => asset.path === path && asset.sha256 === pin[1])) {
      throw new Error('GODOT_BOUND_MODEL_MISMATCH');
    }
  }
  const paths = new Set(workspaceFiles.map(file => file.path));
  if (assets.some(asset => paths.has(asset.path))) throw new Error('GODOT_WORKSPACE_ASSET_PATH_COLLISION');
  return { assets, digest: assets.length ? projectBinaryAssetInputDigest(assets) : null };
}
