import { createHash } from 'node:crypto';

const MAX_ASSETS = 400;
const MAX_ASSET_BYTES = 24 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const KINDS = new Set(['character','enemy','environment','tileset','prop','vfx','ui','portrait','icon','background','audio','model','font','video']);
const TYPES = Object.freeze({
  'image/png': { ext: ['png'], magic: bytes => bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v) },
  'image/jpeg': { ext: ['jpg','jpeg'], magic: bytes => bytes.length >= 3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255 },
  'image/webp': { ext: ['webp'], magic: bytes => ascii(bytes,0,4)==='RIFF' && ascii(bytes,8,4)==='WEBP' },
  'image/avif': { ext: ['avif'], magic: bytes => ascii(bytes,4,4)==='ftyp' && /^(avif|avis)$/.test(ascii(bytes,8,4)) },
  'model/gltf-binary': { ext: ['glb'], magic: bytes => ascii(bytes,0,4)==='glTF' && bytes.length>=12 && new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4,true)===2 },
  'audio/mpeg': { ext: ['mp3'], magic: bytes => ascii(bytes,0,3)==='ID3' || (bytes.length>1 && bytes[0]===255 && (bytes[1]&224)===224) },
  'audio/ogg': { ext: ['ogg'], magic: bytes => ascii(bytes,0,4)==='OggS' },
  'audio/wav': { ext: ['wav'], magic: bytes => ascii(bytes,0,4)==='RIFF' && ascii(bytes,8,4)==='WAVE' },
  'video/mp4': { ext: ['mp4'], magic: bytes => ascii(bytes,4,4)==='ftyp' },
  'font/woff2': { ext: ['woff2'], magic: bytes => ascii(bytes,0,4)==='wOF2' }
});
const fail = code => { throw new Error(code); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function ascii(bytes, offset, length) {
  if (bytes.length < offset + length) return '';
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}
function validateAssetPath(path, contentType) {
  if (typeof path !== 'string' || path.length > 220 || !path.startsWith('public/assets/') ||
      path.includes('\\') || !/^[A-Za-z0-9._/-]+$/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    fail('PROJECT_ASSET_PATH_INVALID');
  }
  const extension = path.split('.').pop().toLowerCase();
  if (!TYPES[contentType]?.ext.includes(extension)) fail('PROJECT_ASSET_EXTENSION_MISMATCH');
  return path;
}
function validateBinding(binding) {
  if (binding === undefined || binding === null) return null;
  if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
      Object.keys(binding).some(key => !['gameObjectId','animationState','sequenceId','frameIndex','pivot'].includes(key)) ||
      typeof binding.gameObjectId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(binding.gameObjectId)) {
    fail('PROJECT_ASSET_BINDING_INVALID');
  }
  const animated = binding.animationState !== undefined || binding.sequenceId !== undefined || binding.frameIndex !== undefined;
  if (animated && (typeof binding.animationState !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(binding.animationState) ||
      typeof binding.sequenceId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(binding.sequenceId) ||
      !Number.isSafeInteger(binding.frameIndex) || binding.frameIndex < 0 || binding.frameIndex >= 64)) {
    fail('PROJECT_ASSET_ANIMATION_BINDING_INVALID');
  }
  if (binding.pivot !== undefined && (!binding.pivot || typeof binding.pivot !== 'object' || Array.isArray(binding.pivot) ||
      Object.keys(binding.pivot).some(key => !['x','y'].includes(key)) ||
      !Number.isFinite(binding.pivot.x) || !Number.isFinite(binding.pivot.y) ||
      binding.pivot.x < 0 || binding.pivot.x > 1 || binding.pivot.y < 0 || binding.pivot.y > 1)) {
    fail('PROJECT_ASSET_BINDING_PIVOT_INVALID');
  }
  return structuredClone(binding);
}
function validateMetadata({ assetId, kind, role, path, contentType, bytes, binding, scope }) {
  if (typeof assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(assetId)) fail('PROJECT_ASSET_ID_INVALID');
  if (!KINDS.has(kind)) fail('PROJECT_ASSET_KIND_INVALID');
  if (!['game','product'].includes(scope)) fail('PROJECT_ASSET_SCOPE_INVALID');
  if (scope === 'product' && binding != null) fail('PROJECT_PRODUCT_ASSET_BINDING_INVALID');
  if (typeof role !== 'string' || !role.trim() || role.length > 180) fail('PROJECT_ASSET_ROLE_INVALID');
  if (!Object.hasOwn(TYPES, contentType)) fail('PROJECT_ASSET_CONTENT_TYPE_UNSUPPORTED');
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_ASSET_BYTES) fail('PROJECT_ASSET_SIZE_INVALID');
  if (!TYPES[contentType].magic(bytes)) fail('PROJECT_ASSET_CONTENT_SIGNATURE_INVALID');
  validateAssetPath(path, contentType);
}
function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function') fail('PROJECT_ASSET_STORAGE_INVALID');
}
function validateBucket(bucket) {
  if (typeof bucket?.put !== 'function' || typeof bucket?.head !== 'function') fail('PROJECT_ASSET_BUCKET_NOT_CONFIGURED');
}
function clone(value) { return structuredClone(value); }

