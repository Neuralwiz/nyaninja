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
export const TYPED_OBSERVATION_SET_SCHEMA = 'nyaninja/typed-observation-set/v1';
const SOURCE_TOOLS = new Set(['github_inspect_public_source', 'github_inspect_source', 'mission_repository_observe']);
const WORKSPACE_TOOLS = new Set(['workspace_read_file', 'mission_workspace_read']);
const WORKSPACE_READ_TOOLS = WORKSPACE_TOOLS;
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const fullText = value => typeof value === 'string' && value.trim() ? value.trim() : null;

function workspaceObservationFromReceipt(entry) {
  if (entry?.kind !== 'tool' || !WORKSPACE_TOOLS.has(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const input = isRecord(entry.input) ? entry.input : {};
  const path = fullText(output.path ?? input.path);
  if (!path) return null;
  const contentSha256 = SHA256.test(output.sha256 ?? '') ? output.sha256 : null;
  const offset = Number.isSafeInteger(output.offset) ? output.offset
    : Number.isSafeInteger(input.offset) ? input.offset : 0;
  const workspaceRevision = Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null;
  const content = typeof output.content === 'string' ? output.content : null;
  const size = Number.isSafeInteger(output.size) ? output.size
    : Number.isSafeInteger(output.totalChars) ? output.totalChars : null;
  const partialRange = offset > 0 || Number.isSafeInteger(output.nextOffset) ||
    (size != null && content != null && content.length < size);
  const rangeSha256 = content ? createHash('sha256').update(content).digest('hex') : null;
  const incomplete = entry.status !== 'ok' || content == null || !contentSha256;
  return {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    observationType: 'workspace_file',
    repository: null,
    commitSha: null,
    path,
    query: null,
    startLine: null,
    endLine: null,
    offset,
    workspaceRevision,
    partialRange,
    contentSha256: partialRange ? rangeSha256 : contentSha256,
    rangeSha256: partialRange ? rangeSha256 : null,
    fileSha256: contentSha256,
    digestScope: partialRange ? 'range' : (contentSha256 ? 'file' : null),
    status: incomplete ? 'incomplete' : 'observed',
    cacheHit: output.cacheHit === true,
    coalesced: output.coalesced === true,
    requestedRef: null,
    reason: incomplete ? 'WORKSPACE_DIGEST_MISSING' : null
  };
}

function observationFromReceipt(entry) {
  const workspace = workspaceObservationFromReceipt(entry);
  if (workspace) return workspace;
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
  const missingDigest = Boolean(path) && output.knowledgeState !== 'manifest_listed' && !contentSha256 &&
    (typeof output.content === 'string' || output.sourceRead === true);
  const incomplete = entry.status !== 'ok' || output.sourceRead === false || output.status === 'incomplete' ||
    output.knowledgeState === 'source_not_read' || missingDigest ||
    (path && typeof output.content !== 'string' && !contentSha256 && output.knowledgeState !== 'manifest_listed');
  return {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    observationType: output.knowledgeState === 'manifest_listed' ? 'manifest' : 'github_source',
    repository,
    commitSha,
    path: path ?? null,
    query: query ?? null,
    startLine,
    endLine,
    offset: null,
    workspaceRevision: null,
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
    item.observationType ?? 'github_source',
    (item.repository ?? '').toLowerCase(),
    item.commitSha ?? (item.workspaceRevision ?? 'unpinned'),
    item.path ?? item.query ?? 'manifest',
    item.startLine ?? '',
    item.endLine ?? '',
    item.offset ?? '',
    item.digestScope ?? ''
  ].join('@');
}

function expectedObservationMatches(item, wanted) {
  const path = fullText(wanted?.path);
  const query = fullText(wanted?.query);
  const observationType = fullText(wanted?.observationType);
  if (observationType && item.observationType !== observationType) return false;
  if (path && item.path !== path) return false;
  if (query && item.query !== query) return false;
  if (Number.isSafeInteger(wanted?.startLine) && item.startLine !== wanted.startLine) return false;
  if (Number.isSafeInteger(wanted?.endLine) && item.endLine !== wanted.endLine) return false;
  if (Number.isSafeInteger(wanted?.offset) && item.offset !== wanted.offset) return false;
  return item.status === 'observed' && Boolean(item.contentSha256 || item.fileSha256 || item.rangeSha256);
}

function observationBatchBody(batch) {
  if (!batch || typeof batch !== 'object') return null;
  const { batchDigest: _digest, ...body } = batch;
  return body;
}

export function refreshObservationBatchDigest(batch) {
  const body = observationBatchBody(batch);
  if (!body) return batch;
  return Object.freeze({ ...body, batchDigest: batchDigest(body) });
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
    item.observationType === 'workspace_file' ||
    !pinnedRepository || (item.repository && item.repository.toLowerCase() === pinnedRepository.toLowerCase())
  );
  const observedRevisions = [...new Set(repositoryObservations.map(item => item.commitSha).filter(Boolean))];
  const explicitCommit = COMMIT.test(commitSha ?? '') ? commitSha.toLowerCase() : null;
  const mixedWithoutPin = !explicitCommit && observedRevisions.length > 1;
  const pinnedCommit = explicitCommit ?? (mixedWithoutPin ? null : (latest?.commitSha ?? observedRevisions[0] ?? null));
  const workspaceOnly = repositoryObservations.length > 0 &&
    repositoryObservations.every(item => item.observationType === 'workspace_file');
  const selected = mixedWithoutPin
    ? repositoryObservations
    : repositoryObservations.filter(item =>
      item.observationType === 'workspace_file' || !pinnedCommit || item.commitSha === pinnedCommit
    );

  const hashes = new Map();
  const conflicts = [];
  for (const item of selected) {
    if (!item.path) continue;
    if (item.observationType !== 'workspace_file' && !item.commitSha) continue;
    if (item.observationType === 'workspace_file' && !Number.isSafeInteger(item.workspaceRevision)) continue;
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
    const found = selected.some(item => expectedObservationMatches(item, wanted));
    if (!found) missingExpected.push({
      path, query,
      startLine: Number.isSafeInteger(wanted?.startLine) ? wanted.startLine : null,
      endLine: Number.isSafeInteger(wanted?.endLine) ? wanted.endLine : null,
      offset: Number.isSafeInteger(wanted?.offset) ? wanted.offset : null,
      reason: 'EXPECTED_OBSERVATION_MISSING'
    });
  }

  const revisions = [...new Set(selected.map(item => item.commitSha).filter(Boolean))];
  const workspaceRevisions = [...new Set(selected.filter(item => item.observationType === 'workspace_file')
    .map(item => item.workspaceRevision).filter(Number.isSafeInteger))];
  const missingCommit = workspaceOnly
    ? selected.some(item => !Number.isSafeInteger(item.workspaceRevision))
    : selected.some(item => item.observationType !== 'workspace_file' && !item.commitSha);
  const mixedRevision = mixedWithoutPin || revisions.length > 1 ||
    (pinnedCommit && revisions.some(sha => sha !== pinnedCommit)) ||
    workspaceRevisions.length > 1 ||
    (selected.some(item => item.observationType === 'workspace_file') &&
      selected.some(item => item.observationType !== 'workspace_file'));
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
    observationType: selected.length && selected.every(item => item.observationType === 'workspace_file')
      ? 'workspace_file'
      : selected.length && selected.every(item => item.status === 'manifest_listed') ? 'manifest'
        : selected.some(item => item.observationType === 'workspace_file') &&
          selected.some(item => item.observationType !== 'workspace_file')
          ? 'mixed' : 'github_source',
    files: selected.map(item => ({
      path: item.path,
      query: item.query,
      startLine: item.startLine,
      endLine: item.endLine,
      offset: item.offset,
      workspaceRevision: item.workspaceRevision,
      observationType: item.observationType,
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
    revisionPinned: selected.length > 0 && selected.every(item => item.observationType === 'workspace_file')
      ? selected.every(item => Number.isSafeInteger(item.workspaceRevision)) &&
        new Set(selected.map(item => item.workspaceRevision)).size === 1
      : Boolean(pinnedCommit) && !mixedRevision && !missingCommit,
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
  const body = observationBatchBody(batch);
  if (!body || batchDigest(body) !== batch.batchDigest) {
    return Object.freeze({ eligible: false, reason: 'OBSERVATION_BATCH_DIGEST_MISMATCH' });
  }
  if (batch.status !== 'complete' || batch.revisionPinned !== true || observationBatchRemainsIncomplete(batch)) {
    return Object.freeze({
      eligible: false,
      reason: batch.status === 'revision_mismatch' ? 'OBSERVATION_MIXED_OR_STALE_REVISION' : 'OBSERVATION_BATCH_INCOMPLETE'
    });
  }
  if (batch.observationType === 'workspace_file') {
    const revision = batch.files?.[0]?.workspaceRevision;
    if (!Number.isSafeInteger(revision)) {
      return Object.freeze({ eligible: false, reason: 'OBSERVATION_REVISION_UNPINNED' });
    }
    return Object.freeze({ eligible: true, reason: null, batchDigest: batch.batchDigest, workspaceRevision: revision });
  }
  if (batch.observationType === 'mixed' || !COMMIT.test(batch.commitSha ?? '')) {
    return Object.freeze({ eligible: false, reason: 'OBSERVATION_REVISION_UNPINNED' });
  }
  return Object.freeze({ eligible: true, reason: null, batchDigest: batch.batchDigest, commitSha: batch.commitSha });
}

function typedObservation(type, identity, fields) {
  return Object.freeze({
    type,
    identity,
    interchangeable: false,
    ...fields
  });
}

function githubTypedObservation(entry) {
  if (entry?.kind !== 'tool' || !SOURCE_TOOLS.has(entry.name)) return null;
  const observation = observationFromReceipt(entry);
  if (!observation) return null;
  return typedObservation('github_source', observationKey(observation), {
    receiptId: observation.receiptId,
    tool: observation.tool,
    repository: observation.repository,
    commitSha: observation.commitSha,
    path: observation.path,
    query: observation.query,
    startLine: observation.startLine,
    endLine: observation.endLine,
    contentSha256: observation.contentSha256,
    status: observation.status,
    freshness: observation.commitSha ? 'commit_pinned' : 'unpinned',
    invalidation: 'A later commit or content hash for the same repository and path invalidates this observation.'
  });
}

function workspaceTypedObservation(entry) {
  if (entry?.kind !== 'tool' || !WORKSPACE_READ_TOOLS.has(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const input = isRecord(entry.input) ? entry.input : {};
  const path = fullText(output.path ?? input.path);
  if (!path) return null;
  const sha256 = SHA256.test(output.sha256 ?? '') ? output.sha256 : null;
  const offset = Number.isSafeInteger(output.offset) ? output.offset
    : Number.isSafeInteger(input.offset) ? input.offset : 0;
  const workspaceRevision = Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null;
  const incomplete = entry.status !== 'ok' || typeof output.content !== 'string' || !sha256;
  return typedObservation('workspace_file', ['workspace', path, sha256 ?? 'unknown', offset, workspaceRevision ?? 'unknown'].join('@'), {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    path,
    sha256,
    offset,
    workspaceRevision,
    status: incomplete ? 'incomplete' : 'observed',
    freshness: workspaceRevision != null ? 'workspace_revision' : 'digest_only',
    invalidation: 'A later workspace revision or file digest invalidates this observation. It is not a GitHub commit pin.'
  });
}

function linuxTypedObservation(entry) {
  if (entry?.kind !== 'tool' || entry.name !== 'computer_observe') return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const digest = SHA256.test(output.digest ?? '') ? output.digest : null;
  const imageIdentity = SHA256.test(output.imageIdentity ?? '') ? output.imageIdentity : null;
  const incomplete = entry.status !== 'ok' || !digest;
  return typedObservation('linux_computer', ['linux', digest ?? 'unknown', imageIdentity ?? 'unknown'].join('@'), {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    digest,
    imageIdentity,
    restoredFromSnapshot: output.restoredFromSnapshot === true,
    processesPreserved: output.processesPreserved === true,
    status: incomplete ? 'incomplete' : 'observed',
    freshness: digest ? 'observation_digest' : 'unbound',
    invalidation: 'Filesystem restore does not preserve live processes. A later computer digest invalidates this observation.'
  });
}

function terminalTypedObservation(entry) {
  if (entry?.kind !== 'tool' || entry.name !== 'terminal_exec') return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const input = isRecord(entry.input) ? entry.input : {};
  const command = fullText(input.command ?? output.command);
  if (!command) return null;
  const exitCode = Number.isSafeInteger(output.exitCode) ? output.exitCode : null;
  const workspaceRevision = Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision
    : Number.isSafeInteger(output.workspaceSync?.revision) ? output.workspaceSync.revision : null;
  const incomplete = !['ok', 'failed'].includes(entry.status) || exitCode == null;
  return typedObservation('terminal_command', ['terminal', command, exitCode ?? 'unknown', workspaceRevision ?? 'unknown'].join('@'), {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    command: clip(command, 160),
    exitCode,
    workspaceRevision,
    status: incomplete ? 'incomplete' : (exitCode === 0 && entry.status === 'ok' ? 'observed' : 'failed'),
    freshness: workspaceRevision != null ? 'workspace_revision' : 'unbound',
    invalidation: 'A later workspace revision or command result invalidates this observation. Exit status is not independent verification.'
  });
}

function applicationTypedObservation(entry) {
  if (entry?.kind !== 'tool' || !['application_observe', 'application_invoke', 'application_visual_observe'].includes(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const state = isRecord(output.applicationState) ? output.applicationState : {};
  const contentDigest = SHA256.test(state.contentDigest ?? '') ? state.contentDigest : null;
  const sceneDigest = SHA256.test(state.sceneDigest ?? output.observation?.sceneDigest ?? '')
    ? (state.sceneDigest ?? output.observation.sceneDigest) : null;
  const workspaceRevision = Number.isSafeInteger(state.workspaceRevision) ? state.workspaceRevision
    : Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null;
  const incomplete = entry.status !== 'ok' || !contentDigest;
  return typedObservation('application_state', ['application', state.applicationId ?? 'unknown', contentDigest ?? 'unknown', workspaceRevision ?? 'unpinned'].join('@'), {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    applicationId: clip(state.applicationId, 64),
    contentDigest,
    sceneDigest,
    processGeneration: Number.isSafeInteger(state.processGeneration) ? state.processGeneration : null,
    workspaceRevision,
    status: incomplete ? 'incomplete' : 'observed',
    freshness: workspaceRevision != null ? 'workspace_revision' : contentDigest ? 'content_digest' : 'unbound',
    invalidation: 'A later application content digest or workspace revision invalidates this observation. A process restart with the same content does not.'
  });
}

function browserTypedObservation(entry) {
  if (entry?.kind !== 'tool' || !['browser_snapshot', 'browser_observe', 'browser_inspect'].includes(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const digest = SHA256.test(output.digest ?? output.observation?.digest ?? output.screenshotDigest ?? '')
    ? (output.digest ?? output.observation?.digest ?? output.screenshotDigest)
    : null;
  const url = fullText(output.url ?? output.observation?.url ?? entry.input?.url);
  const incomplete = entry.status !== 'ok' || (!digest && !url);
  return typedObservation('browser_state', ['browser', url ?? 'unknown', digest ?? 'unknown'].join('@'), {
    receiptId: clip(entry.id, 80),
    tool: entry.name,
    url,
    digest,
    status: incomplete ? 'incomplete' : 'observed',
    freshness: digest ? 'observation_digest' : 'url_only',
    invalidation: 'A later page digest or URL change invalidates this observation. Browser state is not repository source.'
  });
}

/**
 * Project receipt-derived observations without treating types as interchangeable.
 * GitHub reuse still requires a complete revision-pinned observation batch.
 */
export function composeTypedObservations({ receipts = [] } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const observations = [];
  for (const entry of rows) {
    const observation = githubTypedObservation(entry) ?? workspaceTypedObservation(entry) ??
      linuxTypedObservation(entry) ?? terminalTypedObservation(entry) ??
      applicationTypedObservation(entry) ?? browserTypedObservation(entry);
    if (observation) observations.push(observation);
  }
  const byType = {};
  for (const item of observations) byType[item.type] = (byType[item.type] ?? 0) + 1;
  return Object.freeze({
    schema: TYPED_OBSERVATION_SET_SCHEMA,
    observations: Object.freeze(observations.slice(0, 48)),
    byType: Object.freeze(byType),
    interchangeable: false,
    authority: Object.freeze({ authorizesTools: false, claimsSuccess: false, outcomeVerification: 'not_run' })
  });
}

export function formatTypedObservations(set) {
  if (!set || set.schema !== TYPED_OBSERVATION_SET_SCHEMA) return null;
  const lines = set.observations.length
    ? set.observations.map(item =>
      item.type + ' ' + (item.path ?? item.query ?? item.command ?? item.url ?? item.digest ?? item.identity) +
      ' ' + item.status + ' (' + item.freshness + ')'
    ).join('\n')
    : '(none)';
  return [
    'TYPED OBSERVATIONS (distinct identity and invalidation; not interchangeable, not permission and not proof):',
    'Counts: ' + (Object.keys(set.byType).length
      ? Object.entries(set.byType).map(([type, count]) => type + '=' + count).join(', ')
      : 'none') + '.',
    'Observations:\n' + lines,
    'A GitHub source observation cannot stand in for a workspace, terminal, computer, application or browser observation.'
  ].join('\n');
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
