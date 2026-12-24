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
export const LABORATORY_STAGING_ROOT = '/opt/nyaninja-lab.next';
export const STUDIO_WORKSPACE_ROOT = '/workspace';
export const STUDIO_MAX_FILES = 300;
export const STUDIO_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
export const STUDIO_MAX_FILE_BYTES = 256 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256Bytes = value => createHash('sha256').update(value).digest('hex');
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

export function assertLaboratoryPath(path) {
  if (typeof path !== 'string' || !path || path.length > 240 || path.startsWith('/') || path.includes('\\') ||
      path.split('/').some(part => !part || part === '.' || part === '..')) {
    fail('LABORATORY_PATH_DENIED');
  }
  return path;
}

export function hashLaboratoryManifest(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 20_000) fail('LABORATORY_FILES_INVALID');
  const seen = new Set();
  const rows = files.map(file => {
    if (!isRecord(file)) fail('LABORATORY_FILE_INVALID');
    const path = assertLaboratoryPath(file.path);
    if (file.symlink === true || file.type === 'symlink') fail('LABORATORY_SYMLINK_DENIED');
    if (seen.has(path)) fail('LABORATORY_PATH_DUPLICATE');
    seen.add(path);
    let sha256 = file.sha256;
    if (typeof file.content === 'string') {
      const computed = sha256Bytes(file.content);
      if (sha256 && sha256 !== computed) fail('LABORATORY_HASH_MISMATCH');
      sha256 = computed;
    }
    if (!SHA256.test(sha256 ?? '')) fail('LABORATORY_HASH_INVALID');
    return { path, sha256 };
  }).sort((left, right) => left.path.localeCompare(right.path));
  return Object.freeze({
    files: Object.freeze(rows),
    fileCount: rows.length,
    treeDigest: digest(rows)
  });
}

