import { createHash } from 'node:crypto';
import { latestIndependentVerification } from '../core/mission-outcome-verification.mjs';
import { canonicalJson } from '../core/journal.mjs';
import { classifyEvidenceLayers } from './evidence-layers.mjs';

export const FRICTION_OBSERVATION_SCHEMA = 'nyaninja/friction-observation/v1';
export const MIRROR_PACKET_SCHEMA = 'nyaninja/mirror-packet/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const KINDS = new Set(['stall', 'wrong_tool', 'waste', 'context_loss', 'missing_capability', 'other']);
const SECRET = /(?:bearer\s+[A-Za-z0-9._-]{8,}|(?:sk|xai|ghp|gho|github_pat)[-_][A-Za-z0-9_-]{10,}|(?:password|api[_ -]?key|authorization|cookie|session[_ -]?token)\s*[:=]\s*\S+)/gi;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const redact = (value, max = 240) => String(value ?? '').replace(SECRET, '[REDACTED]').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);

const REPLAY_ID = /^[A-Za-z0-9_-]{1,160}:([1-9][0-9]{0,5}):([a-f0-9]{64})$/;

function citedReceipts(observation) {
  if (!Array.isArray(observation?.citedReceipts) || observation.citedReceipts.length < 1 ||
      observation.citedReceipts.length > 8) fail('FRICTION_CITATIONS_INVALID');
  return observation.citedReceipts.map(item => {
    if (!isRecord(item) || typeof item.id !== 'string') fail('FRICTION_CITATION_INVALID');
    const hash = HASH.test(item.hash ?? '') ? item.hash
      : HASH.test(item.receiptHash ?? '') ? item.receiptHash : null;
    if (!hash) fail('FRICTION_CITATION_INVALID');
    if (/^r[1-9][0-9]{0,5}$/.test(item.id)) return { id: item.id, hash };
    const replay = REPLAY_ID.exec(item.id);
    if (!replay || replay[2] !== hash) fail('FRICTION_CITATION_INVALID');
    return { id: item.id, hash, seq: Number(replay[1]) };
  });
}

function matchCitation(journal, citation) {
  if (citation.seq) {
    return journal.entries.find(item => item.seq === citation.seq && item.hash === citation.hash &&
      citation.id === item.runId + ':' + item.seq + ':' + item.hash) ?? null;
  }
  return journal.entries.find(item => item.id === citation.id && item.hash === citation.hash) ?? null;
}

/**
 * External friction notes are untrusted until they bind to journal receipts.
 * Matching a failed receipt proves provenance only. It does not prove the
 * observation's concrete claim, establish a cause, or authorize a work method.
 */
export function verifyFrictionObservation({ observation, journal, journalIntegrity = 'unknown' } = {}) {
  if (!isRecord(observation) || observation.schema !== FRICTION_OBSERVATION_SCHEMA) {
    fail('FRICTION_OBSERVATION_INVALID');
  }
  if (!ID.test(observation.missionId ?? '') || !KINDS.has(observation.kind) ||
      typeof observation.claim !== 'string' || observation.claim.trim().length < 8 ||
      observation.claim.length > 400) fail('FRICTION_OBSERVATION_INVALID');
  if (!journal || !Array.isArray(journal.entries)) fail('FRICTION_JOURNAL_REQUIRED');
  if (journal.missionId && journal.missionId !== observation.missionId) fail('FRICTION_MISSION_INVALID');
  const citations = citedReceipts(observation);
  const matched = [];
  const matchedEntries = [];
  const missing = [];
  for (const citation of citations) {
    const entry = matchCitation(journal, citation);
    if (!entry) missing.push(citation.id);
    else {
      matchedEntries.push(entry);
      matched.push({
        id: entry.id,
        replayId: typeof entry.runId === 'string' ? entry.runId + ':' + entry.seq + ':' + entry.hash : null,
        hash: entry.hash,
        name: entry.name,
        status: entry.status,
        kind: entry.kind
      });
    }
  }
  const failedMatch = matched.some(item => ['failed', 'blocked', 'unknown', 'not_run'].includes(item.status));
  const status = missing.length ? 'unverified'
    : failedMatch ? 'verified_against_journal'
    : 'cited_without_failure';
  const layers = classifyEvidenceLayers({
    journalIntegrity,
    citationsMatched: missing.length === 0 && matched.length > 0,
    claim: observation.claim,
    receipts: matchedEntries
  });
  const body = {
    schema: FRICTION_OBSERVATION_SCHEMA,
    missionId: observation.missionId,
    kind: observation.kind,
    claim: redact(observation.claim, 400),
    citedReceipts: citations,
    matched,
    missing,
    status,
    evidenceLayers: layers,
    claimSupport: layers.semanticSupport,
    claimStatus: 'hypothesis',
    untrustedUntilVerified: true,
    authority: 'signal-only',
    grantsPermission: false,
    changesApproval: false,
    workMethod: false,
    observedCostUsd: Number.isFinite(observation.observedCostUsd) ? observation.observedCostUsd : null,
    observedLatencyMs: Number.isSafeInteger(observation.observedLatencyMs) ? observation.observedLatencyMs : null
  };
  return Object.freeze({ ...body, observationSha256: digest(body) });
}

