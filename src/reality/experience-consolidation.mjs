import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const SUCCESS = new Set(['ok', 'passed', 'completed', 'succeeded']);
const FAILURE = new Set(['failed', 'blocked', 'error']);
const UNKNOWN = new Set(['unknown', 'not_run', 'timed_out', 'cancelled']);
const MAX_LIMIT = 500;

function classify(status) {
  if (SUCCESS.has(status)) return 'success';
  if (FAILURE.has(status)) return 'failure';
  if (UNKNOWN.has(status)) return 'unknown';
  return 'other';
}

function classifyEntry(entry) {
  // Mission task completion is a scheduler state. Success requires the independent verifier.
  if (entry?.kind === 'mission' && (entry.name === 'mission.task_completed' || entry.name === 'mission.task_reverified')) {
    const verification = entry.output?.verification;
    const digestBound = typeof entry.output?.resultDigest === 'string' && /^[a-f0-9]{64}$/.test(entry.output.resultDigest);
    if (verification === 'passed' && digestBound) return 'success';
    if (verification === 'failed') return 'failure';
    return 'unknown';
  }
  return classify(entry.status);
}

/**
 * Create an evidence-linked, deterministic episode summary from the existing
 * append-only journal. This is descriptive consolidation, not causal learning:
 * it never promotes a strategy, invents a lesson, or writes Project Memory.
 */
export async function consolidateMissionExperience({ journal, limit = 500 } = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) {
    fail('COGNITIVE_CONSOLIDATION_JOURNAL_INVALID');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    fail('COGNITIVE_CONSOLIDATION_LIMIT_INVALID');
  }
  if (!await journal.verify()) fail('COGNITIVE_CONSOLIDATION_JOURNAL_INTEGRITY_FAILED');

  const source = journal.entries
    .filter(entry => isRecord(entry) && entry.kind !== 'cognition' &&
      typeof entry.id === 'string' && typeof entry.hash === 'string' &&
      /^[a-f0-9]{64}$/.test(entry.hash) && typeof entry.status === 'string')
    .slice(-limit);
  const sourceRefs = source.map(entry => ({ id: entry.id, hash: entry.hash }));
  const sourceDigest = digest(sourceRefs);
  const prior = journal.entries.find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'cognition.experience_consolidated' &&
    entry?.output?.sourceDigest === sourceDigest
  );
  if (prior) {
    return Object.freeze({
      status: 'already_consolidated',
      sourceDigest,
      summary: prior.output.summary,
      receipt: Object.freeze({ id: prior.id, hash: prior.hash })
    });
  }

  const counts = { success: 0, failure: 0, unknown: 0, other: 0 };
  const groups = new Map();
  for (const entry of source) {
    const category = classifyEntry(entry);
    counts[category]++;
    const key = digest({ kind: entry.kind, name: entry.name, input: entry.input ?? null });
    const group = groups.get(key) ?? { signature: key, kind: entry.kind, name: entry.name, attempts: 0, success: 0, failure: 0, unknown: 0, latestStatus: null };
    group.attempts++;
    group[category] = (group[category] ?? 0) + 1;
    group.latestStatus = entry.status;
    groups.set(key, group);
  }
  const recurring = [...groups.values()]
    .filter(group => group.attempts > 1 && (group.failure > 0 || group.unknown > 0))
    .sort((a, b) => b.attempts - a.attempts || a.signature.localeCompare(b.signature))
    .slice(0, 20)
    .map(group => Object.freeze({
      signature: group.signature, kind: group.kind, name: group.name,
      attempts: group.attempts, success: group.success, failure: group.failure,
      unknown: group.unknown, latestStatus: group.latestStatus,
      recovered: SUCCESS.has(group.latestStatus) && group.failure + group.unknown > 0
    }));
  const friction = journal.entries.filter(entry =>
    entry?.kind === 'cognition' && entry?.name === 'friction.observation');
  const summary = Object.freeze({
    schema: 'nyaninja/experience-summary/v1',
    sourceCount: source.length,
    counts: Object.freeze(counts),
    recurringSignatures: Object.freeze(recurring),
    evidenceRefs: Object.freeze(sourceRefs.slice(-80)),
    evidenceRefsTruncated: sourceRefs.length > 80,
    verifiedFrictionCount: friction.filter(entry => entry.output?.status === 'verified_against_journal').length,
    unverifiedFrictionCount: friction.filter(entry => entry.output?.status !== 'verified_against_journal').length,
    semanticallySupportedFrictionCount: friction.filter(entry => entry.output?.claimSupport === 'supported').length,
    frictionClaimStatus: 'hypothesis',
    causalClaims: Object.freeze([]),
    strategyPromotions: 0,
    projectMemoryWrites: 0
  });
  const receipt = await journal.append({
    kind: 'cognition',
    name: 'cognition.experience_consolidated',
    status: 'completed',
    input: { sourceCount: source.length, sourceDigest, limit },
    output: { sourceDigest, summary }
  });
  return Object.freeze({
    status: 'consolidated',
    sourceDigest,
    summary,
    receipt: Object.freeze({ id: receipt.id, hash: receipt.hash })
  });
}

