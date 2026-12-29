/**
 * Dependency-aware evidence delta over the existing dependency graph.
 * This is not a cache store. Incremental preservation is valid only when it
 * matches a clean recomputation of the same evidence identities.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { analyzeMissionDependencyImpact, buildMissionDependencyGraph } from './mission-dependency-impact.mjs';
import { refreshObservationBatchDigest } from './observation-batch.mjs';

export const COGNITIVE_DELTA_SCHEMA = 'nyaninja/cognitive-delta/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function fileHashes(files) {
  const hashes = new Map();
  for (const file of files) {
    if (!isRecord(file) || typeof file.path !== 'string' || typeof file.content !== 'string') {
      throw new Error('COGNITIVE_DELTA_FILE_INVALID');
    }
    hashes.set(file.path, sha256(file.content));
  }
  return hashes;
}

function evidenceIdentity(record) {
  if (!isRecord(record) || typeof record.id !== 'string' || typeof record.path !== 'string' ||
      !SHA256.test(record.contentSha256 ?? '') || !['observation', 'conclusion', 'test', 'artifact'].includes(record.kind)) {
    throw new Error('COGNITIVE_DELTA_EVIDENCE_INVALID');
  }
  return {
    id: record.id,
    kind: record.kind,
    path: record.path,
    contentSha256: record.contentSha256,
    verificationStatus: ['passed', 'failed', 'not_run'].includes(record.verificationStatus)
      ? record.verificationStatus : 'not_run'
  };
}

function sliceDigest(path, hashes, graph) {
  const imports = graph.imports.find(([from]) => from === path)?.[1] ?? [];
  return sha256(canonicalJson({
    path,
    contentSha256: hashes.get(path) ?? null,
    imports: imports.map(target => ({ path: target, contentSha256: hashes.get(target) ?? null }))
  }));
}

export function projectEvidenceState({ files = [], evidence = [], declaredDependencies = [] } = {}) {
  const hashes = fileHashes(files);
  const graph = buildMissionDependencyGraph(files, { declaredDependencies });
  const records = evidence.map(evidenceIdentity).map(record => {
    const present = hashes.has(record.path) && hashes.get(record.path) === record.contentSha256;
    return Object.freeze({
      ...record,
      sliceDigest: hashes.has(record.path) ? sliceDigest(record.path, hashes, graph) : null,
      present,
      // A prior passed status cannot survive a content-hash mismatch.
      verificationStatus: present ? record.verificationStatus : 'not_run'
    });
  });
  const body = {
    schema: COGNITIVE_DELTA_SCHEMA,
    graphDigest: graph.digest,
    unresolvedImports: graph.unresolvedImports,
    records
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

export function applyCognitiveDelta({ files = [], edits = [], evidence = [], declaredDependencies = [] } = {}) {
  const before = projectEvidenceState({ files, evidence, declaredDependencies });
  const impact = analyzeMissionDependencyImpact({ files, edits, declaredDependencies });
  const afterFiles = files.map(file => ({ ...file }));
  const byPath = new Map(afterFiles.map(file => [file.path, file]));
  for (const edit of edits) {
    if (edit.op === 'delete') byPath.delete(edit.path);
    else byPath.set(edit.path, { path: edit.path, content: edit.content });
  }
  const nextFiles = [...byPath.values()];
  const affected = new Set([...impact.changedPaths, ...impact.transitiveDependents]);
  const conservative = impact.unresolvedImports.length > 0 || impact.impactComplete === false;
  const preserved = [];
  const invalidated = [];
  for (const record of before.records) {
    const touched = conservative || affected.has(record.path) || impact.changedPaths.includes(record.path);
    if (!touched && record.present && record.verificationStatus === 'passed') preserved.push(record);
    else invalidated.push({ ...record, reason: conservative ? 'unresolved_dependency' : touched ? 'dependency_changed' : 'evidence_not_reusable' });
  }
  const clean = projectEvidenceState({
    files: nextFiles,
    evidence,
    declaredDependencies
  });
  // Reuse is decided against the clean after-state. An observation of the
  // current bytes may remain even if that path was edited earlier. A dependent
  // whose slice changed is not reusable merely because its own bytes match.
  const beforeById = new Map(before.records.map(record => [record.id, record]));
  const preservedIds = [];
  const invalidatedIds = [];
  for (const record of clean.records) {
    const prior = beforeById.get(record.id);
    const current = record.present === true && record.verificationStatus === 'passed';
    const unchangedSlice = prior?.present === true && prior.sliceDigest === record.sliceDigest;
    const observedCurrentAfterBaseline = prior?.present !== true;
    const reusable = !conservative && current && (unchangedSlice || observedCurrentAfterBaseline);
    if (reusable) preservedIds.push(record.id);
    else invalidatedIds.push(record.id);
  }
  const body = {
    schema: COGNITIVE_DELTA_SCHEMA,
    impactDigest: impact.digest,
    impactComplete: impact.impactComplete !== false && impact.unresolvedImports.length === 0,
    preserved: preservedIds.sort(),
    invalidated: invalidatedIds.sort(),
    cleanDigest: clean.digest
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)), impact, clean, before });
}

const WORKSPACE_READ_TOOLS = new Set(['workspace_read_file', 'mission_workspace_read']);
const WORKSPACE_MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file',
  'product_source_save_patch'
]);

function receiptPath(entry) {
  const path = entry?.output?.path ?? entry?.input?.path;
  return typeof path === 'string' && path.trim() && path.length <= 512 ? path.trim() : null;
}

function fullFileContent(entry) {
  if (typeof entry?.output?.content !== 'string') return null;
  const content = entry.output.content;
  const digest = typeof entry.output.sha256 === 'string' ? entry.output.sha256 : null;
  if (digest && SHA256.test(digest) && sha256(content) !== digest) return null;
  const offset = Number.isSafeInteger(entry.output.offset) ? entry.output.offset
    : Number.isSafeInteger(entry.input?.offset) ? entry.input.offset : 0;
  if (offset !== 0 || Number.isSafeInteger(entry.output.nextOffset)) return null;
  return content;
}

/**
 * Reconstruct a cognitive delta from journal receipts. Missing file bytes or
 * unnamed mutations stay not_run. This does not authorize reuse by itself.
 */
