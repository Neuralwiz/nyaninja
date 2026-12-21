import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { githubRepositoryWorkspaceImportId, materializeGitHubRepositoryWorkspace } from './github-repository-workspace-bridge.mjs';
import { assessRepositoryWorkspaceManifest } from './repository-workspace-preflight.mjs';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const SNAPSHOT_ID = /^[a-f0-9-]{36}$/i;
const ACCOUNT_ID = /^\d{1,20}$/;
const fail = code => { throw new Error(code); };

function receiptMatchesSnapshot(receipt, { projectId, snapshotId, record }) {
  return receipt?.projectId === projectId && receipt?.snapshotId === snapshotId &&
    receipt?.repository === record.repository && receipt?.commitSha === record.resolvedCommitSha &&
    receipt?.treeSha === record.manifest.upstreamTreeSha &&
    receipt?.manifestSha256 === record.manifestSha256;
}

async function readVerifiedImport({ coordinator, projectId, snapshotId, record, importId }) {
  const priorReceipt = await coordinator.getWorkspaceRepositoryImportReceipt({ importId });
  if (!priorReceipt) return null;
  const verified = await coordinator.verifyWorkspaceRepositoryImportReceipt({ importId });
  if (!receiptMatchesSnapshot(verified.receipt, { projectId, snapshotId, record })) {
    fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_IDENTITY_MISMATCH');
  }
  const workspace = await coordinator.getWorkspaceSnapshot();
  const imported = verified.receipt.files;
  const actual = [...(workspace?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
  if (workspace?.revision !== verified.receipt.revision || actual.length !== imported.length ||
      imported.some((file, index) => actual[index]?.path !== file.path ||
        actual[index]?.sha256 !== file.sha256 || actual[index]?.size !== file.size)) {
    fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_READBACK_MISMATCH');
  }
  return {
    ok: true,
    materialization: 'verified',
    replayed: true,
    snapshotId,
    importId,
    repository: verified.receipt.repository,
    commitSha: verified.receipt.commitSha,
    manifestSha256: verified.receipt.manifestSha256,
    workspaceRevision: verified.receipt.revision,
    fileCount: imported.length,
    totalBytes: verified.receipt.totalBytes,
    receiptSha256: verified.receipt.receiptSha256
  };
}

/**
 * Materialize one stored GitHub snapshot into the existing empty project workspace.
 * Replays a previously verified import instead of fetching GitHub again.
 */
export async function runStoredGitHubWorkspaceMaterialization({
  coordinator,
  projectId,
  snapshotId,
  accountId = null,
  loadConnection,
  providerFactory,
  materialize = materializeGitHubRepositoryWorkspace
} = {}) {
  if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '') ||
      typeof coordinator?.getGitHubRepositorySnapshot !== 'function' ||
      typeof coordinator?.getWorkspaceRepositoryImportReceipt !== 'function' ||
      typeof coordinator?.verifyWorkspaceRepositoryImportReceipt !== 'function' ||
      typeof coordinator?.getWorkspaceSnapshot !== 'function' ||
      typeof coordinator?.listProjectConnections !== 'function' ||
      typeof loadConnection !== 'function' || typeof providerFactory !== 'function' ||
      typeof materialize !== 'function') {
    fail('GITHUB_WORKSPACE_MATERIALIZATION_CONFIGURATION_INVALID');
  }

  const record = await coordinator.getGitHubRepositorySnapshot({ projectId, snapshotId });
  if (!record) fail('GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND');
  const preflight = assessRepositoryWorkspaceManifest(record.manifest);
  if (!preflight.ready) {
    const error = new Error('GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED');
    error.preflight = preflight;
    throw error;
  }

  const importId = githubRepositoryWorkspaceImportId({
    projectId,
    snapshotId,
    repository: record.repository,
    commitSha: record.resolvedCommitSha,
    treeSha: record.manifest.upstreamTreeSha,
    manifestSha256: record.manifestSha256
  });
  const replayed = await readVerifiedImport({ coordinator, projectId, snapshotId, record, importId });
  if (replayed) return replayed;

  const workspace = await coordinator.getWorkspaceSnapshot();
  if ((workspace?.files?.length ?? 0) > 0 || (workspace?.revision ?? 0) !== 0) {
    fail('GITHUB_WORKSPACE_NOT_EMPTY');
  }

  const connections = (await coordinator.listProjectConnections({ projectId }))
    .filter(item => item?.provider === 'github');
  const selectedAccountId = accountId ?? (connections.length === 1 ? connections[0].accountId : null);
  if (!selectedAccountId) fail('GITHUB_ACCOUNT_SELECTION_REQUIRED');
  if (!ACCOUNT_ID.test(selectedAccountId)) fail('GITHUB_ACCOUNT_ID_INVALID');

  const loaded = await loadConnection(selectedAccountId);
  if (!loaded?.credentials?.accessToken) fail('GITHUB_CONNECTION_CREDENTIAL_INVALID');
  const provider = providerFactory({ accessToken: loaded.credentials.accessToken });
  const materialization = await materialize({
    provider,
    coordinator,
    projectId,
    snapshotId,
    snapshot: { manifest: record.manifest, manifestSha256: record.manifestSha256 }
  });
  return {
    ok: true,
    materialization: 'verified',
    replayed: false,
    snapshotId,
    importId: materialization.importId,
    repository: materialization.repository,
    commitSha: materialization.commitSha,
    manifestSha256: materialization.manifestSha256,
    workspaceRevision: materialization.revision,
    fileCount: materialization.fileCount,
    totalBytes: materialization.totalBytes,
    receiptSha256: materialization.workspaceReceiptSha256
  };
}