/**
 * Binary bytes live in R2; project ownership, path mapping, revisions and CAS metadata
 * remain in the existing per-project SQLite Durable Object.
 */
export function createDurableObjectProjectAssetStore({ storage, bucket, projectId, prefix = 'nyaninja:assets:' } = {}) {
  validateStorage(storage);
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId)) fail('PROJECT_ASSET_PROJECT_ID_INVALID');
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 140) fail('PROJECT_ASSET_PREFIX_INVALID');
  const key = suffix => prefix + suffix;
  const assetKey = id => key('asset:' + encodeURIComponent(id));
  const pathKey = path => key('path:' + encodeURIComponent(path));
  const historyPrefix = id => key('history:' + encodeURIComponent(id) + ':');
  const historyKey = (id, version) => historyPrefix(id) + String(version).padStart(8,'0');
  const metaKey = key('meta');

  return Object.freeze({
    async listAssets() {
      const rows = storage.kv.list({ prefix: key('asset:') });
      return Array.from(rows, ([, row]) => row).filter(row => row && row.deleted !== true)
        .map(row => clone(row)).sort((a,b) => a.assetId.localeCompare(b.assetId));
    },
    async getAsset({ assetId } = {}) {
      if (typeof assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(assetId)) fail('PROJECT_ASSET_ID_INVALID');
      const row = storage.kv.get(assetKey(assetId));
      return !row || row.deleted ? null : clone(row);
    },
    async getAssetRevision({ assetId, version } = {}) {
      if (typeof assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(assetId)) fail('PROJECT_ASSET_ID_INVALID');
      if (!Number.isSafeInteger(version) || version < 1) fail('PROJECT_ASSET_VERSION_INVALID');
      const row = storage.kv.get(historyKey(assetId, version));
      return row ? clone(row) : null;
    },
    async getAssetByPath({ path } = {}) {
      const indexed = storage.kv.get(pathKey(path));
      if (!indexed || indexed.deleted === true || typeof indexed.assetId !== 'string') return null;
      return this.getAsset({ assetId: indexed.assetId });
    },
    async putAsset({ assetId, kind, role, path, contentType, bytes, binding = null, scope = 'game', expectedSha256 = null } = {}) {
      validateBucket(bucket);
      validateMetadata({ assetId, kind, role, path, contentType, bytes, binding, scope });
      if (expectedSha256 !== null && (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256))) {
        fail('PROJECT_ASSET_EXPECTED_HASH_INVALID');
      }
      const digest = sha256(bytes);
      const objectKey = 'projects/' + projectId + '/assets/' + digest;
      const current = storage.kv.get(assetKey(assetId));
      const exists = Boolean(current && !current.deleted);
      if ((exists ? current.sha256 : null) !== expectedSha256) fail('PROJECT_ASSET_CONCURRENT_MODIFICATION');
      if (exists && (current.scope ?? 'game') !== scope) fail('PROJECT_ASSET_SCOPE_IMMUTABLE');
      const occupied = storage.kv.get(pathKey(path));
      if (occupied && occupied.deleted !== true && occupied.assetId !== assetId) fail('PROJECT_ASSET_PATH_ALREADY_CLAIMED');

      const existingObject = await bucket.head(objectKey);
      if (existingObject) {
        if (existingObject.size !== bytes.byteLength ||
            existingObject.customMetadata?.sha256 !== digest ||
            existingObject.customMetadata?.projectId !== projectId) fail('PROJECT_ASSET_OBJECT_INTEGRITY_CONFLICT');
      } else {
        await bucket.put(objectKey, bytes, {
          httpMetadata: { contentType, cacheControl: 'private, no-store' },
          customMetadata: { sha256: digest, projectId, assetId }
        });
      }

      let result;
      storage.transactionSync(() => {
        const latest = storage.kv.get(assetKey(assetId));
        const latestExists = Boolean(latest && !latest.deleted);
        if ((latestExists ? latest.sha256 : null) !== expectedSha256) fail('PROJECT_ASSET_CONCURRENT_MODIFICATION');
        if (latestExists && (latest.scope ?? 'game') !== scope) fail('PROJECT_ASSET_SCOPE_IMMUTABLE');
        const latestPathOwner = storage.kv.get(pathKey(path));
        if (latestPathOwner && latestPathOwner.deleted !== true && latestPathOwner.assetId !== assetId) fail('PROJECT_ASSET_PATH_ALREADY_CLAIMED');
        const meta = storage.kv.get(metaKey) ?? { revision: 0, assetCount: 0, totalBytes: 0 };
        const priorSize = latestExists ? latest.size : 0;
        if (!latestExists && meta.assetCount >= MAX_ASSETS) fail('PROJECT_ASSET_COUNT_LIMIT');
        if (meta.totalBytes - priorSize + bytes.byteLength > MAX_TOTAL_BYTES) fail('PROJECT_ASSET_PROJECT_QUOTA');
        const version = (latest?.version ?? 0) + 1;
        const now = new Date().toISOString();
        const row = {
          schema: 'nyaninja/project-asset/v1', assetId, projectId, scope, kind, role, path, binding: validateBinding(binding),
          format: TYPES[contentType].ext[0], contentType, size: bytes.byteLength,
          sha256: digest, objectKey, version, updatedAt: now, deleted: false
        };
        if (latestExists && latest.path !== path) storage.kv.put(pathKey(latest.path), { assetId, deleted: true });
        storage.kv.put(assetKey(assetId), row);
        storage.kv.put(pathKey(path), { assetId, deleted: false });
        storage.kv.put(historyKey(assetId, version), row);
        meta.revision += 1;
        meta.totalBytes = meta.totalBytes - priorSize + bytes.byteLength;
        if (!latestExists) meta.assetCount += 1;
        storage.kv.put(metaKey, meta);
        result = { ...row, revision: meta.revision };
      });
      return clone(result);
    },
    deleteAsset({ assetId, expectedSha256 } = {}) {
      if (typeof assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(assetId)) fail('PROJECT_ASSET_ID_INVALID');
      if (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
        fail('PROJECT_ASSET_EXPECTED_HASH_INVALID');
      }
      let result;
      storage.transactionSync(() => {
        const current = storage.kv.get(assetKey(assetId));
        if (!current || current.deleted === true) fail('PROJECT_ASSET_NOT_FOUND');
        if (current.sha256 !== expectedSha256) fail('PROJECT_ASSET_CONCURRENT_MODIFICATION');
        const indexed = storage.kv.get(pathKey(current.path));
        if (!indexed || indexed.deleted === true || indexed.assetId !== assetId) {
          fail('PROJECT_ASSET_PATH_INDEX_CORRUPT');
        }
        const meta = storage.kv.get(metaKey) ?? { revision: 0, assetCount: 0, totalBytes: 0 };
        if (!Number.isSafeInteger(meta.assetCount) || meta.assetCount < 1 ||
            !Number.isSafeInteger(meta.totalBytes) || meta.totalBytes < current.size) {
          fail('PROJECT_ASSET_METADATA_CORRUPT');
        }
        const now = new Date().toISOString();
        const tombstone = {
          ...current, version: current.version + 1, updatedAt: now,
          deleted: true, deletedAt: now
        };
        storage.kv.put(assetKey(assetId), tombstone);
        storage.kv.put(pathKey(current.path), { assetId, deleted: true });
        storage.kv.put(historyKey(assetId, tombstone.version), tombstone);
        meta.revision += 1;
        meta.assetCount -= 1;
        meta.totalBytes -= current.size;
        storage.kv.put(metaKey, meta);
        result = {
          schema: 'nyaninja/project-asset-deletion/v1',
          assetId, projectId, scope: current.scope ?? 'game',
          path: current.path, sha256: current.sha256, size: current.size,
          version: tombstone.version, revision: meta.revision,
          deleted: true, deletedAt: now,
          r2ObjectRetained: true
        };
      });
      return clone(result);
    }
  });
}

export const PROJECT_ASSET_MAX_BYTES = MAX_ASSET_BYTES;
