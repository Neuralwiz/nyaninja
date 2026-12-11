import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyRunnerWorkspaceSnapshotProvenance } from '../src/runner/workspace-snapshot-provenance.mjs';

const binding = {
  snapshotId: 'a'.repeat(32), revision: 0, manifestSha256: 'b'.repeat(64),
  source: { repository: 'Neuralwiz/nyaninja', commitSha: 'c'.repeat(40) }
};
const snapshot = () => ({
  snapshotId: binding.snapshotId, revision: binding.revision,
  manifestSha256: binding.manifestSha256,
  source: { provider: 'github', repository: binding.source.repository, commitSha: binding.source.commitSha }
});

test('Runner can read only the exact claimed snapshot and pinned GitHub commit', () => {
  const value = snapshot();
  assert.equal(verifyRunnerWorkspaceSnapshotProvenance(value, binding), value);
  assert.throws(() => verifyRunnerWorkspaceSnapshotProvenance(
    { ...value, source: { ...value.source, commitSha: 'd'.repeat(40) } }, binding
  ), /RUNNER_WORKSPACE_SOURCE_BINDING_MISMATCH/);
  assert.throws(() => verifyRunnerWorkspaceSnapshotProvenance(
    { ...value, source: { ...value.source, repository: 'other/repository' } }, binding
  ), /RUNNER_WORKSPACE_SOURCE_BINDING_MISMATCH/);
});

test('Runner refuses snapshot identity or manifest drift', () => {
  const value = snapshot();
  assert.throws(() => verifyRunnerWorkspaceSnapshotProvenance({ ...value, snapshotId: 'e'.repeat(32) }, binding),
    /RUNNER_WORKSPACE_SNAPSHOT_BINDING_MISMATCH/);
  assert.throws(() => verifyRunnerWorkspaceSnapshotProvenance({ ...value, revision: 1 }, binding),
    /RUNNER_WORKSPACE_SNAPSHOT_BINDING_MISMATCH/);
  assert.throws(() => verifyRunnerWorkspaceSnapshotProvenance({ ...value, manifestSha256: 'f'.repeat(64) }, binding),
    /RUNNER_WORKSPACE_SNAPSHOT_BINDING_MISMATCH/);
});

test('Legacy workspace snapshots without source metadata remain readable under their exact snapshot binding', () => {
  const legacy = { snapshotId: binding.snapshotId, revision: 7, manifestSha256: binding.manifestSha256 };
  const legacyBinding = { snapshotId: legacy.snapshotId, revision: 7, manifestSha256: legacy.manifestSha256, source: binding.source };
  assert.equal(verifyRunnerWorkspaceSnapshotProvenance(legacy, legacyBinding), legacy);
});
