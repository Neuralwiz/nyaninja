import { decodeRaster, runRasterOps } from './game-asset-raster-tools.mjs';
import { inspectGameAssetPixels } from './game-asset-inspection.mjs';

const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;
export const SPRITE_DELIVERY_KINDS = new Set(['character', 'enemy', 'prop', 'vfx', 'icon']);
const DELIVERY_SUFFIX = '.cutout';

const fail = code => { throw new Error(code); };

/** Still-sprite bindings may omit animation fields; a partial animation binding is rejected before any paid call. */
export function assertCompleteGameAssetBinding(binding) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
      typeof binding.gameObjectId !== 'string' || !ID.test(binding.gameObjectId)) {
    fail('PROJECT_ASSET_BINDING_INVALID');
  }
  const animated = binding.animationState !== undefined || binding.sequenceId !== undefined || binding.frameIndex !== undefined;
  if (animated && (typeof binding.animationState !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(binding.animationState) ||
      typeof binding.sequenceId !== 'string' || !ID.test(binding.sequenceId) ||
      !Number.isSafeInteger(binding.frameIndex) || binding.frameIndex < 0 || binding.frameIndex >= 64)) {
    fail('PROJECT_ASSET_ANIMATION_BINDING_INVALID');
  }
  return binding;
}

export function isSpriteDeliveryAsset(asset) {
  return typeof asset?.assetId === 'string' && asset.assetId.endsWith(DELIVERY_SUFFIX) &&
    typeof asset?.path === 'string' && asset.path.endsWith('.cutout.png');
}

export function spriteDeliveryIdentity(asset) {
  const assetId = String(asset?.assetId ?? '');
  const path = String(asset?.path ?? '');
  if (!ID.test(assetId) || !path.startsWith('public/assets/')) fail('GAME_SPRITE_DELIVERY_SOURCE_INVALID');
  const deliveryId = (assetId.length <= 56 ? assetId : assetId.slice(0, 56)) + DELIVERY_SUFFIX;
  const deliveryPath = path.replace(/\.(?:png|jpe?g|webp|avif)$/i, '') + '.cutout.png';
  if (!ID.test(deliveryId) || deliveryPath.length > 220) fail('GAME_SPRITE_DELIVERY_ID_INVALID');
  return { assetId: deliveryId, path: deliveryPath };
}

export function needsSpriteDelivery(asset) {
  if (!asset || asset.scope === 'product' || isSpriteDeliveryAsset(asset)) return false;
  if (!SPRITE_DELIVERY_KINDS.has(asset.kind)) return false;
  if (asset.binding?.sequenceId) return false;
  return asset.contentType === 'image/jpeg' || /\.jpe?g$/i.test(asset.path ?? '');
}

/** Cut the flat key colour out of a generated sprite and return a trimmed transparent PNG. */
export async function createSpriteDeliveryPng(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1) fail('GAME_SPRITE_DELIVERY_SOURCE_INVALID');
  const processed = await runRasterOps(bytes, [{ op: 'cutout' }, { op: 'trim', margin: 2 }]);
  const image = await decodeRaster(processed.png);
  const report = inspectGameAssetPixels(image);
  if (report.issues.includes('NO_VISIBLE_PIXELS') || report.issues.includes('MAGENTA_KEY_BACKGROUND_REMAINS') ||
      report.alpha.transparentRatio < 0.02) {
    fail('GAME_SPRITE_DELIVERY_KEY_REMAINS');
  }
  return { png: processed.png, width: processed.width, height: processed.height, inspection: report };
}

function sourceMentions(content, webPath) {
  return typeof content === 'string' && (content.includes(webPath) || content.includes('public/' + webPath));
}

