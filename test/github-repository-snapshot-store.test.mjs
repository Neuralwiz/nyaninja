import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGitHubRepositorySnapshotStore } from '../src/runner/github-repository-snapshot-store.mjs';

function storageAdapter() {
  const values = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return structuredClone(values.get(key) ?? null); },
      put(key, value) { values.set(key, structuredClone(value)); },
      list({ prefix = '' } = {}) { return new Map([...values].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)])); }
    },
    values
  };
}
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function gitBlob(content) {
  const bytes = Buffer.from(content, 'utf8');
  return {
    bytes,
    sha: createHash('sha1').update('blob ' + bytes.byteLength + '\0').update(bytes).digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
}
const projectId = 'a'.repeat(32);
const snapshotId = '12345678-1234-4234-8234-123456789abc';
const content = 'export const ready = true;';
const blob = gitBlob(content);
const manifest = {
  schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
  repository: 'Neuralwiz/NyaNinja', resolvedCommitSha: 'b'.repeat(40),
  upstreamTreeSha: 'c'.repeat(40), status: 'ready', fileCount: 1, totalBytes: blob.bytes.byteLength,
  files: [{ path: 'src/app.ts', sha: blob.sha, size: blob.bytes.byteLength, mode: '100644' }]
};
const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
const materializedFiles = [{
  path: 'src/app.ts', sha: blob.sha, sha256: blob.sha256,
  size: blob.bytes.byteLength, mode: '100644', content
}];
const contentDigest = createHash('sha256').update(canonicalJson(materializedFiles.map(file => ({
  path: file.path, sha: file.sha, sha256: file.sha256, size: file.size, mode: file.mode
})))).digest('hex');
const materialization = {
  schema: 'nyaninja/github-repository-materialization/v1',
  status: 'materialized', repository: manifest.repository,
  resolvedCommitSha: manifest.resolvedCommitSha, upstreamTreeSha: manifest.upstreamTreeSha,
  manifestSha256, contentDigest, fileCount: 1, totalBytes: blob.bytes.byteLength,
  files: materializedFiles
};

test('repository snapshot store pins an immutable manifest and lists safe metadata', () => {
  const store = createGitHubRepositorySnapshotStore({ storage: storageAdapter(), now: () => 1000 });
  const result = store.put({ projectId, snapshotId, manifest, manifestSha256 });
  assert.equal(result.created, true);
  assert.deepEqual(store.get({ projectId, snapshotId }).manifest, manifest);
  assert.equal(store.get({ projectId, snapshotId }).materialization.status, 'not_materialized');
  assert.deepEqual(store.list({ projectId }), [{
    snapshotId, repository: 'Neuralwiz/NyaNinja', resolvedCommitSha: 'b'.repeat(40),
    upstreamTreeSha: 'c'.repeat(40), manifestSha256,
    status: 'ready', fileCount: 1, totalBytes: blob.bytes.byteLength, createdAt: 1000,
    materializationStatus: 'not_materialized', contentDigest: null
  }]);
  assert.equal(store.get({ projectId: 'f'.repeat(32), snapshotId }), null);
});

test('repository snapshot store persists and re-verifies materialized blobs', () => {
  const storage = storageAdapter();
  const store = createGitHubRepositorySnapshotStore({ storage, now: () => 2000 });
  store.put({ projectId, snapshotId, manifest, manifestSha256 });
  const result = store.materialize({ projectId, snapshotId, materialization });
  assert.equal(result.materialized, true);
  assert.equal(result.idempotent, false);
  assert.equal(result.materialization.status, 'materialized');
  assert.equal(result.materialization.contentDigest, contentDigest);
  const repeated = store.materialize({ projectId, snapshotId, materialization });
  assert.equal(repeated.materialized, false);
  assert.equal(repeated.idempotent, true);
  const restored = store.readMaterializedSnapshot({ projectId, snapshotId });
  assert.equal(restored.contentDigest, contentDigest);
  assert.equal(restored.files[0].content, content);
  assert.equal(restored.files[0].sha, blob.sha);
  assert.equal(restored.manifestSha256, manifestSha256);
  assert.equal(store.list({ projectId })[0].materializationStatus, 'materialized');
  const blobKey = [...storage.values.keys()].find(key => key.includes(snapshotId) && key.endsWith(blob.sha));
  storage.values.set(blobKey, {
    schema: 'nyaninja/github-repository-snapshot-blob/v1',
    projectId, snapshotId, sha: blob.sha, sha256: blob.sha256,
    size: blob.bytes.byteLength, content: 'export const ready = false;'
  });
  assert.throws(() => store.readMaterializedSnapshot({ projectId, snapshotId }), /GITHUB_SNAPSHOT_BLOB_CORRUPT/);
});

test('repository snapshot store rejects mismatched manifest and materialization digests', () => {
  const store = createGitHubRepositorySnapshotStore({ storage: storageAdapter() });
  assert.throws(() => store.put({ projectId, snapshotId, manifest, manifestSha256: 'e'.repeat(64) }), /GITHUB_SNAPSHOT_INPUT_INVALID/);
  assert.throws(() => store.put({
    projectId, snapshotId, manifest, manifestSha256,
    materialization: { ...materialization, contentDigest: 'f'.repeat(64) }
  }), /GITHUB_SNAPSHOT_MATERIALIZATION_DIGEST_MISMATCH/);
});

test('repository snapshot store prevents overwrite and malformed input', () => {
  const store = createGitHubRepositorySnapshotStore({ storage: storageAdapter() });
  store.put({ projectId, snapshotId, manifest, manifestSha256 });
  assert.throws(() => store.put({ projectId, snapshotId, manifest, manifestSha256 }), /GITHUB_SNAPSHOT_ALREADY_EXISTS/);
  assert.throws(() => store.put({ projectId: '../', snapshotId, manifest, manifestSha256 }), /GITHUB_SNAPSHOT_INPUT_INVALID/);
  assert.throws(() => store.list({ projectId, limit: 100 }), /GITHUB_SNAPSHOT_LIST_INPUT_INVALID/);
});