function mutationContent(entry) {
  return typeof entry.input?.content === 'string' ? entry.input.content
    : typeof entry.output?.content === 'string' ? entry.output.content : null;
}

function applyNamedMutation(current, entry) {
  if (entry.name === 'workspace_apply_edits' && Array.isArray(entry.input?.edits)) {
    if (entry.input.edits.length > 24) {
      return { error: 'COGNITIVE_DELTA_EDIT_OVERFLOW' };
    }
    for (const edit of entry.input.edits) {
      const path = typeof edit?.path === 'string' ? edit.path.trim() : null;
      if (!path) return { error: 'COGNITIVE_DELTA_MUTATION_UNNAMED' };
      if (edit.op === 'delete') current.delete(path);
      else if (typeof edit.content === 'string') current.set(path, edit.content);
      else return { error: 'COGNITIVE_DELTA_MUTATION_CONTENT_MISSING' };
    }
    return {};
  }
  const path = receiptPath(entry);
  if (!path) return { error: 'COGNITIVE_DELTA_MUTATION_UNNAMED' };
  if (entry.name === 'workspace_delete_file') {
    current.delete(path);
    return {};
  }
  const content = mutationContent(entry);
  if (content == null) return { error: 'COGNITIVE_DELTA_MUTATION_CONTENT_MISSING' };
  if (entry.name === 'workspace_append_file') {
    if (!current.has(path)) return { error: 'COGNITIVE_DELTA_FILES_INCOMPLETE' };
    current.set(path, current.get(path) + content);
    return {};
  }
  current.set(path, content);
  return {};
}

