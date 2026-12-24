/**
 * Revision-pinned observation batches derived from existing journal receipts.
 * This is not a second journal, cache store or agent loop. Missing files stay
 * incomplete. Conflicting hashes for the same revision, path and range fail closed.
 * A complete batch of received observations is not proof that every required
 * observation was collected.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const OBSERVATION_BATCH_SCHEMA = 'nyaninja/observation-batch/v1';
const SOURCE_TOOLS = new Set(['github_inspect_public_source', 'github_inspect_source']);
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const fullText = value => typeof value === 'string' && value.trim() ? value.trim() : null;

function observationFromReceipt(entry) {
  if (entry?.kind !== 'tool' || !SOURCE_TOOLS.has(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const input = isRecord(entry.input) ? entry.input : {};
  const repository = fullText(output.repository ?? input.repository);
  const commitSha = COMMIT.test(output.commitSha ?? '') ? output.commitSha.toLowerCase() : null;
  const path = fullText(output.path ?? input.path ?? output.requestedPath);
  const query = fullText(output.query ?? input.query);
  if (!repository || (!path && !query && output.knowledgeState !== 'manifest_listed')) return null;
  const contentSha256 = SHA256.test(output.contentSha256 ?? '') ? output.contentSha256 : null;
  const rangeSha256 = SHA256.test(output.rangeSha256 ?? output.contentSha256 ?? '') &&
    (Number.isSafeInteger(output.startLine) || Number.isSafeInteger(input.startLine))
    ? (SHA256.test(output.rangeSha256 ?? '') ? output.rangeSha256 : contentSha256)
    : null;
  const fileSha256 = SHA256.test(output.fileSha256 ?? '') ? output.fileSha256 : null;
  const startLine = Number.isSafeInteger(output.startLine) ? output.startLine
    : Number.isSafeInteger(input.startLine) ? input.startLine : null;
  const endLine = Number.isSafeInteger(output.endLine) ? output.endLine : null;
  const partialRange = startLine != null || endLine != null;
  const missingDigest = Boolean(path) && output.knowledgeState !== 'manifest_listed' &&
    typeof output.content === 'string' && !contentSha256;
  const incomplete = entry.status !== 'ok' || output.sourceRead === false || output.status === 'incomplete' ||
    output.knowledgeState === 'source_not_read' || missingDigest ||
    (path && typeof output.content !== 'string' && output.knowledgeState !== 'manifest_listed');
  return {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    repository,
    commitSha,
    path: path ?? null,
    query: query ?? null,
    startLine,
    endLine,
    partialRange,
    contentSha256,
    rangeSha256: partialRange ? (rangeSha256 ?? contentSha256) : null,
    fileSha256: fileSha256 ?? (partialRange ? null : contentSha256),
    digestScope: partialRange ? 'range' : (contentSha256 ? 'file' : null),
    status: incomplete ? 'incomplete' : (output.knowledgeState === 'manifest_listed' ? 'manifest_listed' : 'observed'),
    cacheHit: output.cacheHit === true,
    coalesced: output.coalesced === true,
    requestedRef: fullText(input.ref),
    reason: missingDigest ? 'SOURCE_DIGEST_MISSING' : clip(output.reason ?? output.error, 120)
  };
}

function batchDigest(body) {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

function observationKey(item) {
  return [
    item.repository.toLowerCase(),
    item.commitSha ?? 'unpinned',
    item.path ?? item.query ?? 'manifest',
    item.startLine ?? '',
    item.endLine ?? '',
    item.digestScope ?? ''
  ].join('@');
}

/**
 * Compose one bounded batch from GitHub source receipts that share a repository
 * and exact commit. Mixed revisions fail closed. Conflict detection uses the
 * full receipt set, not a truncated display window.
 */
