import { createHash } from 'node:crypto';
import { latestIndependentVerification } from '../core/mission-outcome-verification.mjs';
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
  if (entry?.kind === 'verification' || (entry?.kind === 'mission' &&
      ['mission.task_completed', 'mission.task_reverified'].includes(entry.name))) {
    return classify(latestIndependentVerification([entry]).status);
  }
  const transport = classify(entry.status);
  // A successful tool invocation does not override an explicit unsuccessful outcome.
  if (entry.kind === 'tool' && transport === 'success' && isRecord(entry.output)) {
    const outcome = classify(entry.output.status);
    if (outcome === 'failure' || outcome === 'unknown') return outcome;
    if (entry.output.continueMission === true && outcome !== 'success') return 'unknown';
  }
  return transport;
}

function experienceWindow(entries, limit) {
  const source = entries
    .filter(entry => isRecord(entry) && entry.kind !== 'cognition' &&
      typeof entry.id === 'string' && typeof entry.hash === 'string' &&
      /^[a-f0-9]{64}$/.test(entry.hash) && typeof entry.status === 'string')
    .slice(-limit);
  const sourceRefs = source.map(entry => ({ id: entry.id, hash: entry.hash }));
  // The externally submitted signal arrives after Operator consolidation.
  // Include its receipt in the identity without counting it as task success.
  const friction = entries.filter(row => row?.kind === 'cognition' && row.name === 'friction.observation').slice(-limit);
  const attribution = [...entries].reverse().find(row =>
    row?.kind === 'cognition' && row.name === 'cognition.skill_attribution') ?? null;
  const sourceDigest = digest({
    classificationVersion: 2,
    sourceRefs,
    friction: friction.map(row => row.hash),
    attribution: attribution?.hash ?? null
  });
  return { source, sourceRefs, sourceDigest, friction, attribution };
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

  const { source, sourceRefs, sourceDigest, friction } = experienceWindow(journal.entries, limit);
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
    const group = groups.get(key) ?? { signature: key, kind: entry.kind, name: entry.name, attempts: 0, success: 0, failure: 0, unknown: 0, latestStatus: null, latestCategory: null };
    group.attempts++;
    group[category] = (group[category] ?? 0) + 1;
    group.latestStatus = entry.status;
    group.latestCategory = category;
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
      recovered: group.latestCategory === 'success' && group.failure + group.unknown > 0
    }));
  const attribution = [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'cognition.skill_attribution') ?? null;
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
    skillAttribution: attribution ? Object.freeze({
      retrieved: attribution.output?.retrieved === true,
      selected: attribution.output?.selected === true,
      applied: attribution.output?.applied === true,
      verifiedEffect: attribution.output?.verifiedEffect === true,
      falseAttribution: attribution.output?.falseAttribution === true,
      negativeTransfer: attribution.output?.negativeTransfer === true,
      receiptId: attribution.id
    }) : null,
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
  const receipt = journal.entries.find(row => row.id === consolidation.receipt.id &&
    row.hash === consolidation.receipt.hash && row.kind === 'cognition' &&
    row.name === 'cognition.experience_consolidated' && row.status === 'completed');
  if (!receipt || (journal.projectId && journal.projectId !== projectId) ||
      receipt.output?.sourceDigest !== consolidation.sourceDigest ||
      !Number.isSafeInteger(receipt.input?.limit) || receipt.input.limit < 1 || receipt.input.limit > MAX_LIMIT) {
    return Object.freeze({ status: 'not_eligible', reason: 'CONSOLIDATION_BINDING_INVALID' });
  }
  const { source, sourceDigest } = experienceWindow(journal.entries, receipt.input.limit);
  const verification = latestIndependentVerification(source);
  const full = latestIndependentVerification(journal.entries);
  if (sourceDigest !== consolidation.sourceDigest || full.status !== 'passed' ||
      full.resultDigest !== verification.resultDigest || full.receiptId !== verification.receiptId) {
    return Object.freeze({ status: 'not_eligible', reason: 'CONSOLIDATION_EVIDENCE_INCOMPLETE' });
  }
  if (!verification || verification.status !== 'passed' || !RESULT_DIGEST.test(verification.resultDigest ?? '')) {
    return Object.freeze({ status: 'not_eligible', reason: 'INDEPENDENT_VERIFICATION_MISSING' });
  }
  const recovered = (receipt.output.summary?.recurringSignatures ?? []).filter(item => item.recovered).length;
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