const RESULT_DIGEST = /^[a-f0-9]{64}$/;

function independentVerification(entry) {
  if (entry?.kind === 'verification') {
    const status = entry.status === 'passed' || entry.output?.status === 'passed' ? 'passed'
      : entry.status === 'failed' || entry.output?.status === 'failed' ? 'failed'
      : null;
    const resultDigest = RESULT_DIGEST.test(entry.output?.resultDigest ?? '') ? entry.output.resultDigest
      : RESULT_DIGEST.test(entry.hash ?? '') ? entry.hash : null;
    if (!status) return null;
    return { key: 'verification:' + (entry.id ?? entry.hash ?? status), status, resultDigest, receiptId: entry.id ?? null };
  }
  if (entry?.kind !== 'mission' || !['mission.task_completed', 'mission.task_reverified'].includes(entry.name)) return null;
  const taskId = typeof entry.input?.taskId === 'string' ? entry.input.taskId.trim() : '';
  const status = entry.output?.verification;
  const resultDigest = entry.output?.resultDigest;
  if (!taskId || !RESULT_DIGEST.test(resultDigest ?? '') || !['passed', 'failed', 'not_run'].includes(status)) return null;
  return { key: 'task:' + taskId, status, resultDigest, receiptId: entry.id ?? null };
}

function latestIndependentVerification(entries) {
  const latest = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = independentVerification(entry);
    if (item) latest.set(item.key, item);
  }
  const rows = [...latest.values()];
  if (rows.some(row => row.status === 'failed')) {
    return { status: 'failed', resultDigest: null, receiptId: rows.find(row => row.status === 'failed')?.receiptId ?? null };
  }
  if (rows.length && rows.every(row => row.status === 'passed' && RESULT_DIGEST.test(row.resultDigest ?? ''))) {
    return { status: 'passed', resultDigest: rows.at(-1).resultDigest, receiptId: rows.at(-1).receiptId };
  }
  return { status: 'not_run', resultDigest: null, receiptId: null };
}

/**
 * Build a project-memory lesson only from digest-bound independent verification.
 * Tool success alone is not eligible. This does not write memory itself.
 */
export function deriveVerifiedExperienceLesson({
  journal, projectId, consolidation
} = {}) {
  if (!journal || !Array.isArray(journal.entries) || typeof projectId !== 'string' || !projectId.trim()) {
    return Object.freeze({ status: 'not_eligible', reason: 'EXPERIENCE_INPUT_INVALID' });
  }
  if (!consolidation?.receipt?.id || !consolidation?.receipt?.hash || !consolidation?.sourceDigest) {
    return Object.freeze({ status: 'not_eligible', reason: 'CONSOLIDATION_RECEIPT_MISSING' });
  }
  const verification = latestIndependentVerification(journal.entries);
  if (!verification || verification.status !== 'passed' || !RESULT_DIGEST.test(verification.resultDigest ?? '')) {
    return Object.freeze({ status: 'not_eligible', reason: 'INDEPENDENT_VERIFICATION_MISSING' });
  }
  const recovered = (consolidation.summary?.recurringSignatures ?? []).filter(item => item.recovered).length;
  const conclusion = ('Verifierat uppdrag: oberoende kontroll godkänd. Återkommande fel återställda: ' + recovered + '.').slice(0, 240);
  return Object.freeze({
    status: 'eligible',
    text: conclusion,
    metadata: Object.freeze({
      schema: 'nyaninja/verified-experience-memory/v1',
      projectId,
      verificationStatus: 'passed',
      independentVerifier: true,
      resultDigest: verification.resultDigest,
      sourceDigest: consolidation.sourceDigest,
      conclusion,
      sourceReceipt: {
        runId: journal.runId,
        receiptId: consolidation.receipt.id,
        receiptHash: consolidation.receipt.hash
      }
    })
  });
}
