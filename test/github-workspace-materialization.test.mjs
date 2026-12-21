import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { githubRepositoryWorkspaceImportId } from '../src/runner/github-repository-workspace-bridge.mjs';
import {
  authorizeGitHubWorkspaceMaterialize,
  githubWorkspaceMaterializeAction,
  githubWorkspaceMaterializePermitId,
  runStoredGitHubWorkspaceMaterialization
} from '../src/runner/github-workspace-materialization.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const projectId = 'e'.repeat(32);
const snapshotId = 'f'.repeat(8) + '-1111-2222-3333-444444444444';
const sourceContent = 'export default 1;';
const manifest = {
  schema: 'nyaninja/github-repository-manifest/v1',
  provider: 'github',
  repository: 'Neuralwiz/example',
  resolvedCommitSha: 'a'.repeat(40),
  upstreamTreeSha: 'b'.repeat(40),
  complete: true, status: 'ready',
  fileCount: 1, totalBytes: Buffer.byteLength(sourceContent),
  excludedPaths: [], unsupportedPaths: [],
  files: [{ path: 'src/index.js', sha: 'c'.repeat(40), size: Buffer.byteLength(sourceContent) }]
};
const record = {
  snapshotId,
  repository: manifest.repository,
  resolvedCommitSha: manifest.resolvedCommitSha,
  manifestSha256: sha256(canonicalJson(manifest)),
  fileCount: 1,
  manifest
};

function coordinatorFixture({ workspace = { revision: 0, files: [] }, receipt = null } = {}) {
  return {
    async getGitHubRepositorySnapshot() { return structuredClone(record); },
    async getWorkspaceRepositoryImportReceipt() { return receipt; },
    async verifyWorkspaceRepositoryImportReceipt() {
      return { receipt, verification: { status: 'verified', receiptSha256: receipt.receiptSha256 } };
    },
    async getWorkspaceSnapshot() { return structuredClone(workspace); },
    async listProjectConnections() { return [{ provider: 'github', accountId: '42' }]; },
    async createOwnerPermit(input) {
      return { ...input, status: 'pending', actionDigest: sha256(canonicalJson(input.action)), expiresAt: '2099-01-01T00:00:00.000Z' };
    },
    async consumeOwnerPermit() { throw new Error('CONSUME_NOT_EXPECTED'); },
    async getOwnerPermit() { return null; }
  };
}

test('stored GitHub materialization refuses a non-empty workspace before fetching blobs', async () => {
  await assert.rejects(() => runStoredGitHubWorkspaceMaterialization({
    coordinator: coordinatorFixture({ workspace: { revision: 1, files: [{ path: 'src/index.js', sha256: '1'.repeat(64), size: 4 }] } }),
    projectId, snapshotId, accountId: '42',
    loadConnection: async () => ({ credentials: { accessToken: 'token' } }),
    providerFactory: () => { throw new Error('PROVIDER_SHOULD_NOT_RUN'); }
  }), /GITHUB_WORKSPACE_NOT_EMPTY/);
});

test('stored GitHub materialization replays a verified import without contacting GitHub', async () => {
  const importId = githubRepositoryWorkspaceImportId({
    projectId, snapshotId, repository: record.repository, commitSha: record.resolvedCommitSha,
    treeSha: record.manifest.upstreamTreeSha, manifestSha256: record.manifestSha256
  });
  const receipt = {
    projectId, snapshotId, repository: record.repository, commitSha: record.resolvedCommitSha,
    treeSha: record.manifest.upstreamTreeSha, manifestSha256: record.manifestSha256,
    revision: 1, receiptSha256: '9'.repeat(64), totalBytes: Buffer.byteLength(sourceContent),
    files: [{ path: 'src/index.js', sha256: sha256(sourceContent), size: Buffer.byteLength(sourceContent) }]
  };
  const result = await runStoredGitHubWorkspaceMaterialization({
    coordinator: coordinatorFixture({
      receipt,
      workspace: { revision: 1, files: receipt.files }
    }),
    projectId, snapshotId, accountId: '42',
    loadConnection: async () => { throw new Error('LOAD_SHOULD_NOT_RUN'); },
    providerFactory: () => { throw new Error('PROVIDER_SHOULD_NOT_RUN'); }
  });
  assert.equal(result.materialization, 'verified');
  assert.equal(result.replayed, true);
  assert.equal(result.importId, importId);
  assert.equal(result.fileCount, 1);
});

test('Operator materialization stays pending until the owner approves the exact snapshot', async () => {
  const gate = await authorizeGitHubWorkspaceMaterialize({
    coordinator: coordinatorFixture(),
    projectId,
    missionId: 'mission-1',
    arguments: { snapshotId, accountId: '42' }
  });
  assert.equal(gate.decision.allowed, true);
  assert.equal(gate.decision.requiresApproval, true);
  assert.equal(gate.approvalRequest.toolName, 'github_materialize_workspace');
  const action = githubWorkspaceMaterializeAction({
    projectId, missionId: 'mission-1', snapshotId, accountId: '42',
    repository: record.repository, commitSha: record.resolvedCommitSha, manifestSha256: record.manifestSha256
  });
  assert.equal(gate.approvalRequest.permitId, githubWorkspaceMaterializePermitId({
    projectId, missionId: 'mission-1', action
  }));
});

test('approved Operator materialization is allowed without executing the import in the gate', async () => {
  const coordinator = coordinatorFixture();
  coordinator.createOwnerPermit = async input => ({
    ...input, status: 'approved', actionDigest: sha256(canonicalJson(input.action)), expiresAt: '2099-01-01T00:00:00.000Z'
  });
  const gate = await authorizeGitHubWorkspaceMaterialize({
    coordinator, projectId, missionId: 'mission-1', arguments: { snapshotId, accountId: '42' }
  });
  assert.deepEqual(gate.decision, { allowed: true, approved: true, permitId: gate.decision.permitId });
  assert.equal(gate.approvalRequest, undefined);
});