function collapsedEdits(baseline, current) {
  const edits = [];
  for (const [path, content] of current) {
    if (!baseline.has(path)) edits.push({ path, op: 'create', content });
    else if (baseline.get(path) !== content) edits.push({ path, op: 'replace', content });
  }
  for (const path of baseline.keys()) {
    if (!current.has(path)) edits.push({ path, op: 'delete' });
  }
  return edits;
}

/**
 * Reconstruct a cognitive delta from journal receipts. Missing file bytes or
 * unnamed mutations stay not_run. Unknown mutations stay unknown. This does
 * not authorize reuse by itself.
 */
export function composeCognitiveDeltaFromReceipts({ receipts = [], declaredDependencies = [] } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const baseline = new Map();
  const current = new Map();
  const evidence = [];
  let sawMutation = false;
  for (const entry of rows) {
    if (entry?.kind !== 'tool' || typeof entry.name !== 'string') continue;
    if (WORKSPACE_READ_TOOLS.has(entry.name) && entry.status === 'ok') {
      const path = receiptPath(entry);
      const content = fullFileContent(entry);
      if (!path || content == null) continue;
      if (!sawMutation) baseline.set(path, content);
      current.set(path, content);
      const contentSha256 = SHA256.test(entry.output?.sha256 ?? '') ? entry.output.sha256 : sha256(content);
      evidence.push({
        id: typeof entry.id === 'string' && entry.id ? entry.id : path,
        kind: 'observation',
        path,
        contentSha256,
        verificationStatus: 'passed'
      });
      continue;
    }
    if (!WORKSPACE_MUTATION_TOOLS.has(entry.name)) continue;
    if (entry.status === 'unknown') {
      return Object.freeze({ status: 'unknown', reason: 'COGNITIVE_DELTA_MUTATION_UNKNOWN' });
    }
    if (entry.status !== 'ok') continue;
    sawMutation = true;
    const applied = applyNamedMutation(current, entry);
    if (applied.error) return Object.freeze({ status: 'not_run', reason: applied.error });
  }
  if (!sawMutation) {
    return Object.freeze({ status: 'not_run', reason: 'COGNITIVE_DELTA_NO_MUTATION' });
  }
  if (!baseline.size || !evidence.length) {
    return Object.freeze({ status: 'not_run', reason: 'COGNITIVE_DELTA_FILES_INCOMPLETE' });
  }
  const edits = collapsedEdits(baseline, current);
  if (edits.length > 24) {
    return Object.freeze({ status: 'not_run', reason: 'COGNITIVE_DELTA_EDIT_OVERFLOW' });
  }
  try {
    const files = [...baseline.entries()].map(([path, content]) => ({ path, content }));
    const delta = edits.length
      ? applyCognitiveDelta({ files, edits, evidence, declaredDependencies })
      : (() => {
        const clean = projectEvidenceState({
          files: [...current.entries()].map(([path, content]) => ({ path, content })),
          evidence,
          declaredDependencies
        });
        const preserved = clean.records.filter(record => record.present && record.verificationStatus === 'passed').map(record => record.id).sort();
        const invalidated = clean.records.filter(record => !preserved.includes(record.id)).map(record => record.id).sort();
        const body = {
          schema: COGNITIVE_DELTA_SCHEMA,
          impactDigest: null,
          impactComplete: true,
          preserved,
          invalidated,
          cleanDigest: clean.digest
        };
        return Object.freeze({ ...body, digest: sha256(canonicalJson(body)), clean });
      })();
    const proof = proveIncrementalAgainstClean(delta);
    return Object.freeze({
      status: proof.status === 'matched' ? 'computed' : 'mismatch',
      reason: proof.status === 'matched' ? null : 'COGNITIVE_DELTA_CLEAN_MISMATCH',
      preserved: delta.preserved,
      invalidated: delta.invalidated,
      impactComplete: delta.impactComplete === true,
      digest: delta.digest,
      proof
    });
  } catch (error) {
    return Object.freeze({
      status: 'not_run',
      reason: String(error?.message ?? 'COGNITIVE_DELTA_FAILED').slice(0, 80)
    });
  }
}

