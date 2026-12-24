/**
 * Deterministic named-file inspection target resolution and evidence records.
 * Unknown repository, revision or path stops the fast path instead of guessing.
 */
import { createHash } from 'node:crypto';
import {
  extractNamedCommitSha,
  extractNamedFilePaths,
  extractNamedRepositories,
  isEngineeringRepairRequest,
  isSourceInspectionRequest
} from './source-inspection-intent.mjs';

export const NAMED_FILE_INSPECTION_SCHEMA = 'nyaninja/named-file-inspection/v1';
const OWN_PRODUCT = /\b(?:nyaninja\w*|egen(?:\s+kodbas\w*)?|own codebase|your own|din egen)\b/i;

function contentHash(content) {
  return createHash('sha256').update(String(content ?? '')).digest('hex');
}

export function resolveNamedFileInspectionTarget(message = '', {
  ownProductRepository = 'Neuralwiz/nyaninja'
} = {}) {
  const value = String(message ?? '').trim();
  const repositories = extractNamedRepositories(value);
  const files = extractNamedFilePaths(value);
  const revision = extractNamedCommitSha(value);
  const ownProduct = OWN_PRODUCT.test(value);
  let repository = null;
  let repositoryStatus = 'unknown';
  if (repositories.length > 1) repositoryStatus = 'ambiguous';
  else if (repositories.length === 1) {
    repository = repositories[0];
    repositoryStatus = 'named';
  } else if (ownProduct) {
    repository = ownProductRepository;
    repositoryStatus = 'own_product';
  }

  let path = null;
  let pathStatus = 'unknown';
  if (files.exact.length > 1) pathStatus = 'ambiguous';
  else if (files.exact.length === 1) {
    path = files.exact[0];
    pathStatus = 'exact';
  } else if (files.basenames.length > 0) {
    pathStatus = 'basename_only';
  }

  const inspection = isSourceInspectionRequest(value) && !isEngineeringRepairRequest(value);
  const ready = inspection && repositoryStatus !== 'unknown' && repositoryStatus !== 'ambiguous' &&
    pathStatus === 'exact' && typeof repository === 'string' && typeof path === 'string';
  let reason = null;
  if (!inspection) reason = 'NOT_SOURCE_INSPECTION';
  else if (repositoryStatus === 'ambiguous') reason = 'REPOSITORY_AMBIGUOUS';
  else if (repositoryStatus === 'unknown') reason = 'REPOSITORY_UNKNOWN';
  else if (pathStatus === 'ambiguous') reason = 'PATH_AMBIGUOUS';
  else if (pathStatus === 'basename_only') reason = 'PATH_NOT_EXACT';
  else if (pathStatus !== 'exact') reason = 'PATH_UNKNOWN';

  return Object.freeze({
    schema: NAMED_FILE_INSPECTION_SCHEMA,
    inspection,
    ready,
    reason: ready ? null : reason,
    repository,
    repositoryStatus,
    path,
    paths: files.exact,
    pathStatus,
    revision,
    revisionStatus: revision ? 'named' : 'unpinned',
    guessRepository: false,
    guessPath: false
  });
}

