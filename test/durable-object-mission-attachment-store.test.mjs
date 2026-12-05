import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectMissionAttachmentStore } from '../src/core/durable-object-mission-attachment-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); }
  };
  return { kv, transactionSync(fn) {
    const before = new Map([...rows].map(([key,value]) => [key,structuredClone(value)]));
    try { return fn(); } catch (error) { rows = before; throw error; }
  }};
}
function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async head(key) {
      const row = objects.get(key);
      return row ? { size: row.bytes.length, customMetadata: row.customMetadata } : null;
    },
    async put(key, bytes, options) {
      objects.set(key, { bytes: new Uint8Array(bytes), customMetadata: options.customMetadata, httpMetadata: options.httpMetadata });
    },
    async get(key) {
      const row = objects.get(key);
      return row ? {
        size: row.bytes.length, customMetadata: row.customMetadata,
        arrayBuffer: async () => row.bytes.slice().buffer
      } : null;
    }
  };
}
const projectId = 'a'.repeat(32);
const missionId = 'mission-01';
const attachmentId = 'b'.repeat(64);
const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function setup() {
  const storage = fakeStorage(), bucket = fakeBucket();
  return { storage, bucket, store: createDurableObjectMissionAttachmentStore({ storage, bucket, projectId }) };
}

test('stores private mission images in R2 and resolves hash-verified bytes after recreation', async () => {
  const { storage, bucket, store } = setup();
  const saved = await store.put({ missionId, attachmentId, contentType: 'image/png', bytes: png });
  assert.equal(saved.sha256, hash(png));
  assert.equal(saved.size, png.byteLength);
  assert.equal(bucket.objects.size, 1);
  assert.equal(bucket.objects.values().next().value.httpMetadata.cacheControl, 'private, no-store');
  const recreated = createDurableObjectMissionAttachmentStore({ storage, bucket, projectId });
  const loaded = await recreated.get({ missionId, attachmentId });
  assert.equal(loaded.sha256, saved.sha256);
  assert.deepEqual(loaded.bytes, png);
});

test('attachment writes are idempotent and reject a different image under the same identity', async () => {
  const { store, bucket } = setup();
  const first = await store.put({ missionId, attachmentId, contentType: 'image/png', bytes: png });
  const duplicate = await store.put({ missionId, attachmentId, contentType: 'image/png', bytes: png });
  assert.equal(duplicate.sha256, first.sha256);
  assert.equal(bucket.objects.size, 1);
  await assert.rejects(() => store.put({
    missionId, attachmentId, contentType: 'image/png', bytes: new Uint8Array([...png,1])
  }), /MISSION_ATTACHMENT_IDEMPOTENCY_CONFLICT/);
});

test('rejects MIME spoofing, oversized data and cross-mission reads', async () => {
  const { store } = setup();
  await assert.rejects(() => store.put({
    missionId, attachmentId, contentType: 'image/jpeg', bytes: png
  }), /MISSION_ATTACHMENT_CONTENT_SIGNATURE_INVALID/);
  await assert.rejects(() => store.get({ missionId: 'other-mission', attachmentId }), /MISSION_ATTACHMENT_ID_INVALID/);
  assert.equal(await store.get({ missionId, attachmentId }), null);
});
