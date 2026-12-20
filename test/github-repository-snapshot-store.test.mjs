import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubRepositorySnapshotStore } from '../src/runner/github-repository-snapshot-store.mjs';

function storageAdapter() {
  const values = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return structuredClone(values.get(key) ?? null); },
      put(key, value) { values.set(key, structuredClone(value)); },
      list({ prefix = '' } = {}) {
        return [...values].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)]);
      }
    },
    values
  };
}
const projectId = 'a'.repeat(32);
const snapshotId = '12345678-1234-4234-8234-123456789abc';
const manifest = {
  schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
  repository: 'Neuralwiz/NyaNinja', resolvedCommitSha: 'b'.repeat(40),
  upstreamTreeSha: 'c'.repeat(40), status: 'ready', fileCount: 1, totalBytes: 120,
  files: [{ path: 'src/app.ts', sha: 'd'.repeat(40), size: 120, mode: '100644' }]
};

test('repository snapshot store pins immutable manifest and lists safe metadata', () => {
  const store = createGitHubRepositorySnapshotStore({ storage: storageAdapter(), now: () => 1000 });
  const result = store.put({ projectId, snapshotId, manifest, manifestSha256: 'e'.repeat(64) });
  assert.equal(result.created, true);
  assert.deepEqual(store.get({ projectId, snapshotId }).manifest, manifest);
  assert.deepEqual(store.list({ projectId }), [{
    snapshotId, repository: 'Neuralwiz/NyaNinja', resolvedCommitSha: 'b'.repeat(40),
    upstreamTreeSha: 'c'.repeat(40), manifestSha256: 'e'.repeat(64),
    status: 'ready', fileCount: 1, totalBytes: 120, createdAt: 1000
  }]);
  assert.equal(store.get({ projectId: 'f'.repeat(32), snapshotId }), null);
});

test('repository snapshot store prevents overwrite and malformed input', () => {
  const store = createGitHubRepositorySnapshotStore({ storage: storageAdapter() });
  store.put({ projectId, snapshotId, manifest, manifestSha256: 'e'.repeat(64) });
  assert.throws(() => store.put({ projectId, snapshotId, manifest, manifestSha256: 'e'.repeat(64) }), /GITHUB_SNAPSHOT_ALREADY_EXISTS/);
  assert.throws(() => store.put({ projectId: '../', snapshotId, manifest, manifestSha256: 'e'.repeat(64) }), /GITHUB_SNAPSHOT_INPUT_INVALID/);
  assert.throws(() => store.list({ projectId, limit: 100 }), /GITHUB_SNAPSHOT_LIST_INPUT_INVALID/);
});

test('repository snapshot store lists Durable Object kv pairs without Map helpers', () => {
  const values = new Map();
  const storage = {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return structuredClone(values.get(key) ?? null); },
      put(key, value) { values.set(key, structuredClone(value)); },
      list({ prefix = '' } = {}) {
        return [...values].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)]);
      }
    }
  };
  const store = createGitHubRepositorySnapshotStore({ storage, now: () => 1000 });
  store.put({ projectId, snapshotId, manifest, manifestSha256: 'e'.repeat(64) });
  assert.equal(store.list({ projectId }).length, 1);
  assert.equal(store.list({ projectId })[0].snapshotId, snapshotId);
});