export function composeObservationBatch({
  receipts = [],
  projectId = null,
  missionId = null,
  runId = null,
  repository = null,
  commitSha = null,
  batchId = null,
  expectedObservations = null
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const observations = [];
  for (const entry of rows) {
    const observation = observationFromReceipt(entry);
    if (observation) observations.push(observation);
  }
  if (!observations.length && !Array.isArray(expectedObservations)) return null;

  const latest = observations.at(-1) ?? null;
  const pinnedRepository = fullText(repository) ?? latest?.repository ?? null;
  const repositoryObservations = observations.filter(item =>
    !pinnedRepository || item.repository.toLowerCase() === pinnedRepository.toLowerCase()
  );
  const observedRevisions = [...new Set(repositoryObservations.map(item => item.commitSha).filter(Boolean))];
  const explicitCommit = COMMIT.test(commitSha ?? '') ? commitSha.toLowerCase() : null;
  const mixedWithoutPin = !explicitCommit && observedRevisions.length > 1;
  const pinnedCommit = explicitCommit ?? (mixedWithoutPin ? null : (latest?.commitSha ?? observedRevisions[0] ?? null));
  const selected = mixedWithoutPin
    ? repositoryObservations
    : repositoryObservations.filter(item => !pinnedCommit || item.commitSha === pinnedCommit);

  const hashes = new Map();
  const conflicts = [];
  for (const item of selected) {
    if (!item.path || !item.commitSha) continue;
    const digest = item.digestScope === 'range' ? item.rangeSha256 : item.fileSha256 ?? item.contentSha256;
    if (!digest) continue;
    const key = observationKey(item);
    const prior = hashes.get(key);
    if (prior && prior !== digest) {
      conflicts.push({
        path: item.path,
        commitSha: item.commitSha,
        startLine: item.startLine,
        endLine: item.endLine,
        digestScope: item.digestScope,
        hashes: [prior, digest]
      });
    } else {
      hashes.set(key, digest);
    }
  }

  const expected = Array.isArray(expectedObservations) ? expectedObservations : [];
  const missingExpected = [];
  for (const wanted of expected) {
    const path = fullText(wanted?.path);
    const query = fullText(wanted?.query);
    if (!path && !query) continue;
    const found = selected.some(item =>
      (!path || item.path === path) &&
      (!query || item.query === query) &&
      item.status === 'observed' &&
      (item.contentSha256 || item.fileSha256 || item.rangeSha256)
    );
    if (!found) missingExpected.push({ path, query, reason: 'EXPECTED_OBSERVATION_MISSING' });
  }

  const revisions = [...new Set(selected.map(item => item.commitSha).filter(Boolean))];
  const missingCommit = selected.some(item => !item.commitSha);
  const mixedRevision = mixedWithoutPin || revisions.length > 1 || (pinnedCommit && revisions.some(sha => sha !== pinnedCommit));
  const incomplete = selected.filter(item => item.status === 'incomplete');
  const mutableRef = selected.some(item => item.requestedRef && !COMMIT.test(item.requestedRef) && item.commitSha);

  let status = observations.length ? 'complete' : 'empty';
  if (conflicts.length) status = 'conflict';
  else if (mixedRevision || missingCommit) status = 'revision_mismatch';
  else if (incomplete.length || missingExpected.length) status = 'incomplete';
  else if (!selected.length) status = 'empty';

  const receiptIds = selected.map(item => item.receiptId).filter(Boolean);
  const stableBatchId = typeof batchId === 'string' && batchId
    ? batchId
    : 'obs_' + createHash('sha256').update(canonicalJson({
      projectId: fullText(projectId),
      missionId: fullText(missionId),
      runId: fullText(runId),
      repository: pinnedRepository,
      commitSha: mixedRevision ? null : (pinnedCommit ?? null),
      receiptIds
    })).digest('hex').slice(0, 24);
  const body = {
    schema: OBSERVATION_BATCH_SCHEMA,
    batchId: stableBatchId,
    projectId: fullText(projectId),
    missionId: fullText(missionId),
    runId: fullText(runId),
    repository: pinnedRepository,
    commitSha: mixedRevision ? null : (pinnedCommit ?? null),
    observationType: selected.length && selected.every(item => item.status === 'manifest_listed') ? 'manifest' : 'github_source',
    files: selected.map(item => ({
      path: item.path,
      query: item.query,
      startLine: item.startLine,
      endLine: item.endLine,
      digestScope: item.digestScope,
      contentSha256: item.contentSha256,
      fileSha256: item.fileSha256,
      rangeSha256: item.rangeSha256,
      status: conflicts.some(conflict => conflict.path === item.path &&
        conflict.startLine === item.startLine && conflict.endLine === item.endLine) ? 'conflict' : item.status,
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
    missingEvidence: [
      ...incomplete.map(item => ({
        path: item.path, query: item.query, reason: item.reason ?? 'SOURCE_NOT_READ', receiptId: item.receiptId
      })),
      ...missingExpected
    ],
    conflicts,
    expectedObservationCount: expected.length,
    collectedObservationCount: selected.filter(item => item.status === 'observed').length,
    completeBatchIsNotRequiredCoverage: true,
    revisionPinned: Boolean(pinnedCommit) && !mixedRevision && !missingCommit,
    mutableRefResolved: mutableRef === true,
    authority: { authorizesTools: false, claimsSuccess: false, outcomeVerification: 'not_run' }
  };
  return Object.freeze({ ...body, batchDigest: batchDigest(body) });
}

export function observationBatchRemainsIncomplete(batch) {
  if (batch == null) return false;
  if (batch.schema !== OBSERVATION_BATCH_SCHEMA) return true;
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
      (file.digestScope ? ' ' + file.digestScope : '') +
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
    'A complete received batch is not proof that every required observation was collected.',
    'A later revision invalidates this batch. Observation is not outcome verification.'
  ].join('\n');
}