export async function recordFrictionObservation({ journal, observation, observerId = 'external-agent' } = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function') {
    fail('FRICTION_JOURNAL_REQUIRED');
  }
  if (!await journal.verify()) fail('FRICTION_JOURNAL_INTEGRITY_FAILED');
  const verified = verifyFrictionObservation({ observation, journal, journalIntegrity: 'valid' });
  const prior = journal.entries.find(row => row.kind === 'cognition' && row.name === 'friction.observation' &&
    row.input?.observerId === redact(observerId, 80) && row.input?.observationSha256 === verified.observationSha256);
  if (prior) return Object.freeze({ ...verified, journalReceipt: { id: prior.id, hash: prior.hash } });
  const receipt = await journal.append({
    kind: 'cognition',
    name: 'friction.observation',
    status: verified.status === 'verified_against_journal' ? 'completed' : 'unknown',
    input: {
      observerId: redact(observerId, 80),
      missionId: verified.missionId,
      kind: verified.kind,
      observationSha256: verified.observationSha256
    },
    output: verified
  });
  return Object.freeze({ ...verified, journalReceipt: { id: receipt.id, hash: receipt.hash } });
}

function journalBound(entry) {
  return typeof entry?.id === 'string' && /^r[1-9][0-9]{0,5}$/.test(entry.id) && HASH.test(entry.hash ?? '');
}

export function createMirrorPacket({ missionId, journal, sourceSha = null, hop = 0 } = {}) {
  if (!ID.test(missionId ?? '') || !journal || !Array.isArray(journal.entries)) fail('MIRROR_PACKET_INVALID');
  if (!Number.isSafeInteger(hop) || hop < 0 || hop > 2) fail('MIRROR_HOP_INVALID');
  if (journal.missionId != null && journal.missionId !== missionId) fail('MIRROR_JOURNAL_SCOPE_MISMATCH');
  let projectId = journal.projectId;
  const bound = journal.entries.filter(entry => {
    projectId ??= entry?.projectId;
    if ((entry?.missionId != null && entry.missionId !== missionId) ||
        (entry?.projectId != null && entry.projectId !== projectId) ||
        (journal.runId != null && entry?.runId != null && entry.runId !== journal.runId)) {
      fail('MIRROR_JOURNAL_SCOPE_MISMATCH');
    }
    return journalBound(entry);
  });
  const citableReceipts = bound.slice(-12).map(entry => ({
    id: entry.id,
    replayId: typeof entry.runId === 'string' ? entry.runId + ':' + entry.seq + ':' + entry.hash : null,
    hash: entry.hash,
    name: redact(entry.name, 64),
    status: entry.status,
    kind: redact(entry.kind, 40)
  }));
  const failures = bound.filter(entry =>
    ['failed', 'blocked', 'unknown', 'not_run'].includes(entry.status)).slice(-8).map(entry => ({
    id: entry.id,
    hash: entry.hash,
    name: redact(entry.name, 64),
    status: entry.status,
    journalBound: true,
    verified: false
  }));
  const friction = bound.filter(entry =>
    entry?.kind === 'cognition' && entry?.name === 'friction.observation').slice(-8).map(entry => ({
    id: entry.id,
    hash: entry.hash,
    status: entry.output?.status ?? 'unverified',
    kind: entry.output?.kind ?? 'other',
    verified: false,
    provenanceBound: entry.output?.status === 'verified_against_journal',
    claimSupport: entry.output?.claimSupport ?? 'not_evaluated'
  }));
  const body = {
    schema: MIRROR_PACKET_SCHEMA,
    protocol: 'NYANINJA_MIRROR_V1',
    missionId,
    source: 'nyaninja',
    target: 'external-review',
    hop,
    maxHops: 2,
    version: typeof sourceSha === 'string' ? sourceSha.slice(0, 64) : null,
    journalHeadHash: HASH.test(journal.entries.at(-1)?.hash ?? '') ? journal.entries.at(-1).hash : null,
    receiptCount: journal.entries.length,
    authority: 'signal-only',
    externalSend: false,
    grantsPermission: false,
    changesApproval: false,
    citableReceipts,
    failures,
    friction,
    outcomeVerification: latestIndependentVerification(journal.entries).status
  };
  return Object.freeze({ ...body, packetSha256: digest(body) });
}

export function forwardMirrorPacket(packet, target) {
  if (!isRecord(packet) || packet.schema !== MIRROR_PACKET_SCHEMA ||
      packet.authority !== 'signal-only' || packet.externalSend !== false ||
      packet.grantsPermission !== false || !Number.isSafeInteger(packet.hop) ||
      packet.changesApproval !== false || packet.maxHops !== 2 || packet.hop < 0 || packet.hop >= packet.maxHops || typeof target !== 'string' ||
      !['external-review', 'development-agent', 'owner-review'].includes(target) ||
      target === packet.target) return null;
  const { packetSha256, ...rest } = packet;
  if (packetSha256 !== digest(rest)) return null;
  const next = { ...rest, target, hop: packet.hop + 1 };
  return Object.freeze({ ...next, packetSha256: digest(next) });
}