function sameRepository(left, right) {
  return typeof left === 'string' && typeof right === 'string' &&
    left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function namedFileInspectionEvidence({
  repository = null,
  expectedRepository = null,
  commitSha = null,
  path = null,
  expectedPath = null,
  content = null,
  startLine = null,
  endLine = null,
  totalLines = null,
  sourceRead = false,
  pinnedSha = null,
  access = 'unknown',
  reason = null
} = {}) {
  const observedSha = typeof commitSha === 'string' ? commitSha.toLowerCase() : null;
  const expectedSha = typeof pinnedSha === 'string' ? pinnedSha.toLowerCase() : null;
  const repositoryMismatch = Boolean(expectedRepository && repository && !sameRepository(expectedRepository, repository));
  const pathMismatch = Boolean(expectedPath && path && expectedPath !== path);
  const stale = Boolean(observedSha && expectedSha && observedSha !== expectedSha);
  const identityMismatch = repositoryMismatch || pathMismatch;
  const pinned = Boolean(expectedSha);
  const read = sourceRead === true && typeof content === 'string' && !stale && !identityMismatch && pinned;
  return Object.freeze({
    schema: NAMED_FILE_INSPECTION_SCHEMA,
    repository: expectedRepository ?? repository,
    observedRepository: repository,
    commitSha: observedSha,
    pinnedSha: expectedSha,
    path: expectedPath ?? path,
    observedPath: path,
    contentSha256: read ? contentHash(content) : null,
    startLine: Number.isSafeInteger(startLine) ? startLine : null,
    endLine: Number.isSafeInteger(endLine) ? endLine : null,
    totalLines: Number.isSafeInteger(totalLines) ? totalLines : null,
    sourceRead: read,
    stale,
    access,
    reason: repositoryMismatch ? 'REPOSITORY_MISMATCH' : pathMismatch ? 'PATH_MISMATCH' : stale ? 'STALE_SNAPSHOT' : (!pinned && sourceRead === true ? 'REVISION_UNKNOWN' : reason),
    modelRequired: true
  });
}

export function renderNamedFileInspectionEvidence(evidence, content = null) {
  const record = evidence && typeof evidence === 'object' ? evidence : {};
  const lines = [
    'DETERMINISTIC NAMED-FILE INSPECTION (observation, not a model decision): ' + JSON.stringify({
      repository: record.repository ?? null,
      commitSha: record.commitSha ?? null,
      path: record.path ?? null,
      contentSha256: record.contentSha256 ?? null,
      startLine: record.startLine ?? null,
      endLine: record.endLine ?? null,
      sourceRead: record.sourceRead === true,
      stale: record.stale === true,
      access: record.access ?? 'unknown',
      reason: record.reason ?? null
    })
  ];
  if (record.sourceRead === true && typeof content === 'string') {
    lines.push('SOURCE CONTENT:\n' + content);
  } else {
    lines.push('The named file was not read. Do not invent its contents. Investigate the missing repository, revision, path or access.');
  }
  return lines.join('\n');
}

/**
 * Execute the known named-file read through injected tool adapters.
 * Adapters must still enforce authorization and repository access.
 */
export async function executeNamedFileInspection({
  target,
  diagnose,
  inspect,
  pinnedSha = null
} = {}) {
  if (!target?.ready) {
    return Object.freeze({
      status: 'investigate',
      evidence: namedFileInspectionEvidence({
        repository: target?.repository ?? null,
        path: target?.path ?? null,
        reason: target?.reason ?? 'NOT_READY',
        access: 'not_run'
      }),
      content: null
    });
  }
  if (typeof diagnose !== 'function' || typeof inspect !== 'function') {
    throw new Error('NAMED_FILE_INSPECTION_ADAPTERS_REQUIRED');
  }
  const diagnosis = await diagnose({ repository: target.repository });
  const diagnosedSha = typeof diagnosis?.commitSha === 'string' ? diagnosis.commitSha.toLowerCase() : null;
  if (diagnosis?.visibility && diagnosis.visibility !== 'public' && diagnosis.publicRead !== true) {
    return Object.freeze({
      status: 'investigate',
      diagnosis,
      evidence: namedFileInspectionEvidence({
        repository: target.repository,
        commitSha: diagnosedSha,
        pinnedSha: diagnosedSha,
        path: target.path,
        access: 'denied',
        reason: diagnosis.publicError ?? 'REPOSITORY_NOT_PUBLIC'
      }),
      content: null
    });
  }
  const revision = (typeof pinnedSha === 'string' && /^[a-f0-9]{40}$/i.test(pinnedSha) ? pinnedSha.toLowerCase() : null) ||
    target.revision || diagnosedSha;
  if (!revision) {
    return Object.freeze({
      status: 'investigate',
      diagnosis,
      evidence: namedFileInspectionEvidence({
        repository: target.repository,
        path: target.path,
        access: diagnosis?.visibility === 'public' ? 'public' : 'unconfirmed',
        reason: 'REVISION_UNKNOWN'
      }),
      content: null
    });
  }
  let read;
  try {
    read = await inspect({
      repository: target.repository,
      path: target.path,
      ref: revision,
      startLine: 1,
      lineCount: 400
    });
  } catch (error) {
    return Object.freeze({
      status: 'investigate',
      diagnosis,
      evidence: namedFileInspectionEvidence({
        repository: target.repository,
        commitSha: diagnosedSha,
        pinnedSha: revision,
        path: target.path,
        access: 'denied',
        reason: String(error?.message ?? 'GITHUB_SOURCE_READ_FAILED').slice(0, 120)
      }),
      content: null
    });
  }
  const evidence = namedFileInspectionEvidence({
    repository: read?.repository ?? target.repository,
    expectedRepository: target.repository,
    commitSha: read?.commitSha ?? diagnosedSha,
    pinnedSha: revision,
    path: read?.path ?? target.path,
    expectedPath: target.path,
    content: typeof read?.content === 'string' ? read.content : null,
    startLine: read?.startLine ?? null,
    endLine: read?.endLine ?? null,
    totalLines: read?.totalLines ?? null,
    sourceRead: read?.sourceRead === true && read?.requestedPathRead !== false,
    access: 'public',
    reason: read?.sourceRead === true ? null : (read?.reason ?? 'SOURCE_NOT_READ')
  });
  return Object.freeze({
    status: evidence.sourceRead ? 'read' : 'investigate',
    diagnosis,
    read,
    evidence,
    content: evidence.sourceRead ? read.content : null
  });
}
