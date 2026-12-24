/**
 * Revision-pinned observation batches derived from existing journal receipts.
 * This is not a second journal, cache store or agent loop. Missing files stay
 * incomplete. Conflicting hashes for the same revision and path fail closed.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const OBSERVATION_BATCH_SCHEMA = 'nyaninja/observation-batch/v1';
const SOURCE_TOOLS = new Set(['github_inspect_public_source', 'github_inspect_source']);
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function observationFromReceipt(entry) {
  if (entry?.kind !== 'tool' || !SOURCE_TOOLS.has(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const input = isRecord(entry.input) ? entry.input : {};
  const repository = clip(output.repository ?? input.repository, 201);
  const commitSha = COMMIT.test(output.commitSha ?? '') ? output.commitSha.toLowerCase() : null;
  const path = clip(output.path ?? input.path ?? output.requestedPath, 240);
  const query = clip(output.query ?? input.query, 80);
  if (!repository || (!path && !query && output.knowledgeState !== 'manifest_listed')) return null;
  const contentSha256 = SHA256.test(output.contentSha256 ?? '') ? output.contentSha256 : null;
  const incomplete = entry.status !== 'ok' || output.sourceRead === false || output.status === 'incomplete' ||
    output.knowledgeState === 'source_not_read' || (path && typeof output.content !== 'string' && output.knowledgeState !== 'manifest_listed');
  const startLine = Number.isSafeInteger(output.startLine) ? output.startLine
    : Number.isSafeInteger(input.startLine) ? input.startLine : null;
  const endLine = Number.isSafeInteger(output.endLine) ? output.endLine : null;
  return {
    receiptId: clip(entry.id, 40),
    tool: entry.name,
    repository,
    commitSha,
    path: path ?? null,
    query: query ?? null,
    startLine,
    endLine,
    contentSha256,
    status: incomplete ? 'incomplete' : (output.knowledgeState === 'manifest_listed' ? 'manifest_listed' : 'observed'),
    cacheHit: output.cacheHit === true,
    coalesced: output.coalesced === true,
    requestedRef: clip(input.ref, 255),
    reason: clip(output.reason ?? output.error, 120)
  };
}

function batchDigest(body) {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

/**
 * Compose one bounded batch from the latest contiguous GitHub source receipts
 * that share a repository and exact commit. Mixed revisions fail closed.
 */
