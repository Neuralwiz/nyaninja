import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const REPAIR_EVIDENCE_GRAPH_SCHEMA = 'nyaninja/repair-evidence-graph/v1';
const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40,64}$/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const cleanToken = (value, max = 120) => typeof value === 'string'
  ? value.trim().toLowerCase().replace(/[^a-z0-9_.:/-]+/g, '_').slice(0, max) || null
  : null;
const cleanText = (value, max = 240) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null
  : null;

function normalizeObservation(value, fallbackSource) {
  const item = typeof value === 'string' ? { code: value } : value;
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const source = cleanToken(item.source ?? item.channel ?? item.origin ?? fallbackSource, 48) ?? 'unknown';
  const statusValue = cleanToken(item.status ?? item.result ?? item.outcome, 32);
  const status = ({ error: 'failed', fail: 'failed', ok: 'passed', success: 'passed', skipped: 'not_run' })[statusValue] ?? statusValue ?? 'unknown';
  const artifactDigest = DIGEST.test(item.artifactDigest ?? '') ? item.artifactDigest : null;
  const sourceDigest = DIGEST.test(item.sourceDigest ?? '') ? item.sourceDigest : null;
  const evaluatorDigest = DIGEST.test(item.evaluatorDigest ?? '') ? item.evaluatorDigest : null;
  const planDigest = DIGEST.test(item.planDigest ?? '') ? item.planDigest : null;
  const rawCommit = item.sourceCommitSha ?? item.commitSha;
  const sourceCommitSha = COMMIT.test(rawCommit ?? '') ? String(rawCommit).toLowerCase() : null;
  const workspaceRevision = Number.isSafeInteger(item.workspaceRevision) && item.workspaceRevision >= 0 ? item.workspaceRevision : null;
  const roundsDigest = DIGEST.test(item.roundsDigest ?? '') ? item.roundsDigest : null;
  const seedDigest = DIGEST.test(item.seedDigest ?? '') ? item.seedDigest : null;
  const sampleCount = Number.isSafeInteger(item.sampleCount) && item.sampleCount >= 0 ? item.sampleCount : null;
  let measurements = null, measurementDigest = null;
  if (item.measurements != null) {
    if (!item.measurements || typeof item.measurements !== 'object' || Array.isArray(item.measurements) ||
        Object.keys(item.measurements).length > 64 ||
        Object.keys(item.measurements).some(key => !/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(key)) ||
        Object.values(item.measurements).some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
        !DIGEST.test(item.measurementDigest ?? '') ||
        sha256(canonicalJson(item.measurements)) !== item.measurementDigest) {
      throw new Error('REPAIR_EVIDENCE_MEASUREMENTS_INVALID');
    }
    measurements = Object.fromEntries(Object.entries(item.measurements).sort(([a], [b]) => a.localeCompare(b)));
    measurementDigest = item.measurementDigest;
  }
  const path = typeof item.path === 'string' ? item.path.replace(/\\/g, '/').replace(/^\.\//, '').slice(0, 240) : null;
  return {
    source, kind: cleanToken(item.kind ?? item.type ?? item.mechanic, 64), status,
    code: cleanToken(item.code ?? item.errorCode ?? item.reason ?? item.finding, 160),
    path, summary: cleanText(item.summary ?? item.message ?? item.description),
    artifactDigest, sourceDigest, evaluatorDigest, planDigest, sourceCommitSha, workspaceRevision,
    roundsDigest, seedDigest, sampleCount, measurements, measurementDigest
  };
}

/** Normalize untrusted cross-surface diagnostics and bind them to exact project identity. */
export function buildRepairEvidenceGraph({ diagnostics = [], failureEvidence = null, observations = [], identity = {} } = {}) {
  if (!Array.isArray(diagnostics) || diagnostics.length > 64 || !Array.isArray(observations) || observations.length > 64) {
    throw new Error('REPAIR_EVIDENCE_OBSERVATIONS_INVALID');
  }
  const expected = {
    artifactDigest: DIGEST.test(identity.artifactDigest ?? '') ? identity.artifactDigest : null,
    sourceDigest: DIGEST.test(identity.sourceDigest ?? '') ? identity.sourceDigest : null,
    evaluatorDigest: DIGEST.test(identity.evaluatorDigest ?? '') ? identity.evaluatorDigest : null,
    planDigest: DIGEST.test(identity.planDigest ?? '') ? identity.planDigest : null,
    sourceCommitSha: COMMIT.test(identity.sourceCommitSha ?? '') ? identity.sourceCommitSha.toLowerCase() : null,
    workspaceRevision: Number.isSafeInteger(identity.workspaceRevision) && identity.workspaceRevision >= 0 ? identity.workspaceRevision : null
  };
  const raw = [
    ...diagnostics.map(item => ({ item, source: 'diagnostic' })),
    ...observations.map(item => ({ item, source: 'observation' }))
  ];
  if (failureEvidence && typeof failureEvidence === 'object' && !Array.isArray(failureEvidence)) {
    raw.push({ item: failureEvidence, source: 'failure_evidence' });
    if (Array.isArray(failureEvidence.observations)) {
      if (failureEvidence.observations.length > 64) throw new Error('REPAIR_EVIDENCE_OBSERVATIONS_INVALID');
      raw.push(...failureEvidence.observations.map(item => ({ item, source: failureEvidence.source ?? 'failure_evidence' })));
    }
  }
  if (raw.length > 160) throw new Error('REPAIR_EVIDENCE_OBSERVATIONS_INVALID');
  const records = raw.map(({ item, source }) => normalizeObservation(item, source)).filter(Boolean);
  for (const record of records) {
    const mismatches = [];
    let matched = 0, expectedCount = 0;
    for (const key of ['artifactDigest', 'sourceDigest', 'evaluatorDigest', 'planDigest', 'sourceCommitSha', 'workspaceRevision']) {
      if (expected[key] === null) continue;
      expectedCount++;
      if (record[key] === null) continue;
      if (record[key] !== expected[key]) mismatches.push(key);
      else matched++;
    }
    record.bindingStatus = mismatches.length ? 'stale' : expectedCount > 0 && matched === expectedCount ? 'current' : 'unbound';
    record.bindingMismatches = mismatches;
    record.observationSha256 = sha256(canonicalJson(record));
  }
  const distinct = [...new Map(records.map(record => [canonicalJson(record), record])).values()]
    .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
  const counts = {
    total: distinct.length,
    failed: distinct.filter(item => item.status === 'failed').length,
    passed: distinct.filter(item => item.status === 'passed').length,
    notRun: distinct.filter(item => item.status === 'not_run').length,
    unknown: distinct.filter(item => !['failed', 'passed', 'not_run'].includes(item.status)).length,
    stale: distinct.filter(item => item.bindingStatus === 'stale').length,
    current: distinct.filter(item => item.bindingStatus === 'current').length,
    unbound: distinct.filter(item => item.bindingStatus === 'unbound').length
  };
  const semantic = { schema: REPAIR_EVIDENCE_GRAPH_SCHEMA, identity: expected, observations: distinct, counts };
  return Object.freeze({
    ...semantic,
    status: counts.stale ? 'stale_evidence' : counts.failed ? 'failures_observed' : counts.total ? counts.unbound ? 'incompletely_bound' : 'observed' : 'empty',
    fingerprint: sha256(canonicalJson(semantic)),
    counts: Object.freeze(counts),
    observations: Object.freeze(distinct.map(item => Object.freeze(item)))
  });
}
