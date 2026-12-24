/**
 * Project-bound Linux repository laboratory.
 * Large repositories live on the execution filesystem, not in the Studio
 * workspace snapshot. Workspace contracts remain the Studio source of truth
 * for files they own; the laboratory never silently overwrites them.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const REPOSITORY_LABORATORY_SCHEMA = 'nyaninja/repository-laboratory/v1';
export const LABORATORY_ROOT = '/opt/nyaninja-lab';
export const STUDIO_WORKSPACE_ROOT = '/workspace';
export const STUDIO_MAX_FILES = 300;
export const STUDIO_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
export const STUDIO_MAX_FILE_BYTES = 256 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

export function studioWorkspaceLimits() {
  return Object.freeze({
    maxFiles: STUDIO_MAX_FILES,
    maxTotalBytes: STUDIO_MAX_TOTAL_BYTES,
    maxFileBytes: STUDIO_MAX_FILE_BYTES
  });
}

export function laboratoryExceedsStudioLimits({ fileCount, totalBytes, largestFileBytes } = {}) {
  const limits = studioWorkspaceLimits();
  return fileCount > limits.maxFiles || totalBytes > limits.maxTotalBytes || largestFileBytes > limits.maxFileBytes;
}

export function createRepositoryLaboratory({
  projectId,
  sourceRevision,
  owner = 'laboratory',
  fileCount,
  totalBytes,
  largestFileBytes = 0,
  treeDigest
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) fail('LABORATORY_PROJECT_INVALID');
  if (typeof sourceRevision !== 'string' || !(SHA1.test(sourceRevision) || SHA256.test(sourceRevision))) {
    fail('LABORATORY_SOURCE_REVISION_INVALID');
  }
  if (owner !== 'laboratory' && owner !== 'studio_workspace') fail('LABORATORY_OWNER_INVALID');
  if (!Number.isInteger(fileCount) || fileCount < 1 || fileCount > 20_000) fail('LABORATORY_FILE_COUNT_INVALID');
  if (!Number.isInteger(totalBytes) || totalBytes < 1) fail('LABORATORY_TOTAL_BYTES_INVALID');
  if (!SHA256.test(treeDigest ?? '')) fail('LABORATORY_TREE_DIGEST_INVALID');
  const exceeds = laboratoryExceedsStudioLimits({ fileCount, totalBytes, largestFileBytes });
  if (owner === 'studio_workspace' && exceeds) fail('LABORATORY_STUDIO_LIMIT_EXCEEDED');
  const body = {
    schema: REPOSITORY_LABORATORY_SCHEMA,
    projectId: projectId.trim(),
    sourceRevision,
    owner,
    root: owner === 'laboratory' ? LABORATORY_ROOT : STUDIO_WORKSPACE_ROOT,
    fileCount,
    totalBytes,
    largestFileBytes,
    treeDigest,
    exceedsStudioLimits: exceeds,
    competingSourceOfTruth: false
  };
  return Object.freeze({ ...body, identity: digest(body) });
}

export function verifyRepositoryLaboratory(laboratory) {
  if (!isRecord(laboratory) || laboratory.schema !== REPOSITORY_LABORATORY_SCHEMA) return false;
  try {
    return createRepositoryLaboratory(laboratory).identity === laboratory.identity &&
      laboratory.competingSourceOfTruth === false;
  } catch {
    return false;
  }
}

export function reconcileLaboratoryWithWorkspace({ laboratory, workspaceDigest, workspaceFileCount } = {}) {
  if (!verifyRepositoryLaboratory(laboratory)) fail('LABORATORY_INVALID');
  if (!SHA256.test(workspaceDigest ?? '') || !Number.isInteger(workspaceFileCount) || workspaceFileCount < 0) {
    fail('LABORATORY_WORKSPACE_IDENTITY_INVALID');
  }
  if (laboratory.owner === 'studio_workspace') {
    return Object.freeze({
      status: workspaceFileCount === laboratory.fileCount ? 'aligned' : 'diverged',
      owner: 'studio_workspace',
      laboratoryRoot: laboratory.root,
      workspaceRoot: STUDIO_WORKSPACE_ROOT,
      overwriteWorkspace: false
    });
  }
  return Object.freeze({
    status: laboratory.exceedsStudioLimits ? 'laboratory_authoritative' : 'laboratory_available',
    owner: 'laboratory',
    laboratoryRoot: LABORATORY_ROOT,
    workspaceRoot: STUDIO_WORKSPACE_ROOT,
    overwriteWorkspace: false,
    reason: laboratory.exceedsStudioLimits ? 'STUDIO_LIMITS_EXCEEDED' : null
  });
}
