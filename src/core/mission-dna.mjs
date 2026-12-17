import { createHash } from 'node:crypto';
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

// Keep Mission DNA's event ownership rules identical to Mission Replay.
// Evidence records may carry their Mission scope inside input.evidence.
function resolveMissionId(entry) {
  if (typeof entry?.input?.missionId === 'string' && entry.input.missionId) return entry.input.missionId;
  if (typeof entry?.input?.evidence?.missionId === 'string' && entry.input.evidence.missionId) {
    return entry.input.evidence.missionId;
  }
  if (typeof entry?.missionId === 'string' && entry.missionId) return entry.missionId;
  return null;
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

  const matching = journal.entries.filter(entry => resolveMissionId(entry) === missionId);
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
  const digest = digestCanonical(body);
  return Object.freeze({ ...body, dnaDigest: digest, events: Object.freeze(events) });
}

function digestCanonical(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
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

/**
 * Project explicit, recorded relationships into a graph.
 * No edge is inferred from timestamps, adjacency, shared task labels or hashes
 * other than a directly recorded parentReceiptHash.
 */
export function buildMissionCausalGraph(snapshot) {
  if (snapshot?.schema !== 'nyaninja/mission-dna/v1' || snapshot.chainIntegrity !== 'verified' ||
      !Array.isArray(snapshot.events)) fail('MISSION_DNA_GRAPH_REQUIRES_VERIFIED_SNAPSHOT');
  const nodes = snapshot.events.map(event => Object.freeze({
    id: event.id, receiptHash: event.receiptHash, name: event.name,
    kind: event.kind, status: event.status, runId: event.runId, seq: event.seq,
    taskId: event.identity?.taskId ?? null,
    correlationId: event.lineage?.correlationId ?? null
  }));
  const byCorrelation = new Map();
  const byReceipt = new Map(nodes.map(node => [node.receiptHash, node.id]));
  for (const event of snapshot.events) {
    const correlationId = event.lineage?.correlationId;
    if (correlationId) {
      const bucket = byCorrelation.get(correlationId) ?? [];
      bucket.push(event);
      byCorrelation.set(correlationId, bucket);
    }
  }
  const edges = [];
  const unresolved = [];
  const addEdge = (from, to, relation, evidence) => {
    if (!from || !to || from === to) return;
    edges.push(Object.freeze({ id: relation + ':' + from + ':' + to, from, to, relation, evidence }));
  };
  for (const event of snapshot.events) {
    const from = event.id;
    const { causationId, parentReceiptHash } = event.lineage ?? {};
    if (causationId) {
      const parents = byCorrelation.get(causationId) ?? [];
      if (parents.length) {
        for (const parent of parents) addEdge(parent.id, from, 'explicit_causation', 'recorded_causation_id');
      } else unresolved.push(Object.freeze({ eventId: from, relation: 'explicit_causation', reference: causationId }));
    }
    if (parentReceiptHash) {
      const parentId = byReceipt.get(parentReceiptHash);
      if (parentId) addEdge(parentId, from, 'parent_receipt', 'recorded_parent_receipt_hash');
      else unresolved.push(Object.freeze({ eventId: from, relation: 'parent_receipt', reference: parentReceiptHash }));
    }
  }
  const edgeIds = new Set();
  const uniqueEdges = edges.filter(edge => {
    if (edgeIds.has(edge.id)) return false;
    edgeIds.add(edge.id);
    return true;
  });
  return Object.freeze({
    schema: 'nyaninja/mission-causal-graph/v1',
    missionId: snapshot.missionId,
    sourceDnaDigest: snapshot.dnaDigest ?? null,
    chainIntegrity: 'verified',
    edgeSemantics: 'explicit_references_only',
    nodes: Object.freeze(nodes),
    edges: Object.freeze(uniqueEdges),
    unresolvedReferences: Object.freeze(unresolved),
    causalConclusion: 'not_asserted',
    outcomeConclusion: 'not_asserted'
  });
}
