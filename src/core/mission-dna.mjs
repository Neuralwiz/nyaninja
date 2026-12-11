import { canonicalJson } from './journal.mjs';

const MAX_EVENTS = 600;
const HASH = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const IDENTITY_FIELDS = [
  'taskId', 'planDigest', 'actionDigest', 'candidateDigest', 'resultDigest',
  'correlationId', 'causationId', 'parentReceiptHash', 'verificationId'
];

function fail(code) { throw new Error(code); }
function safeId(value) {
  return typeof value === 'string' && SAFE_ID.test(value) ? value : null;
}
function eventIdentity(item) {
  return canonicalJson({
    kind: item.kind, name: item.name, status: item.status,
    taskId: item.identity.taskId, planDigest: item.identity.planDigest,
    actionDigest: item.identity.actionDigest, candidateDigest: item.identity.candidateDigest,
    resultDigest: item.identity.resultDigest, correlationId: item.lineage.correlationId,
    causationId: item.lineage.causationId, parentReceiptResolved: item.lineage.parentReceiptResolved,
    verificationId: item.identity.verificationId
  });
}

/**
 * Mission DNA is a deterministic, privacy-bounded description of recorded work.
 * It never infers causality: lineage fields are exposed only when explicitly
 * present in journal input, and only explicit receipt-hash references are marked
 * as resolvable links.
 */
export async function createMissionDnaSnapshot({ journal, missionId, limit = MAX_EVENTS } = {}) {
  if (!journal || !Array.isArray(journal.entries) || typeof journal.verify !== 'function') {
    fail('MISSION_DNA_JOURNAL_REQUIRED');
  }
  if (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128) {
    fail('MISSION_DNA_MISSION_ID_INVALID');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_EVENTS) {
    fail('MISSION_DNA_LIMIT_INVALID');
  }
  if (journal.tail && typeof journal.tail.then === 'function') await journal.tail;
  if (!await journal.verify()) fail('MISSION_DNA_JOURNAL_INTEGRITY_FAILED');

  const matching = journal.entries.filter(entry =>
    (entry?.input?.missionId ?? entry?.missionId ?? null) === missionId
  );
  const selected = matching.slice(-limit);
  const knownHashes = new Set(matching.map(entry => entry.hash).filter(hash => HASH.test(hash ?? '')));
  const events = selected.map(entry => {
    if (!HASH.test(entry.hash ?? '') ||
        (entry.seq === 1 ? entry.previousHash !== 'GENESIS' : !HASH.test(entry.previousHash ?? ''))) {
      fail('MISSION_DNA_RECEIPT_INVALID');
    }
    const input = entry.input && typeof entry.input === 'object' ? entry.input : {};
    const identity = {};
    for (const key of IDENTITY_FIELDS) {
      if (key === 'correlationId' || key === 'causationId' || key === 'parentReceiptHash') continue;
      const value = input[key] ?? entry.output?.[key];
      if (typeof value === 'string' && value.length <= 160) identity[key] = value;
    }
    const lineage = {
      correlationId: safeId(input.correlationId),
      causationId: safeId(input.causationId),
      parentReceiptHash: HASH.test(input.parentReceiptHash ?? '') ? input.parentReceiptHash : null
    };
    return Object.freeze({
      id: entry.runId + ':' + entry.seq + ':' + entry.hash,
      runId: entry.runId, seq: entry.seq, kind: entry.kind, name: entry.name,
      status: entry.status, receiptHash: entry.hash, previousHash: entry.previousHash,
      identity: Object.freeze(identity),
      lineage: Object.freeze({
        ...lineage,
        parentReceiptResolved: lineage.parentReceiptHash ? knownHashes.has(lineage.parentReceiptHash) : false
      })
    });
  });
  const identities = events.map(eventIdentity);
  const body = {
    schema: 'nyaninja/mission-dna/v1', missionId,
    source: 'verified-run-journal', chainIntegrity: 'verified',
    outcomeVerification: 'not_asserted',
    eventCount: matching.length, returnedEventCount: events.length,
    truncated: matching.length > events.length,
    explicitCorrelationCount: events.filter(event => event.lineage.correlationId).length,
    explicitCausationCount: events.filter(event => event.lineage.causationId).length,
    resolvedParentReceiptCount: events.filter(event => event.lineage.parentReceiptResolved).length,
    unresolvedParentReceiptCount: events.filter(event => event.lineage.parentReceiptHash && !event.lineage.parentReceiptResolved).length,
    events
  };
  const digest = await digestCanonical(body);
  return Object.freeze({ ...body, dnaDigest: digest, events: Object.freeze(events) });
}

async function digestCanonical(value) {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Compare two DNA snapshots by recorded event signatures, never by narrative similarity. */
export function compareMissionDna(left, right) {
  if (left?.schema !== 'nyaninja/mission-dna/v1' || right?.schema !== 'nyaninja/mission-dna/v1' ||
      left.chainIntegrity !== 'verified' || right.chainIntegrity !== 'verified' ||
      !Array.isArray(left.events) || !Array.isArray(right.events)) {
    fail('MISSION_DNA_COMPARISON_REQUIRES_VERIFIED_SNAPSHOTS');
  }
  const leftCounts = new Map(), rightCounts = new Map();
  for (const event of left.events) leftCounts.set(eventIdentity(event), (leftCounts.get(eventIdentity(event)) ?? 0) + 1);
  for (const event of right.events) rightCounts.set(eventIdentity(event), (rightCounts.get(eventIdentity(event)) ?? 0) + 1);
  const shared = [], leftOnly = [], rightOnly = [];
  for (const [signature, count] of leftCounts) {
    const overlap = Math.min(count, rightCounts.get(signature) ?? 0);
    for (let index = 0; index < overlap; index += 1) shared.push(signature);
    for (let index = overlap; index < count; index += 1) leftOnly.push(signature);
  }
  for (const [signature, count] of rightCounts) {
    const overlap = Math.min(count, leftCounts.get(signature) ?? 0);
    for (let index = overlap; index < count; index += 1) rightOnly.push(signature);
  }
  const denominator = shared.length + leftOnly.length + rightOnly.length;
  return Object.freeze({
    schema: 'nyaninja/mission-dna-comparison/v1',
    leftMissionId: left.missionId, rightMissionId: right.missionId,
    leftDnaDigest: left.dnaDigest ?? null, rightDnaDigest: right.dnaDigest ?? null,
    sharedEventCount: shared.length, leftOnlyEventCount: leftOnly.length,
    rightOnlyEventCount: rightOnly.length,
    structuralSimilarity: denominator === 0 ? 1 : shared.length / denominator,
    interpretation: 'recorded_structure_only',
    causalConclusion: 'not_asserted',
    outcomeConclusion: 'not_asserted'
  });
}

export { MAX_EVENTS as MAX_MISSION_DNA_EVENTS };
