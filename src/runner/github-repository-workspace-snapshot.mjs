/**
 * Convert an immutable, verified GitHub repository snapshot into a separate
 * immutable Runner workspace snapshot. The writable project file index is never
 * changed; provenance is carried inside the workspace snapshot manifest.
 */
export async function createGitHubRepositoryWorkspaceSnapshot({
  projectId, snapshotId, expectedManifestSha256,
  repositorySnapshotStore, projectWorkspaceStore
} = {}) {
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
      typeof snapshotId !== 'string' || !/^[a-f0-9-]{36}$/.test(snapshotId) ||
      typeof expectedManifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedManifestSha256) ||
      typeof repositorySnapshotStore?.readMaterializedSnapshot !== 'function' ||
      typeof projectWorkspaceStore?.createExecutionSnapshotFromFiles !== 'function') {
    throw new Error('GITHUB_REPOSITORY_WORKSPACE_SNAPSHOT_INPUT_INVALID');
  }
  const source = repositorySnapshotStore.readMaterializedSnapshot({ projectId, snapshotId });
  if (!source || source.projectId !== projectId || source.snapshotId !== snapshotId) {
    throw new Error('GITHUB_REPOSITORY_WORKSPACE_SOURCE_NOT_FOUND');
  }
  if (source.manifestSha256 !== expectedManifestSha256) {
    throw new Error('GITHUB_REPOSITORY_WORKSPACE_SOURCE_DIGEST_MISMATCH');
  }
  if (!Array.isArray(source.files) || source.fileCount !== source.files.length ||
      !Number.isSafeInteger(source.totalBytes) || !/^[a-f0-9]{64}$/.test(source.contentDigest ?? '') ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source.repository ?? '') ||
      !/^[a-f0-9]{40,64}$/i.test(source.resolvedCommitSha ?? '') ||
      !/^[a-f0-9]{40,64}$/i.test(source.upstreamTreeSha ?? '')) {
    throw new Error('GITHUB_REPOSITORY_WORKSPACE_SOURCE_INVALID');
  }
  return projectWorkspaceStore.createExecutionSnapshotFromFiles({
    files: source.files,
    source: {
      provider: 'github', snapshotId, repository: source.repository,
      commitSha: source.resolvedCommitSha, treeSha: source.upstreamTreeSha,
      manifestSha256: source.manifestSha256, contentDigest: source.contentDigest,
      fileCount: source.fileCount, totalBytes: source.totalBytes
    }
  });
}