export function githubWorkspaceMaterializeAction({
  projectId, missionId, snapshotId, accountId, repository, commitSha, manifestSha256
} = {}) {
  if (!PROJECT_ID.test(projectId ?? '') || typeof missionId !== 'string' || !missionId ||
      !SNAPSHOT_ID.test(snapshotId ?? '') || !ACCOUNT_ID.test(accountId ?? '') ||
      typeof repository !== 'string' || typeof commitSha !== 'string' ||
      !/^[a-f0-9]{64}$/.test(manifestSha256 ?? '')) {
    fail('GITHUB_WORKSPACE_MATERIALIZE_ACTION_INVALID');
  }
  return {
    schema: 'nyaninja/github-workspace-materialize/v1',
    kind: 'github.workspace.materialize',
    projectId,
    missionId,
    snapshotId,
    accountId,
    repository,
    commitSha,
    manifestSha256
  };
}

export function githubWorkspaceMaterializePermitId({ projectId, missionId, action }) {
  return 'gh_' + createHash('sha256').update(canonicalJson({
    projectId, missionId, ownerId: projectId, action
  })).digest('hex').slice(0, 48);
}

function actionDigest(action) {
  return createHash('sha256').update(canonicalJson(action)).digest('hex');
}

async function loadMaterializeTarget({ coordinator, projectId, snapshotId, accountId }) {
  if (!SNAPSHOT_ID.test(snapshotId ?? '') || !ACCOUNT_ID.test(accountId ?? '')) {
    fail('GITHUB_SNAPSHOT_MATERIALIZATION_INPUT_INVALID');
  }
  const record = await coordinator.getGitHubRepositorySnapshot({ projectId, snapshotId });
  if (!record) fail('GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND');
  return record;
}

/**
 * Owner-permit gate for Operator materialization. A verified replay of the same
 * import may proceed without a new permit. A first import stays pending until
 * the owner approves the exact snapshot identity.
 */