function receiptMatchesDeltaId(receiptId, deltaId) {
  if (typeof receiptId !== 'string' || typeof deltaId !== 'string' || !receiptId || !deltaId) return false;
  return receiptId === deltaId;
}

/**
 * Apply a computed cognitive delta to an already composed working set.
 * Invalidation is receipt-scoped: unrelated retained observations stay reusable.
 * This never resurrects an observation the working set already marked stale.
 */
export function applyCognitiveDeltaToWorkingSet(workingSet, delta) {
  if (!workingSet || delta?.status !== 'computed' || !Array.isArray(delta.invalidated) || !delta.invalidated.length) {
    return workingSet;
  }
  const retained = [];
  const newlyInvalidated = [];
  for (const item of workingSet.retained ?? []) {
    if (delta.invalidated.some(id => receiptMatchesDeltaId(item?.receiptId, id))) {
      newlyInvalidated.push({
        path: item.path ?? null,
        tool: item.tool ?? null,
        receiptId: item.receiptId ?? null,
        staleReason: 'cognitive_delta_invalidated'
      });
    } else {
      retained.push(item);
    }
  }
  if (!newlyInvalidated.length) return workingSet;
  const invalidated = [...(workingSet.invalidated ?? []), ...newlyInvalidated];
  const knowledgeGaps = [...(workingSet.knowledgeGaps ?? [])];
  if (!knowledgeGaps.includes('stale_observations_need_reread')) knowledgeGaps.push('stale_observations_need_reread');
  return Object.freeze({
    ...workingSet,
    retained: Object.freeze(retained),
    invalidated: Object.freeze(invalidated),
    knowledgeGaps: Object.freeze(knowledgeGaps),
    radar: Object.freeze({
      ...(workingSet.radar ?? {}),
      retainedCount: retained.length,
      invalidatedCount: invalidated.length
    })
  });
}

function receiptMatchesInvalidated(receiptId, invalidated) {
  return Array.isArray(invalidated) && invalidated.some(id => receiptMatchesDeltaId(receiptId, id));
}

/**
 * Invalidate hypotheses whose supporting receipts were invalidated by a
 * cognitive delta. Unaffected hypotheses stay intact.
 */
export function applyCognitiveDeltaToHypotheses(hypothesisSet, delta) {
  if (!hypothesisSet || delta?.status !== 'computed' || !Array.isArray(delta.invalidated) || !delta.invalidated.length) {
    return hypothesisSet;
  }
  const hypotheses = (hypothesisSet.hypotheses ?? []).map(item => {
    const ids = Array.isArray(item?.receiptIds) ? item.receiptIds : [];
    if (!ids.some(id => receiptMatchesInvalidated(id, delta.invalidated))) return item;
    if (!['supported', 'confirmed', 'investigating', 'open'].includes(item.status)) return item;
    return Object.freeze({
      ...item,
      status: 'invalidated',
      nextProbe: 'workspace_read_file'
    });
  });
  if (hypotheses.every((item, index) => item === hypothesisSet.hypotheses[index])) return hypothesisSet;
  return Object.freeze({
    ...hypothesisSet,
    hypotheses: Object.freeze(hypotheses),
    refutedIds: Object.freeze([...(hypothesisSet.refutedIds ?? [])]),
    invalidatedIds: Object.freeze([
      ...(hypothesisSet.invalidatedIds ?? []),
      ...hypotheses.filter(item => item.status === 'invalidated').map(item => item.id)
    ].filter((id, index, all) => all.indexOf(id) === index))
  });
}

