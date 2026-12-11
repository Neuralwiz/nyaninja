/**
 * Verify that the exact claimed Runner lease is reading the workspace snapshot
 * and (when present) the GitHub repository commit that produced it.
 */
export function verifyRunnerWorkspaceSnapshotProvenance(snapshot, binding) {
  if (!snapshot || snapshot.snapshotId !== binding?.snapshotId ||
      snapshot.revision !== binding?.revision ||
      snapshot.manifestSha256 !== binding?.manifestSha256) {
    throw new Error('RUNNER_WORKSPACE_SNAPSHOT_BINDING_MISMATCH');
  }
  if (snapshot.source && (
    snapshot.source.provider !== 'github' ||
    snapshot.source.repository !== binding.source?.repository ||
    snapshot.source.commitSha !== binding.source?.commitSha
  )) {
    throw new Error('RUNNER_WORKSPACE_SOURCE_BINDING_MISMATCH');
  }
  return snapshot;
}
