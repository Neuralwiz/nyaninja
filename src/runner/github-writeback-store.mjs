const PROJECT_ID = /^[a-f0-9]{32}$/;
const WRITEBACK_ID = /^[a-f0-9]{32}$/;
const PREFIX = 'nyaninja:github-writeback:v1:';
const STATUSES = new Set(['prepared', 'publishing', 'published']);

export function createGitHubWritebackStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof now !== 'function') {
    throw new Error('GITHUB_WRITEBACK_STORAGE_INVALID');
  }
  const listPrefix = projectId => PREFIX + projectId + ':';
  const keyOf = (projectId, writebackId) => PREFIX + projectId + ':' + writebackId;
  return Object.freeze({
    put(record = {}) {
      if (!PROJECT_ID.test(record.projectId ?? '') || !WRITEBACK_ID.test(record.writebackId ?? '') ||
          typeof record.missionId !== 'string' || !record.missionId ||
          typeof record.repository !== 'string' || !/^[a-f0-9]{40}$/.test(record.baseSha ?? '') ||
          !/^[a-f0-9]{64}$/.test(record.patchSha256 ?? '') || !STATUSES.has(record.status)) {
        throw new Error('GITHUB_WRITEBACK_INPUT_INVALID');
      }
      const key = keyOf(record.projectId, record.writebackId);
      const stored = {
        schema: 'nyaninja/github-writeback-record/v1',
        projectId: record.projectId,
        writebackId: record.writebackId,
        missionId: record.missionId,
        repository: record.repository,
        baseSha: record.baseSha,
        defaultBranch: record.defaultBranch ?? null,
        headBranch: record.headBranch ?? null,
        patchPath: record.patchPath ?? null,
        patchSha256: record.patchSha256,
        status: record.status,
        commitSha: record.commitSha ?? null,
        pullRequestNumber: record.pullRequestNumber ?? null,
        pullRequestUrl: record.pullRequestUrl ?? null,
        updatedAt: now()
      };
      storage.transactionSync(() => { storage.kv.put(key, stored); });
      return structuredClone(stored);
    },
    get({ projectId, writebackId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !WRITEBACK_ID.test(writebackId ?? '')) return null;
      const record = storage.kv.get(keyOf(projectId, writebackId));
      if (!record || record.schema !== 'nyaninja/github-writeback-record/v1' ||
          record.projectId !== projectId || record.writebackId !== writebackId) return null;
      return structuredClone(record);
    },
    list({ projectId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || typeof storage.kv.list !== 'function') return [];
      return Array.from(storage.kv.list({ prefix: listPrefix(projectId) }), ([, record]) => record)
        .filter(record => record?.schema === 'nyaninja/github-writeback-record/v1' && record.projectId === projectId)
        .map(record => structuredClone(record));
    }
  });
}