export function applyCognitiveDeltaToObservationBatch(batch, delta) {
  if (!batch || delta?.status !== 'computed' || !Array.isArray(delta.invalidated) || !delta.invalidated.length) {
    return batch;
  }
  const files = (batch.files ?? []).filter(item =>
    !delta.invalidated.some(id => receiptMatchesDeltaId(item?.receiptId, id)));
  if (files.length === (batch.files ?? []).length) return batch;
  const remainingIds = new Set(files.map(item => item.receiptId).filter(Boolean));
  const remainingComplete = files.length > 0 && files.every(item => item.status === 'observed' || item.status === 'manifest_listed');
  const receiptIds = files.map(item => item.receiptId).filter(Boolean);
  const next = {
    ...batch,
    batchId: 'obs_' + sha256(canonicalJson({
      projectId: batch.projectId ?? null,
      missionId: batch.missionId ?? null,
      runId: batch.runId ?? null,
      repository: batch.repository ?? null,
      commitSha: batch.commitSha ?? null,
      receiptIds
    })).slice(0, 24),
    files: Object.freeze(files),
    status: files.length === 0 ? 'empty' : remainingComplete && batch.status === 'complete' ? 'complete' : batch.status,
    cache: {
      hits: files.filter(item => item.cacheHit).length,
      coalesced: files.filter(item => item.coalesced).length
    },
    collectedObservationCount: files.filter(item => item.status === 'observed').length,
    missingEvidence: Object.freeze((batch.missingEvidence ?? []).filter(item => remainingIds.has(item?.receiptId))),
    conflicts: Object.freeze((batch.conflicts ?? []).filter(item => files.some(file => file.path === item.path))),
    provenance: Object.freeze({
      ...(batch.provenance ?? {}),
      receiptIds: Object.freeze(receiptIds),
      tools: Object.freeze([...new Set(files.map(item => item.tool).filter(Boolean))])
    }),
    revisionPinned: files.length > 0 && files.every(item => item.observationType === 'workspace_file')
      ? files.every(item => Number.isSafeInteger(item.workspaceRevision)) &&
        new Set(files.map(item => item.workspaceRevision)).size === 1
      : batch.revisionPinned === true
  };
  return refreshObservationBatchDigest(next);
}

export function formatCognitiveDelta(delta) {
  if (!delta || delta.status === 'not_run') return null;
  if (delta.status !== 'computed') return 'COGNITIVE DELTA: ' + (delta.status ?? 'unknown') + '. Do not reuse invalidated evidence.';
  return 'COGNITIVE DELTA (journal-derived; not permission and not proof): preserved ' +
    (delta.preserved?.length ?? 0) + ', invalidated ' + (delta.invalidated?.length ?? 0) +
    (delta.impactComplete === true ? ', impact complete' : ', impact incomplete — re-verify dependents') +
    '. Reuse a preserved observation only while its path and dependency slice remain unchanged.';
}

export function proveIncrementalAgainstClean(delta) {
  if (!delta || delta.schema !== COGNITIVE_DELTA_SCHEMA || !delta.clean) {
    return Object.freeze({ status: 'not_run', reason: 'COGNITIVE_DELTA_MISSING' });
  }
  const preservedStillValid = delta.preserved.every(id =>
    delta.clean.records.some(record => record.id === id && record.present === true && record.verificationStatus === 'passed'));
  const changedContentKeptPassed = delta.clean.records.some(record =>
    record.present !== true && record.verificationStatus === 'passed');
  const covered = new Set([...(delta.preserved ?? []), ...(delta.invalidated ?? [])]);
  const lost = (delta.clean?.records ?? []).map(record => record.id).filter(id => !covered.has(id));
  return Object.freeze({
    status: preservedStillValid && !changedContentKeptPassed && lost.length === 0 ? 'matched' : 'mismatch',
    kind: 'projection',
    verification: 'not_run',
    preservedCount: delta.preserved.length,
    invalidatedCount: delta.invalidated.length,
    cleanDigest: delta.cleanDigest
  });
}
