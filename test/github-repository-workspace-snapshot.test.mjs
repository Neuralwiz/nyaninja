import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubRepositoryWorkspaceSnapshot } from '../src/runner/github-repository-workspace-snapshot.mjs';

const sourceSnapshot = () => ({
  projectId: 'a'.repeat(32),
  snapshotId: '12345678-1234-4234-8234-123456789abc',
  repository: 'Neuralwiz/nyaninja',
  resolvedCommitSha: 'b'.repeat(40),
  upstreamTreeSha: 'c'.repeat(40),
  manifestSha256: 'd'.repeat(64),
  contentDigest: 'e'.repeat(64),
  fileCount: 1,
  totalBytes: 24,
  files: [{ path: 'src/app.ts', sha: 'f'.repeat(40), sha256: '1'.repeat(64), size: 24, mode: '100644', content: 'export const ok = true;' }]
});

test('GitHub workspace resolver binds exact source commit and materialized digest to a separate execution snapshot', async () => {
  const source = sourceSnapshot();
  const calls = [];
  const result = await createGitHubRepositoryWorkspaceSnapshot({
    projectId: source.projectId, snapshotId: source.snapshotId,
    expectedManifestSha256: source.manifestSha256,
    repositorySnapshotStore: { readMaterializedSnapshot: input => {
      assert.deepEqual(input, { projectId: source.projectId, snapshotId: source.snapshotId });
      return structuredClone(source);
    } },
    projectWorkspaceStore: { createExecutionSnapshotFromFiles: async input => {
      calls.push(input);
      return { snapshotId: '9'.repeat(32), revision: 0, manifestSha256: '8'.repeat(64) };
    } }
  });
  assert.equal(result.snapshotId, '9'.repeat(32));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].files, source.files);
  assert.deepEqual(calls[0].source, {
    provider: 'github', snapshotId: source.snapshotId, repository: source.repository,
    commitSha: source.resolvedCommitSha, treeSha: source.upstreamTreeSha,
    manifestSha256: source.manifestSha256, contentDigest: source.contentDigest,
    fileCount: source.fileCount, totalBytes: source.totalBytes
  });
});

test('GitHub workspace resolver refuses stale manifest digests and missing materializations before writing', async () => {
  const source = sourceSnapshot();
  let writes = 0;
  const adapters = {
    repositorySnapshotStore: { readMaterializedSnapshot: () => structuredClone(source) },
    projectWorkspaceStore: { createExecutionSnapshotFromFiles: async () => { writes++; return {}; } }
  };
  await assert.rejects(() => createGitHubRepositoryWorkspaceSnapshot({
    projectId: source.projectId, snapshotId: source.snapshotId,
    expectedManifestSha256: '0'.repeat(64), ...adapters
  }), /GITHUB_REPOSITORY_WORKSPACE_SOURCE_DIGEST_MISMATCH/);
  await assert.rejects(() => createGitHubRepositoryWorkspaceSnapshot({
    projectId: source.projectId, snapshotId: source.snapshotId,
    expectedManifestSha256: source.manifestSha256,
    repositorySnapshotStore: { readMaterializedSnapshot: () => null },
    projectWorkspaceStore: adapters.projectWorkspaceStore
  }), /GITHUB_REPOSITORY_WORKSPACE_SOURCE_NOT_FOUND/);
  assert.equal(writes, 0);
});

test('GitHub workspace resolver rejects malformed source metadata', async () => {
  const source = { ...sourceSnapshot(), resolvedCommitSha: 'not-a-commit' };
  await assert.rejects(() => createGitHubRepositoryWorkspaceSnapshot({
    projectId: source.projectId, snapshotId: source.snapshotId,
    expectedManifestSha256: source.manifestSha256,
    repositorySnapshotStore: { readMaterializedSnapshot: () => source },
    projectWorkspaceStore: { createExecutionSnapshotFromFiles: async () => ({}) }
  }), /GITHUB_REPOSITORY_WORKSPACE_SOURCE_INVALID/);
});