function sourceLoadsWithNyaKit(content) {
  return /\b(?:NyaKit\.)?load(?:Sprite|Animation|AtlasAnimation)\s*\(/.test(content);
}

/**
 * A keyed JPEG sprite may be drawn only through NyaKit, or replaced by its transparent delivery PNG.
 * Raw drawImage / Image.src of the keyed file is a delivery failure.
 */
export function keyedSpriteDrawnRaw({ asset, assets = [], workspaceFiles = [] } = {}) {
  if (!needsSpriteDelivery(asset)) return false;
  const webPath = asset.path.slice('public/'.length);
  const referencing = workspaceFiles.filter(file => sourceMentions(file?.content, webPath));
  if (!referencing.length) return false;
  const delivery = assets.find(candidate => isSpriteDeliveryAsset(candidate) &&
    candidate.binding?.gameObjectId === asset.binding?.gameObjectId &&
    candidate.path === spriteDeliveryIdentity(asset).path);
  if (delivery && workspaceFiles.some(file => sourceMentions(file?.content, delivery.path.slice('public/'.length)))) {
    return referencing.some(file => !sourceLoadsWithNyaKit(file.content) &&
      !sourceMentions(file.content, delivery.path.slice('public/'.length)));
  }
  return referencing.some(file => !sourceLoadsWithNyaKit(file.content));
}

async function readAssetBytes(bucket, projectId, asset) {
  if (typeof bucket?.get !== 'function' || typeof asset?.objectKey !== 'string' || !HASH.test(asset.sha256 ?? '')) {
    fail('GAME_SPRITE_DELIVERY_SOURCE_UNAVAILABLE');
  }
  const object = await bucket.get(asset.objectKey);
  if (!object || object.size !== asset.size || object.customMetadata?.sha256 !== asset.sha256 ||
      object.customMetadata?.projectId !== projectId) {
    fail('PROJECT_ASSET_OBJECT_INTEGRITY_FAILED');
  }
  return new Uint8Array(await object.arrayBuffer());
}

/** Store one transparent delivery PNG for a keyed still sprite. The original stays immutable. */
export async function ensureSpriteDelivery({ projectCoordinator, bucket, projectId, asset }) {
  if (!needsSpriteDelivery(asset)) return null;
  const identity = spriteDeliveryIdentity(asset);
  const existing = await projectCoordinator.getProjectAsset({ projectId, assetId: identity.assetId });
  if (existing?.path === identity.path && HASH.test(existing.sha256 ?? '')) {
    return { status: 'reused', assetId: existing.assetId, path: existing.path, sha256: existing.sha256,
      sourceAssetId: asset.assetId, sourceSha256: asset.sha256 };
  }
  const source = asset.objectKey ? asset : await projectCoordinator.getProjectAsset({ projectId, assetId: asset.assetId });
  const bytes = await readAssetBytes(bucket, projectId, source);
  const delivered = await createSpriteDeliveryPng(bytes);
  const saved = await projectCoordinator.putProjectAsset({
    projectId,
    assetId: identity.assetId,
    kind: asset.kind,
    role: String((asset.role || 'game sprite') + ' · transparent delivery').slice(0, 180),
    path: identity.path,
    binding: { gameObjectId: asset.binding.gameObjectId },
    contentType: 'image/png',
    bytes: delivered.png,
    expectedSha256: null
  });
  return { status: 'created', assetId: saved.assetId ?? identity.assetId, path: saved.path ?? identity.path,
    sha256: saved.sha256, width: delivered.width, height: delivered.height,
    sourceAssetId: asset.assetId, sourceSha256: asset.sha256 };
}

export async function ensureProjectSpriteDeliveries({ projectCoordinator, bucket, projectId, assets }) {
  const rows = Array.isArray(assets) ? assets : [];
  const results = [];
  for (const asset of rows) {
    if (!needsSpriteDelivery(asset)) continue;
    try {
      results.push(await ensureSpriteDelivery({ projectCoordinator, bucket, projectId, asset }));
    } catch (error) {
      results.push({ status: 'failed', sourceAssetId: asset.assetId,
        reason: /^[A-Z0-9_:-]{1,100}$/.test(String(error?.message ?? '')) ? error.message : 'GAME_SPRITE_DELIVERY_FAILED' });
    }
  }
  return results;
}
