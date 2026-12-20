const PROJECT_ID = /^[a-f0-9]{32}$/;
const SNAPSHOT_ID = /^[a-f0-9-]{36}$/;
const PREFIX = 'nyaninja:github-repository-snapshot:v1:';
const MAX_MANIFEST_BYTES = 256 * 1024;

export function createGitHubRepositorySnapshotStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function' || typeof now !== 'function') {
    throw new Error('GITHUB_SNAPSHOT_STORAGE_INVALID');
  }
  return Object.freeze({
    put({ projectId, snapshotId, manifest, manifestSha256 } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '') ||
          !manifest || manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
          manifest.provider !== 'github' || typeof manifest.repository !== 'string' ||
          !/^[a-f0-9]{40,64}$/i.test(manifest.resolvedCommitSha ?? '') ||
          !/^[a-f0-9]{40,64}$/i.test(manifest.upstreamTreeSha ?? '') ||
          !/^[a-f0-9]{64}$/.test(manifestSha256 ?? '')) {
        throw new Error('GITHUB_SNAPSHOT_INPUT_INVALID');
      }
      const serialized = JSON.stringify(manifest);
      if (new TextEncoder().encode(serialized).byteLength > MAX_MANIFEST_BYTES) {
        throw new Error('GITHUB_SNAPSHOT_MANIFEST_TOO_LARGE');
      }
      const key = PREFIX + projectId + ':' + snapshotId;
      const record = {
        schema: 'nyaninja/github-repository-snapshot-record/v1',
        projectId, snapshotId, manifestSha256,
        repository: manifest.repository,
        resolvedCommitSha: manifest.resolvedCommitSha,
        upstreamTreeSha: manifest.upstreamTreeSha,
        status: manifest.status,
        fileCount: manifest.fileCount,
        totalBytes: manifest.totalBytes,
        createdAt: now(),
        manifest
      };
      let created = false;
      storage.transactionSync(() => {
        if (storage.kv.get(key)) throw new Error('GITHUB_SNAPSHOT_ALREADY_EXISTS');
        storage.kv.put(key, record);
        created = true;
      });
      return { created, snapshotId, manifestSha256, repository: record.repository,
        resolvedCommitSha: record.resolvedCommitSha, status: record.status, createdAt: record.createdAt };
    },
    get({ projectId, snapshotId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '')) return null;
      const record = storage.kv.get(PREFIX + projectId + ':' + snapshotId);
      if (!record || record.schema !== 'nyaninja/github-repository-snapshot-record/v1' ||
          record.projectId !== projectId || record.snapshotId !== snapshotId) return null;
      return structuredClone(record);
    },
    list({ projectId, limit = 20 } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
        throw new Error('GITHUB_SNAPSHOT_LIST_INPUT_INVALID');
      }
      // SQLite Durable Object kv.list() yields [key, value] pairs, not a Map.
      const rows = Array.from(storage.kv.list({ prefix: PREFIX + projectId + ':' }), ([, record]) => record);
      return rows
        .filter(record => record?.schema === 'nyaninja/github-repository-snapshot-record/v1' && record.projectId === projectId)
        .sort((a, b) => b.createdAt - a.createdAt || a.snapshotId.localeCompare(b.snapshotId))
        .slice(0, limit)
        .map(record => ({
          snapshotId: record.snapshotId, repository: record.repository,
          resolvedCommitSha: record.resolvedCommitSha, upstreamTreeSha: record.upstreamTreeSha,
          manifestSha256: record.manifestSha256, status: record.status,
          fileCount: record.fileCount, totalBytes: record.totalBytes, createdAt: record.createdAt
        }));
    }
  });
}