export function composeObservationBatch({
  receipts = [],
  projectId = null,
  missionId = null,
  runId = null,
  repository = null,
  commitSha = null,
  batchId = null
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const observations = [];
  for (const entry of rows) {
    const observation = observationFromReceipt(entry);
    if (observation) observations.push(observation);
  }
  if (!observations.length) return null;

  const latest = observations.at(-1);
  const pinnedRepository = clip(repository, 201) ?? latest.repository;
  const repositoryObservations = observations.filter(item =>
    item.repository.toLowerCase() === pinnedRepository.toLowerCase()
  ).slice(-8);
  const observedRevisions = [...new Set(repositoryObservations.map(item => item.commitSha).filter(Boolean))];
  const explicitCommit = COMMIT.test(commitSha ?? '') ? commitSha.toLowerCase() : null;
  const mixedWithoutPin = !explicitCommit && observedRevisions.length > 1;
  const pinnedCommit = explicitCommit ?? (mixedWithoutPin ? null : (latest.commitSha ?? observedRevisions[0] ?? null));
  const selected = mixedWithoutPin
    ? repositoryObservations
    : repositoryObservations.filter(item => !pinnedCommit || item.commitSha === pinnedCommit);

  const hashes = new Map();
  const conflicts = [];
  for (const item of selected) {
    if (!item.path || !item.contentSha256 || !item.commitSha) continue;
    const key = item.repository.toLowerCase() + '@' + item.commitSha + ':' + item.path;
    const prior = hashes.get(key);
    if (prior && prior !== item.contentSha256) {
      conflicts.push({ path: item.path, commitSha: item.commitSha, hashes: [prior, item.contentSha256] });
    } else {
      hashes.set(key, item.contentSha256);
    }
  }

  const revisions = [...new Set(selected.map(item => item.commitSha).filter(Boolean))];
  const missingCommit = selected.some(item => !item.commitSha);
  const mixedRevision = mixedWithoutPin || revisions.length > 1 || (pinnedCommit && revisions.some(sha => sha !== pinnedCommit));
  const incomplete = selected.filter(item => item.status === 'incomplete');
  const mutableRef = selected.some(item => item.requestedRef && !COMMIT.test(item.requestedRef) && item.commitSha);

  let status = 'complete';
  if (conflicts.length) status = 'conflict';
  else if (mixedRevision || missingCommit) status = 'revision_mismatch';
  else if (incomplete.length) status = 'incomplete';
  else if (!selected.length) status = 'empty';

  const receiptIds = selected.map(item => item.receiptId).filter(Boolean);
  const stableBatchId = typeof batchId === 'string' && batchId
    ? batchId
    : 'obs_' + createHash('sha256').update(canonicalJson({
      projectId: clip(projectId, 120),
      missionId: clip(missionId, 128),
      runId: clip(runId, 128),
      repository: pinnedRepository,
      commitSha: mixedRevision ? null : (pinnedCommit ?? null),
      receiptIds
    })).digest('hex').slice(0, 24);
  const body = {
    schema: OBSERVATION_BATCH_SCHEMA,
    batchId: stableBatchId,
    projectId: clip(projectId, 120),
    missionId: clip(missionId, 128),
    runId: clip(runId, 128),
    repository: pinnedRepository,
    commitSha: mixedRevision ? null : (pinnedCommit ?? null),
    observationType: selected.every(item => item.status === 'manifest_listed') ? 'manifest' : 'github_source',
    files: selected.map(item => ({
      path: item.path,
      query: item.query,
      startLine: item.startLine,
      endLine: item.endLine,
      contentSha256: item.contentSha256,
      status: conflicts.some(conflict => conflict.path === item.path) ? 'conflict' : item.status,
      cacheHit: item.cacheHit,
      coalesced: item.coalesced,
      receiptId: item.receiptId,
      tool: item.tool
    })),
    status,
    cache: {
      hits: selected.filter(item => item.cacheHit).length,
      coalesced: selected.filter(item => item.coalesced).length
    },
    provenance: {
      receiptIds: selected.map(item => item.receiptId).filter(Boolean),
      tools: [...new Set(selected.map(item => item.tool))]
    },
    missingEvidence: incomplete.map(item => ({
      path: item.path, query: item.query, reason: item.reason ?? 'SOURCE_NOT_READ', receiptId: item.receiptId
    })),
    conflicts,
    revisionPinned: Boolean(pinnedCommit) && !mixedRevision && !missingCommit,
    mutableRefResolved: mutableRef === true,
    authority: { authorizesTools: false, claimsSuccess: false, outcomeVerification: 'not_run' }
  };
  return Object.freeze({ ...body, batchDigest: batchDigest(body) });
}

export function observationBatchRemainsIncomplete(batch) {
  if (!batch || batch.schema !== OBSERVATION_BATCH_SCHEMA) return false;
  return batch.status !== 'complete' || batch.conflicts.length > 0 || batch.missingEvidence.length > 0;
}

export function observationBatchEligibleForReuse(batch) {
  if (!batch || batch.schema !== OBSERVATION_BATCH_SCHEMA) {
    return Object.freeze({ eligible: false, reason: 'OBSERVATION_BATCH_MISSING' });
  }
  if (batch.status !== 'complete' || batch.revisionPinned !== true || observationBatchRemainsIncomplete(batch)) {
    return Object.freeze({
      eligible: false,
      reason: batch.status === 'revision_mismatch' ? 'OBSERVATION_MIXED_OR_STALE_REVISION' : 'OBSERVATION_BATCH_INCOMPLETE'
    });
  }
  if (!COMMIT.test(batch.commitSha ?? '')) {
    return Object.freeze({ eligible: false, reason: 'OBSERVATION_REVISION_UNPINNED' });
  }
  return Object.freeze({ eligible: true, reason: null, batchDigest: batch.batchDigest, commitSha: batch.commitSha });
}

export function formatObservationBatch(batch) {
  if (!batch || batch.schema !== OBSERVATION_BATCH_SCHEMA) return null;
  const files = batch.files.length
    ? batch.files.map(file =>
      (file.receiptId ?? '?') + ' ' + (file.path ?? file.query ?? 'manifest') +
      (file.startLine ? ' lines ' + file.startLine + '-' + (file.endLine ?? '?') : '') +
      (file.contentSha256 ? ' sha256 ' + file.contentSha256.slice(0, 12) : '') +
      ' ' + file.status +
      (file.cacheHit ? ' cache' : '') +
      (file.coalesced ? ' coalesced' : '')
    ).join('\n')
    : '(none)';
  return [
    'OBSERVATION BATCH (revision-pinned journal evidence; not permission and not proof):',
    'Batch: ' + batch.batchId + ' digest ' + batch.batchDigest.slice(0, 16) + '.',
    'Identity: repository ' + (batch.repository ?? 'unresolved') +
      (batch.commitSha ? ', commit ' + batch.commitSha : ', commit unresolved') +
      (batch.projectId ? ', project ' + batch.projectId : '') +
      (batch.missionId ? ', mission ' + batch.missionId : '') + '.',
    'Status: ' + batch.status + (batch.revisionPinned ? '; revision pinned' : '; revision not pinned') + '.',
    'Observations:\n' + files,
    batch.missingEvidence.length
      ? 'Incomplete: ' + batch.missingEvidence.map(item => (item.path ?? item.query ?? 'unknown') + ' (' + item.reason + ')').join('; ') + '.'
      : 'Incomplete: none.',
    batch.conflicts.length
      ? 'Hash conflicts failed closed: ' + batch.conflicts.map(item => item.path).join(', ') + '.'
      : 'Hash conflicts: none.',
    'Cache hits: ' + batch.cache.hits + '. Coalesced reads: ' + batch.cache.coalesced + '.',
    'A later revision invalidates this batch. Observation is not outcome verification.'
  ].join('\n');
}
