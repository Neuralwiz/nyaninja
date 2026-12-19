import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import {
  githubRepositoryWorkspaceImportId,
  materializeGitHubRepositoryWorkspace
} from '../src/runner/github-repository-workspace-bridge.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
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
const snapshot = {
  manifest,
  manifestSha256: sha256(canonicalJson(manifest))
};

test('GitHub workspace import id is stable and bound to the complete source identity', () => {
  const identity = {
    projectId: 'e'.repeat(32), snapshotId: 'f'.repeat(8) + '-1111-2222-3333-444444444444',
    repository: snapshot.manifest.repository, commitSha: snapshot.manifest.resolvedCommitSha,
    treeSha: snapshot.manifest.upstreamTreeSha, manifestSha256: snapshot.manifestSha256
  };
  const id = githubRepositoryWorkspaceImportId(identity);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(id, githubRepositoryWorkspaceImportId({ ...identity }));
  assert.equal(id, sha256('nyaninja:github-workspace-import:v1\n' + identity.projectId + '\n' + identity.snapshotId + '\n' + identity.manifestSha256));
  assert.notEqual(id, githubRepositoryWorkspaceImportId({ ...identity, manifestSha256: '9'.repeat(64) }));
});

test('verified GitHub blobs are committed and read back before materialization succeeds', async () => {
  const projectId = 'e'.repeat(32);
  const snapshotId = 'f'.repeat(8) + '-1111-2222-3333-444444444444';
  const content = sourceContent;
  const contentBase64 = Buffer.from(content).toString('base64');
  const expectedImportId = githubRepositoryWorkspaceImportId({
    projectId, snapshotId, repository: snapshot.manifest.repository,
    commitSha: snapshot.manifest.resolvedCommitSha,
    treeSha: snapshot.manifest.upstreamTreeSha,
    manifestSha256: snapshot.manifestSha256
  });
  const workspaceReceipt = {
    status: 'imported', importId: expectedImportId, projectId, snapshotId,
    repository: snapshot.manifest.repository,
    commitSha: snapshot.manifest.resolvedCommitSha,
    treeSha: snapshot.manifest.upstreamTreeSha,
    manifestSha256: snapshot.manifestSha256,
    receiptSha256: '1'.repeat(64), revision: 1,
    files: [{ path: 'src/index.js', sha256: sha256(content), size: Buffer.byteLength(content) }], totalBytes: Buffer.byteLength(content)
  };
  let committed = false;
  const provider = {
    async materializeSnapshot({ snapshot: input, writeFiles }) {
      assert.equal(input, snapshot);
      const result = await writeFiles({
        repository: snapshot.manifest.repository,
        commitSha: snapshot.manifest.resolvedCommitSha,
        manifestSha256: snapshot.manifestSha256,
        files: [{ path: 'src/index.js', size: Buffer.byteLength(content), gitBlobSha: 'c'.repeat(40), sha256: sha256(content), contentBase64 }]
      });
      assert.equal(result.committed, true);
      assert.equal(result.durable, true);
      return {
        status: 'materialized', repository: snapshot.manifest.repository,
        commitSha: snapshot.manifest.resolvedCommitSha,
        manifestSha256: snapshot.manifestSha256, receiptSha256: '2'.repeat(64)
      };
    }
  };
  const coordinator = {
    async importWorkspaceRepositorySnapshot(input) {
      assert.equal(input.importId, expectedImportId);
      assert.equal(input.expectedRevision, 0);
      assert.deepEqual(input.files, [{ path: 'src/index.js', content }]);
      committed = true;
      return workspaceReceipt;
    },
    async getWorkspaceSnapshot() {
      return { revision: 1, files: [{ path: 'src/index.js', sha256: sha256(content), size: Buffer.byteLength(content) }] };
    },
    async verifyWorkspaceRepositoryImportReceipt({ importId }) {
      assert.equal(committed, true);
      assert.equal(importId, expectedImportId);
      return {
        receipt: workspaceReceipt,
        verification: { status: 'verified', receiptSha256: workspaceReceipt.receiptSha256 }
      };
    }
  };
  const result = await materializeGitHubRepositoryWorkspace({
    provider, coordinator, projectId, snapshotId, snapshot
  });
  assert.equal(result.status, 'verified_materialized');
  assert.equal(result.importId, expectedImportId);
  assert.equal(result.workspaceReceiptSha256, workspaceReceipt.receiptSha256);
  assert.equal(result.revision, 1);
  assert.equal(result.fileCount, 1);
});

test('workspace bridge fails closed when read-back verification does not match the import', async () => {
  const provider = {
    async materializeSnapshot({ writeFiles }) {
      await writeFiles({
        repository: snapshot.manifest.repository,
        commitSha: snapshot.manifest.resolvedCommitSha,
        manifestSha256: snapshot.manifestSha256,
        files: [{ path: 'src/index.js', size: Buffer.byteLength(sourceContent), gitBlobSha: 'c'.repeat(40), sha256: sha256(sourceContent), contentBase64: Buffer.from(sourceContent).toString('base64') }]
      });
      return {
        status: 'materialized', repository: snapshot.manifest.repository,
        commitSha: snapshot.manifest.resolvedCommitSha,
        manifestSha256: snapshot.manifestSha256, receiptSha256: '2'.repeat(64)
      };
    }
  };
  const coordinator = {
    async importWorkspaceRepositorySnapshot() {
      return { status: 'imported', importId: '0'.repeat(64), receiptSha256: '1'.repeat(64) };
    },
    async verifyWorkspaceRepositoryImportReceipt() {
      return { verification: { status: 'pending', receiptSha256: '1'.repeat(64) } };
    },
    async getWorkspaceSnapshot() { return { revision: 1, files: [] }; }
  };
  await assert.rejects(() => materializeGitHubRepositoryWorkspace({
    provider, coordinator, projectId: 'e'.repeat(32),
    snapshotId: 'f'.repeat(8) + '-1111-2222-3333-444444444444', snapshot
  }), /GITHUB_WORKSPACE_IMPORT_READBACK_UNVERIFIED/);
});