export async function authorizeGitHubWorkspaceMaterialize({
  coordinator, projectId, missionId, arguments: args
} = {}) {
  if (typeof missionId !== 'string' || !missionId ||
      typeof coordinator?.createOwnerPermit !== 'function' ||
      typeof coordinator?.consumeOwnerPermit !== 'function' ||
      typeof coordinator?.getGitHubRepositorySnapshot !== 'function') {
    return { decision: { allowed: false, reason: 'GITHUB_WORKSPACE_MATERIALIZE_APPROVAL_UNAVAILABLE' } };
  }
  let record;
  try {
    record = await loadMaterializeTarget({
      coordinator, projectId, snapshotId: args?.snapshotId, accountId: args?.accountId
    });
  } catch (error) {
    return { decision: { allowed: false, reason: String(error?.message ?? 'GITHUB_SNAPSHOT_MATERIALIZATION_INPUT_INVALID') } };
  }
  const preflight = assessRepositoryWorkspaceManifest(record.manifest);
  if (!preflight.ready) {
    return { decision: { allowed: false, reason: 'GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED' } };
  }
  const importId = githubRepositoryWorkspaceImportId({
    projectId,
    snapshotId: record.snapshotId,
    repository: record.repository,
    commitSha: record.resolvedCommitSha,
    treeSha: record.manifest.upstreamTreeSha,
    manifestSha256: record.manifestSha256
  });
  try {
    const replayed = await readVerifiedImport({
      coordinator, projectId, snapshotId: record.snapshotId, record, importId
    });
    if (replayed) return { decision: { allowed: true, replayed: true } };
  } catch (error) {
    return { decision: { allowed: false, reason: String(error?.message ?? 'PROJECT_WORKSPACE_REPOSITORY_IMPORT_READBACK_MISMATCH') } };
  }
  const workspace = await coordinator.getWorkspaceSnapshot();
  if ((workspace?.files?.length ?? 0) > 0 || (workspace?.revision ?? 0) !== 0) {
    return { decision: { allowed: false, reason: 'GITHUB_WORKSPACE_NOT_EMPTY' } };
  }
  const action = githubWorkspaceMaterializeAction({
    projectId,
    missionId,
    snapshotId: record.snapshotId,
    accountId: args.accountId,
    repository: record.repository,
    commitSha: record.resolvedCommitSha,
    manifestSha256: record.manifestSha256
  });
  const permitId = githubWorkspaceMaterializePermitId({ projectId, missionId, action });
  const permit = await coordinator.createOwnerPermit({
    permitId, projectId, missionId, ownerId: projectId, action
  });
  if (permit.status === 'approved') {
    return { decision: { allowed: true, approved: true, permitId } };
  }
  if (permit.status === 'consumed') {
    return { decision: { allowed: false, reason: 'GITHUB_WORKSPACE_MATERIALIZE_PERMIT_CONSUMED' } };
  }
  if (permit.status !== 'pending') {
    return { decision: { allowed: false, reason: 'GITHUB_WORKSPACE_MATERIALIZE_PERMIT_' + String(permit.status).toUpperCase() } };
  }
  return {
    decision: { allowed: true, requiresApproval: true, reason: 'OWNER_APPROVAL_REQUIRED', permitId },
    approvalRequest: {
      taskId: 'github-workspace',
      permitId,
      actionDigest: permit.actionDigest,
      toolName: 'github_materialize_workspace',
      expiresAt: permit.expiresAt,
      status: permit.status,
      summary: 'Importera ' + record.repository + ' @ ' + record.resolvedCommitSha.slice(0, 12) +
        ' till den tomma projektarbetsytan (' + record.fileCount + ' filer)'
    }
  };
}

export async function consumeGitHubWorkspaceMaterializePermit({
  coordinator, projectId, missionId, snapshotId, accountId
} = {}) {
  if (typeof missionId !== 'string' || !missionId ||
      typeof coordinator?.getOwnerPermit !== 'function' ||
      typeof coordinator?.consumeOwnerPermit !== 'function') {
    return null;
  }
  const record = await coordinator.getGitHubRepositorySnapshot({ projectId, snapshotId });
  if (!record) return null;
  const action = githubWorkspaceMaterializeAction({
    projectId, missionId, snapshotId, accountId,
    repository: record.repository,
    commitSha: record.resolvedCommitSha,
    manifestSha256: record.manifestSha256
  });
  const permitId = githubWorkspaceMaterializePermitId({ projectId, missionId, action });
  const permit = await coordinator.getOwnerPermit({ permitId, projectId, ownerId: projectId });
  if (permit?.status !== 'approved') return permit ?? null;
  return coordinator.consumeOwnerPermit({
    permitId, projectId, missionId, ownerId: projectId, action, actionDigest: actionDigest(action)
  });
}
