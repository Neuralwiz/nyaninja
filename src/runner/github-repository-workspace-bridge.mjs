import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { canonicalJson } from '../core/journal.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const GIT_BLOB = /^[a-f0-9]{40}$/i;
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const safeRepository = value => typeof value === 'string' &&
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..');
const safePath = value => typeof value === 'string' && value.length > 0 && value.length <= 512 &&
  !value.startsWith('/') && !/[\\\\\u0000-\u001f\u007f]/.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..');

function identityOf({ projectId, snapshotId, repository, commitSha, treeSha, manifestSha256 } = {}) {
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
      typeof snapshotId !== 'string' || !/^[a-f0-9-]{36}$/i.test(snapshotId) ||
      !safeRepository(repository) || !COMMIT.test(commitSha ?? '') ||
      !COMMIT.test(treeSha ?? '') || !DIGEST.test(manifestSha256 ?? '')) {
    fail('GITHUB_WORKSPACE_IMPORT_IDENTITY_INVALID');
  }
  return { projectId, snapshotId, repository, commitSha, treeSha, manifestSha256 };
}

function validateManifest(manifest, manifestSha256) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
      manifest.provider !== 'github' || !safeRepository(manifest.repository) ||
      !COMMIT.test(manifest.resolvedCommitSha ?? '') || !COMMIT.test(manifest.upstreamTreeSha ?? '') ||
      manifest.complete !== true || !['ready', 'ready_with_protected_exclusions'].includes(manifest.status) ||
      !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 1000 ||
      manifest.fileCount !== manifest.files.length ||
      !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0 || manifest.totalBytes > 64 * 1024 * 1024 ||
      !Array.isArray(manifest.unsupportedPaths) || manifest.unsupportedPaths.length !== 0 ||
      !Array.isArray(manifest.excludedPaths) ||
      (manifest.status === 'ready' && manifest.excludedPaths.length !== 0) ||
      (manifest.status === 'ready_with_protected_exclusions' && manifest.excludedPaths.length === 0) ||
      !DIGEST.test(manifestSha256 ?? '') ||
      sha256(canonicalJson(manifest)) !== manifestSha256) {
    fail('GITHUB_WORKSPACE_IMPORT_MANIFEST_INVALID');
  }
  const seen = new Set();
  let totalBytes = 0;
  for (const file of manifest.files) {
    if (!file || !safePath(file.path) || seen.has(file.path) ||
        !GIT_BLOB.test(file.sha ?? '') || !Number.isSafeInteger(file.size) ||
        file.size < 0 || file.size > 64 * 1024 * 1024) {
      fail('GITHUB_WORKSPACE_IMPORT_MANIFEST_FILE_INVALID');
    }
    seen.add(file.path);
    totalBytes += file.size;
  }
  if (totalBytes !== manifest.totalBytes) fail('GITHUB_WORKSPACE_IMPORT_MANIFEST_SIZE_MISMATCH');
}

/** Stable id shared by the importer and Mission Runner's read-side proof check. */
export function githubRepositoryWorkspaceImportId(input) {
  const identity = identityOf(input);
  return sha256('nyaninja:github-workspace-import:v1\n' + identity.projectId + '\n' +
    identity.snapshotId + '\n' + identity.manifestSha256);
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
  validateManifest(manifest, snapshot?.manifestSha256);
  const identity = identityOf({
    projectId, snapshotId, repository: manifest.repository,
    commitSha: manifest.resolvedCommitSha, treeSha: manifest.upstreamTreeSha,
    manifestSha256: snapshot.manifestSha256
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
        if (!source || seenPaths.has(file.path) || !safePath(file.path) ||
            file.size !== source.size ||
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
        if (content.includes('\0')) fail('GITHUB_WORKSPACE_IMPORT_FILE_NOT_TEXT');
        return { path: file.path, content };
      });
      if (seenPaths.size !== manifestFiles.size) fail('GITHUB_WORKSPACE_IMPORT_FILE_SET_MISMATCH');
      const receipt = await coordinator.importWorkspaceRepositorySnapshot({
        ...identity, importId, expectedRevision, files
      });
      const verified = await coordinator.verifyWorkspaceRepositoryImportReceipt({ importId });
      const expectedFiles = files.map(file => ({
        path: file.path, sha256: sha256(Buffer.from(file.content, 'utf8')),
        size: Buffer.byteLength(file.content, 'utf8')
      })).sort((a, b) => a.path.localeCompare(b.path));
      const receiptFiles = Array.isArray(receipt?.files)
        ? [...receipt.files].sort((a, b) => a.path.localeCompare(b.path)) : [];
      if (verified?.verification?.status !== 'verified' ||
          verified.verification.receiptSha256 !== receipt?.receiptSha256 ||
          verified.receipt?.receiptSha256 !== receipt?.receiptSha256 ||
          receipt?.status !== 'imported' || receipt?.importId !== importId ||
          receipt?.projectId !== identity.projectId || receipt?.snapshotId !== identity.snapshotId ||
          receipt?.repository !== identity.repository || receipt?.commitSha !== identity.commitSha ||
          receipt?.treeSha !== identity.treeSha || receipt?.manifestSha256 !== identity.manifestSha256 ||
          !Number.isSafeInteger(receipt?.revision) || receipt.revision < 1 ||
          !DIGEST.test(receipt?.receiptSha256 ?? '') ||
          !Number.isSafeInteger(receipt?.totalBytes) ||
          receipt.totalBytes !== expectedFiles.reduce((sum, file) => sum + file.size, 0) ||
          receiptFiles.length !== expectedFiles.length ||
          expectedFiles.some((file, index) => receiptFiles[index]?.path !== file.path ||
            receiptFiles[index]?.sha256 !== file.sha256 || receiptFiles[index]?.size !== file.size)) {
        fail('GITHUB_WORKSPACE_IMPORT_READBACK_UNVERIFIED');
      }
      const workspace = await coordinator.getWorkspaceSnapshot();
      const actual = [...(workspace?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
      if (workspace?.revision !== receipt.revision || actual.length !== receiptFiles.length ||
          receiptFiles.some((file, index) => actual[index]?.path !== file.path ||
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
      !durableReceipt || !DIGEST.test(durableReceipt.receiptSha256 ?? '')) {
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
