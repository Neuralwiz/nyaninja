import { createHash } from 'node:crypto';

const MAX_ATTACHMENT_BYTES = 1_200_000;
const PROJECT_ID = /^[a-f0-9]{32}$/;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ATTACHMENT_ID = /^[a-f0-9]{64}$/;
const TYPES = Object.freeze({
  'image/png': bytes => bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value,index) => bytes[index] === value),
  'image/jpeg': bytes => bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
  'image/webp': bytes => bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0,4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8,12)) === 'WEBP'
});
const fail = code => { throw new Error(code); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => structuredClone(value);

function validate({ storage, bucket, projectId }) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function') {
    fail('MISSION_ATTACHMENT_STORAGE_INVALID');
  }
  if (typeof bucket?.put !== 'function' || typeof bucket?.head !== 'function' ||
      typeof bucket?.get !== 'function') fail('MISSION_ATTACHMENT_BUCKET_NOT_CONFIGURED');
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) fail('MISSION_ATTACHMENT_PROJECT_ID_INVALID');
}

/** Private mission-scoped image bytes in R2; only hash-bound metadata lives in the project DO. */
export function createDurableObjectMissionAttachmentStore({ storage, bucket, projectId, prefix = 'nyaninja:mission-attachments:' } = {}) {
  validate({ storage, bucket, projectId });
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 140) fail('MISSION_ATTACHMENT_PREFIX_INVALID');
  const key = (missionId, attachmentId) => {
    if (!MISSION_ID.test(missionId || '') || !ATTACHMENT_ID.test(attachmentId || '')) fail('MISSION_ATTACHMENT_ID_INVALID');
    return prefix + createHash('sha256').update(missionId + ':' + attachmentId).digest('hex');
  };

  return Object.freeze({
    async put({ missionId, attachmentId, contentType, bytes } = {}) {
      const storageKey = key(missionId, attachmentId);
      if (!Object.hasOwn(TYPES, contentType)) fail('MISSION_ATTACHMENT_CONTENT_TYPE_UNSUPPORTED');
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_ATTACHMENT_BYTES) {
        fail('MISSION_ATTACHMENT_SIZE_INVALID');
      }
      if (!TYPES[contentType](bytes)) fail('MISSION_ATTACHMENT_CONTENT_SIGNATURE_INVALID');
      const digest = sha256(bytes);
      const objectKey = 'projects/' + projectId + '/mission-attachments/' + missionId + '/' + attachmentId + '/' + digest;
      const current = storage.kv.get(storageKey);
      if (current && (current.sha256 !== digest || current.contentType !== contentType || current.size !== bytes.byteLength)) {
        fail('MISSION_ATTACHMENT_IDEMPOTENCY_CONFLICT');
      }
      const existing = await bucket.head(objectKey);
      if (existing) {
        if (existing.size !== bytes.byteLength || existing.customMetadata?.sha256 !== digest ||
            existing.customMetadata?.projectId !== projectId || existing.customMetadata?.missionId !== missionId ||
            existing.customMetadata?.attachmentId !== attachmentId) {
          fail('MISSION_ATTACHMENT_OBJECT_INTEGRITY_CONFLICT');
        }
      } else {
        await bucket.put(objectKey, bytes, {
          httpMetadata: { contentType, cacheControl: 'private, no-store' },
          customMetadata: { sha256: digest, projectId, missionId, attachmentId }
        });
      }
      const row = {
        schema: 'nyaninja/mission-attachment/v1', projectId, missionId, attachmentId,
        contentType, size: bytes.byteLength, sha256: digest, objectKey,
        createdAt: current?.createdAt ?? new Date().toISOString()
      };
      storage.transactionSync(() => {
        const latest = storage.kv.get(storageKey);
        if (latest && (latest.sha256 !== digest || latest.contentType !== contentType || latest.size !== bytes.byteLength)) {
          fail('MISSION_ATTACHMENT_IDEMPOTENCY_CONFLICT');
        }
        storage.kv.put(storageKey, latest ?? row);
      });
      return clone(storage.kv.get(storageKey));
    },

    async get({ missionId, attachmentId } = {}) {
      const storageKey = key(missionId, attachmentId);
      const row = storage.kv.get(storageKey);
      if (!row || row.projectId !== projectId || row.missionId !== missionId || row.attachmentId !== attachmentId) return null;
      const object = await bucket.get(row.objectKey);
      if (!object || object.size !== row.size || object.customMetadata?.sha256 !== row.sha256 ||
          object.customMetadata?.projectId !== projectId || object.customMetadata?.missionId !== missionId ||
          object.customMetadata?.attachmentId !== attachmentId) {
        fail('MISSION_ATTACHMENT_OBJECT_INTEGRITY_FAILED');
      }
      const bytes = new Uint8Array(await object.arrayBuffer());
      if (bytes.byteLength !== row.size || sha256(bytes) !== row.sha256 || !TYPES[row.contentType]?.(bytes)) {
        fail('MISSION_ATTACHMENT_HASH_MISMATCH');
      }
      return { ...clone(row), bytes };
    },
    /** Owner erasure: every image attached to one Mission, metadata first, then the private R2 objects. */
    async eraseMission({ missionId } = {}) {
      if (!MISSION_ID.test(missionId || '')) fail('MISSION_ATTACHMENT_ID_INVALID');
      const objectKeys = [];
      storage.transactionSync(() => {
        for (const [rowKey, row] of Array.from(storage.kv.list({ prefix }))) {
          if (row?.projectId !== projectId || row.missionId !== missionId) continue;
          if (typeof row.objectKey === 'string') objectKeys.push(row.objectKey);
          storage.kv.delete(rowKey);
        }
      });
      let objectsPending = 0;
      for (const objectKey of objectKeys) {
        try { await bucket.delete(objectKey); } catch { objectsPending += 1; }
      }
      return { erased: objectKeys.length, objectsPending };
    }
  });
}

export const MISSION_ATTACHMENT_MAX_BYTES = MAX_ATTACHMENT_BYTES;
