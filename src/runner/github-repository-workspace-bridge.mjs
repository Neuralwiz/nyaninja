import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');

function identityOf({ projectId, snapshotId, repository, commitSha, treeSha, manifestSha256 } = {}) {
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
      typeof snapshotId !== 'string' || !/^[a-f0-9-]{36}$/.test(snapshotId) ||
      typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      !COMMIT.test(commitSha ?? '') || !COMMIT.test(treeSha ?? '') || !DIGEST.test(manifestSha256 ?? '')) {
    fail('GITHUB_WORKSPACE_IMPORT_IDENTITY_INVALID');
  }
  return { projectId, snapshotId, repository, commitSha, treeSha, manifestSha256 };
}

/** Stable id shared by the importer and Mission Runner's read-side proof check. */
export function githubRepositoryWorkspaceImportId(input) {
  const identity = identityOf(input);
  return sha256('nyaninja:github-workspace-import:v1\n' + identity.projectId + '\n' + identity.snapshotId + '\n' + identity.manifestSha256);
}

/**
 * Connect the GitHub provider's verified blob materializer to the project's
 * existing atomic, durable repository-import store. The provider verifies Git
 * blob SHA-1 and UTF-8 before this callback receives file bytes; the workspace
 * store then commits the complete set atomically and supplies a read-back proof.
 */
export async function materializeGitHubRepositoryWorkspace({
  provider, coordinator, projectId, snapshotId, snapshot, expectedRevision = 0
} = {}) {
  if (typeof provider?.materializeSnapshot !== 'function' ||
      typeof coordinator?.importWorkspaceRepositorySnapshot !== 'function' ||
      typeof coordinator?.verifyWorkspaceRepositoryImportReceipt !== 'function' ||
      typeof coordinator?.getWorkspaceSnapshot !== 'function' ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    fail('GITHUB_WORKSPACE_IMPORT_BRIDGE_CONFIGURATION_INVALID');
  }
  const manifest = snapshot?.manifest;
  const identity = identityOf({
    projectId, snapshotId, repository: manifest?.repository,
    commitSha: manifest?.resolvedCommitSha, treeSha: manifest?.upstreamTreeSha,
    manifestSha256: snapshot?.manifestSha256
  });
  const importId = githubRepositoryWorkspaceImportId(identity);
  let durableReceipt = null;
  const materialized = await provider.materializeSnapshot({
    snapshot,
    writeFiles: async batch => {
      if (batch?.repository !== identity.repository ||
          batch?.commitSha !== identity.commitSha ||
          batch?.manifestSha256 !== identity.manifestSha256 ||
          !Array.isArray(batch.files) || batch.files.length !== manifest.files.length) {
        fail('GITHUB_WORKSPACE_IMPORT_PROVIDER_IDENTITY_MISMATCH');
      }
      const manifestFiles = new Map(manifest.files.map(file => [file.path, file]));
      const seenPaths = new Set();
      const files = batch.files.map(file => {
        const source = manifestFiles.get(file?.path);
        if (!source || seenPaths.has(file.path) || file.size !== source.size ||
            typeof file.gitBlobSha !== 'string' || file.gitBlobSha.toLowerCase() !== source.sha.toLowerCase() ||
            typeof file.sha256 !== 'string' || !DIGEST.test(file.sha256)) {
          fail('GITHUB_WORKSPACE_IMPORT_FILE_MANIFEST_MISMATCH');
        }
        seenPaths.add(file.path);
        if (typeof file.contentBase64 !== 'string' ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.contentBase64)) {
          fail('GITHUB_WORKSPACE_IMPORT_FILE_ENCODING_INVALID');
        }
        const bytes = Buffer.from(file.contentBase64, 'base64');
        if (bytes.toString('base64') !== file.contentBase64 || bytes.byteLength !== source.size) {
          fail('GITHUB_WORKSPACE_IMPORT_FILE_SIZE_MISMATCH');
        }
        if (sha256(bytes) !== file.sha256) fail('GITHUB_WORKSPACE_IMPORT_FILE_DIGEST_MISMATCH');
        let content;
        try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { fail('GITHUB_WORKSPACE_IMPORT_FILE_NOT_UTF8'); }
        return { path: file.path, content };
      });
      if (seenPaths.size !== manifestFiles.size) fail('GITHUB_WORKSPACE_IMPORT_FILE_SET_MISMATCH');
      const receipt = await coordinator.importWorkspaceRepositorySnapshot({
        ...identity, importId, expectedRevision, files
      });
      const verified = await coordinator.verifyWorkspaceRepositoryImportReceipt({ importId });
      if (verified?.verification?.status !== 'verified' ||
          verified.verification.receiptSha256 !== receipt?.receiptSha256 ||
          verified.receipt?.receiptSha256 !== receipt?.receiptSha256 ||
          receipt?.status !== 'imported' || receipt?.importId !== importId ||
          receipt?.repository !== identity.repository || receipt?.commitSha !== identity.commitSha ||
          receipt?.treeSha !== identity.treeSha || receipt?.manifestSha256 !== identity.manifestSha256) {
        fail('GITHUB_WORKSPACE_IMPORT_READBACK_UNVERIFIED');
      }
      const workspace = await coordinator.getWorkspaceSnapshot();
      const actual = [...(workspace?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
      const imported = [...receipt.files].sort((a, b) => a.path.localeCompare(b.path));
      if (workspace?.revision !== receipt.revision || actual.length !== imported.length ||
          imported.some((file, index) => actual[index]?.path !== file.path ||
            actual[index]?.sha256 !== file.sha256 || actual[index]?.size !== file.size)) {
        fail('GITHUB_WORKSPACE_IMPORT_READBACK_MISMATCH');
      }
      durableReceipt = receipt;
      return { committed: true, durable: true, receiptSha256: receipt.receiptSha256 };
    }
  });
  if (materialized?.status !== 'materialized' ||
      materialized.repository !== identity.repository ||
      materialized.commitSha !== identity.commitSha ||
      materialized.manifestSha256 !== identity.manifestSha256 ||
      !DIGEST.test(materialized.receiptSha256 ?? '') ||
      !durableReceipt || durableReceipt.receiptSha256 === undefined) {
    fail('GITHUB_WORKSPACE_IMPORT_MATERIALIZATION_UNCONFIRMED');
  }
  return Object.freeze({
    status: 'verified_materialized',
    ...identity,
    importId,
    workspaceReceiptSha256: durableReceipt.receiptSha256,
    providerReceiptSha256: materialized.receiptSha256,
    revision: durableReceipt.revision,
    fileCount: durableReceipt.files.length,
    totalBytes: durableReceipt.totalBytes
  });
}
