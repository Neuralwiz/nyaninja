/**
 * Dependency-aware evidence delta over the existing dependency graph.
 * This is not a cache store. Incremental preservation is valid only when it
 * matches a clean recomputation of the same evidence identities.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { analyzeMissionDependencyImpact, buildMissionDependencyGraph } from './mission-dependency-impact.mjs';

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

export function projectEvidenceState({ files = [], evidence = [] } = {}) {
  const hashes = fileHashes(files);
  const graph = buildMissionDependencyGraph(files);
  const records = evidence.map(evidenceIdentity).map(record => Object.freeze({
    ...record,
    sliceDigest: hashes.has(record.path) ? sliceDigest(record.path, hashes, graph) : null,
    present: hashes.has(record.path) && hashes.get(record.path) === record.contentSha256
  }));
  const body = {
    schema: COGNITIVE_DELTA_SCHEMA,
    graphDigest: graph.digest,
    unresolvedImports: graph.unresolvedImports,
    records
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

export function applyCognitiveDelta({ files = [], edits = [], evidence = [] } = {}) {
  const before = projectEvidenceState({ files, evidence });
  const impact = analyzeMissionDependencyImpact({ files, edits });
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
    evidence: evidence.map(record => {
      const current = nextFiles.find(file => file.path === record.path);
      return current ? { ...record, contentSha256: sha256(current.content) } : record;
    })
  });
  // Incremental preservation may keep a prior passed record only when the clean
  // recomputation still sees the same path hash and dependency slice.
  const cleanById = new Map(clean.records.map(record => [record.id, record]));
  const confirmed = preserved.filter(record => {
    const fresh = cleanById.get(record.id);
    return fresh?.present === true && fresh.sliceDigest === record.sliceDigest && fresh.verificationStatus === 'passed';
  });
  const body = {
    schema: COGNITIVE_DELTA_SCHEMA,
    impactDigest: impact.digest,
    impactComplete: impact.impactComplete !== false && impact.unresolvedImports.length === 0,
    preserved: confirmed.map(record => record.id).sort(),
    invalidated: invalidated.map(record => record.id).sort(),
    cleanDigest: clean.digest
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)), impact, clean });
}

export function proveIncrementalAgainstClean(delta) {
  if (!delta || delta.schema !== COGNITIVE_DELTA_SCHEMA || !delta.clean) {
    return Object.freeze({ status: 'not_run', reason: 'COGNITIVE_DELTA_MISSING' });
  }
  const preservedStillValid = delta.preserved.every(id =>
    delta.clean.records.some(record => record.id === id && record.present === true && record.verificationStatus === 'passed'));
  return Object.freeze({
    status: preservedStillValid ? 'matched' : 'mismatch',
    preservedCount: delta.preserved.length,
    invalidatedCount: delta.invalidated.length,
    cleanDigest: delta.cleanDigest
  });
}