export function createRepositoryLaboratory({
  projectId,
  sourceRevision,
  owner = 'laboratory',
  fileCount,
  totalBytes,
  largestFileBytes = 0,
  treeDigest,
  files = null,
  manifest: storedManifest = null,
  publication = 'published'
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) fail('LABORATORY_PROJECT_INVALID');
  if (typeof sourceRevision !== 'string' || !(SHA1.test(sourceRevision) || SHA256.test(sourceRevision))) {
    fail('LABORATORY_SOURCE_REVISION_INVALID');
  }
  if (owner !== 'laboratory' && owner !== 'studio_workspace') fail('LABORATORY_OWNER_INVALID');
  if (!['published', 'staging', 'interrupted'].includes(publication)) fail('LABORATORY_PUBLICATION_INVALID');
  let manifest = Array.isArray(storedManifest) ? storedManifest : null;
  if (files != null) {
    manifest = hashLaboratoryManifest(files);
    if (fileCount != null && fileCount !== manifest.fileCount) fail('LABORATORY_FILE_COUNT_MISMATCH');
    if (treeDigest != null && treeDigest !== manifest.treeDigest) fail('LABORATORY_TREE_DIGEST_MISMATCH');
    fileCount = manifest.fileCount;
    treeDigest = manifest.treeDigest;
  } else if (manifest) {
    const normalized = hashLaboratoryManifest(manifest);
    if (treeDigest != null && treeDigest !== normalized.treeDigest) fail('LABORATORY_TREE_DIGEST_MISMATCH');
    manifest = normalized;
    fileCount = fileCount ?? normalized.fileCount;
    treeDigest = treeDigest ?? normalized.treeDigest;
  }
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
    manifest: manifest?.files ?? null,
    publication,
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

function manifestsEqual(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((row, index) => row.path === right[index].path && row.sha256 === right[index].sha256);
}

export function reconcileLaboratoryWithWorkspace({
  laboratory,
  workspaceDigest,
  workspaceFileCount,
  workspaceFiles = null,
  laboratoryFiles = null,
  expectedSourceRevision = null,
  concurrentEdit = false,
  publicationInterrupted = false
} = {}) {
  if (!verifyRepositoryLaboratory(laboratory)) fail('LABORATORY_INVALID');
  if (!SHA256.test(workspaceDigest ?? '') || !Number.isInteger(workspaceFileCount) || workspaceFileCount < 0) {
    fail('LABORATORY_WORKSPACE_IDENTITY_INVALID');
  }
  if (publicationInterrupted === true || laboratory.publication === 'interrupted' || laboratory.publication === 'staging') {
    return Object.freeze({
      status: 'publication_interrupted',
      owner: laboratory.owner,
      laboratoryRoot: laboratory.root,
      workspaceRoot: STUDIO_WORKSPACE_ROOT,
      overwriteWorkspace: false,
      overwriteLaboratory: false,
      reason: 'LABORATORY_PUBLICATION_INTERRUPTED'
    });
  }
  if (concurrentEdit === true) {
    return Object.freeze({
      status: 'conflict',
      owner: laboratory.owner,
      laboratoryRoot: laboratory.root,
      workspaceRoot: STUDIO_WORKSPACE_ROOT,
      overwriteWorkspace: false,
      overwriteLaboratory: false,
      reason: 'LABORATORY_CONCURRENT_EDIT'
    });
  }
  if (expectedSourceRevision && expectedSourceRevision !== laboratory.sourceRevision) {
    return Object.freeze({
      status: 'stale_revision',
      owner: laboratory.owner,
      laboratoryRoot: laboratory.root,
      workspaceRoot: STUDIO_WORKSPACE_ROOT,
      overwriteWorkspace: false,
      overwriteLaboratory: false,
      reason: 'LABORATORY_STALE_REVISION'
    });
  }

  const workspaceManifest = workspaceFiles ? hashLaboratoryManifest(workspaceFiles) : null;
  const laboratoryManifest = laboratoryFiles
    ? hashLaboratoryManifest(laboratoryFiles)
    : (Array.isArray(laboratory.manifest) ? { files: laboratory.manifest, fileCount: laboratory.manifest.length, treeDigest: digest(laboratory.manifest) } : null);

  if (laboratory.owner === 'studio_workspace') {
    if (!workspaceManifest || !laboratoryManifest) {
      return Object.freeze({
        status: 'unverified',
        owner: 'studio_workspace',
        laboratoryRoot: laboratory.root,
        workspaceRoot: STUDIO_WORKSPACE_ROOT,
        overwriteWorkspace: false,
        overwriteLaboratory: false,
        reason: 'LABORATORY_CONTENT_MANIFEST_REQUIRED'
      });
    }
    const aligned = workspaceManifest.treeDigest === laboratory.treeDigest &&
      workspaceManifest.treeDigest === laboratoryManifest.treeDigest &&
      manifestsEqual(workspaceManifest.files, laboratoryManifest.files) &&
      workspaceDigest === laboratory.treeDigest;
    return Object.freeze({
      status: aligned ? 'aligned' : 'diverged',
      owner: 'studio_workspace',
      laboratoryRoot: laboratory.root,
      workspaceRoot: STUDIO_WORKSPACE_ROOT,
      overwriteWorkspace: false,
      overwriteLaboratory: false,
      workspaceDigest,
      laboratoryDigest: laboratory.treeDigest,
      fileCountMatch: workspaceFileCount === laboratory.fileCount,
      contentMatch: aligned
    });
  }

  const contentConflict = Boolean(workspaceManifest && laboratoryManifest &&
    workspaceManifest.treeDigest !== laboratoryManifest.treeDigest);
  return Object.freeze({
    status: contentConflict
      ? 'diverged'
      : (laboratory.exceedsStudioLimits ? 'laboratory_authoritative' : 'laboratory_available'),
    owner: 'laboratory',
    laboratoryRoot: LABORATORY_ROOT,
    workspaceRoot: STUDIO_WORKSPACE_ROOT,
    overwriteWorkspace: false,
    overwriteLaboratory: false,
    reason: contentConflict ? 'LABORATORY_CONTENT_DIVERGED' : (laboratory.exceedsStudioLimits ? 'STUDIO_LIMITS_EXCEEDED' : null),
    workspaceDigest,
    laboratoryDigest: laboratory.treeDigest
  });
}

export function planLaboratoryPublication({ current = null, nextFiles, sourceRevision, expectedSourceRevision = null } = {}) {
  const manifest = hashLaboratoryManifest(nextFiles);
  if (expectedSourceRevision && current?.sourceRevision && current.sourceRevision !== expectedSourceRevision) {
    fail('LABORATORY_STALE_REVISION');
  }
  if (current && current.sourceRevision !== sourceRevision && current.publication === 'published') {
    return Object.freeze({
      status: 'conflict',
      reason: 'LABORATORY_CONCURRENT_EDIT',
      overwriteLaboratory: false,
      stagingRoot: LABORATORY_STAGING_ROOT,
      publishRoot: LABORATORY_ROOT
    });
  }
  return Object.freeze({
    status: 'ready',
    stagingRoot: LABORATORY_STAGING_ROOT,
    publishRoot: LABORATORY_ROOT,
    treeDigest: manifest.treeDigest,
    fileCount: manifest.fileCount,
    overwriteWorkspace: false
  });
}
