import { laboratoryReplay } from './laboratory-replay.mjs';
import { resolveJournalEntryMissionId } from './mission-scope.mjs';
import { composeMissionOutcomeVerification, findDeliveredResultDigest } from './mission-outcome-verification.mjs';
import { toolCallSubject } from './tool-subject.mjs';

const MAX_REPLAY_ITEMS = 600;
const DIGEST = /^[a-f0-9]{64}$/;
const DIAGNOSTIC_TEXT = /^[A-Za-z0-9_.:-]{1,80}$/;

function sourceDiagnostic(entry) {
  if (entry?.kind !== 'tool' || entry.name !== 'github_diagnose_source' ||
      !entry.output || typeof entry.output !== 'object' || Array.isArray(entry.output)) return null;
  const text = value => typeof value === 'string' && DIAGNOSTIC_TEXT.test(value) ? value : null;
  return Object.freeze({
    publicRead: entry.output.publicRead === true,
    publicError: text(entry.output.publicError),
    connection: text(entry.output.connection),
    visibility: text(entry.output.visibility)
  });
}

const ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

function toolFailureDiagnostic(entry) {
  if (entry?.kind !== 'tool' || !['failed', 'unknown', 'blocked'].includes(entry.status)) return null;
  const failureCode = typeof entry.output?.failureCode === 'string' && DIAGNOSTIC_TEXT.test(entry.output.failureCode)
    ? entry.output.failureCode : null;
  if (!failureCode) return null;
  const candidateId = typeof entry.input?.candidateId === 'string' && ASSET_ID.test(entry.input.candidateId)
    ? entry.input.candidateId : null;
  const candidateSha256 = typeof entry.input?.candidateSha256 === 'string' && DIGEST.test(entry.input.candidateSha256)
    ? entry.input.candidateSha256 : null;
  const viewIds = Array.isArray(entry.input?.viewIds)
    ? entry.input.viewIds.filter(id => typeof id === 'string' && ASSET_ID.test(id)).slice(0, 6)
    : [];
  return Object.freeze({
    failureCode,
    ...(candidateId ? { candidateId } : {}),
    ...(candidateSha256 ? { candidateSha256 } : {}),
    ...(viewIds.length ? { viewIds: Object.freeze(viewIds) } : {})
  });
}

function costCeilingDiagnostic(entry) {
  if (entry?.kind !== 'model' || entry.name !== 'complete' || entry.status !== 'blocked') return null;
  if (entry.output?.error !== 'COST_CEILING_EXCEEDED') return null;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const reason = typeof entry.output.reservationReason === 'string' && DIAGNOSTIC_TEXT.test(entry.output.reservationReason)
    ? entry.output.reservationReason : null;
  return Object.freeze({
    reservationReason: reason,
    inputBytes: count(entry.output.inputBytes),
    toolCount: count(entry.output.toolCount),
    requestedMicroUsd: count(entry.output.requestedMicroUsd),
    remainingMicroUsd: count(entry.output.remainingMicroUsd)
  });
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const COST_SOURCE = /^[A-Za-z0-9_.:-]{1,40}$/;

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function modelTelemetryProjection(entry) {
  if (entry?.kind !== 'model') return null;
  const raw = entry.output?.telemetry && typeof entry.output.telemetry === 'object' && !Array.isArray(entry.output.telemetry)
    ? entry.output.telemetry : null;
  if (!raw) return null;
  const model = [raw.effectiveModel, raw.requestedModel, raw.model]
    .find(value => typeof value === 'string' && MODEL_ID.test(value)) ?? null;
  const started = Date.parse(entry.startedAt ?? '');
  const finished = Date.parse(entry.finishedAt ?? '');
  const latencyFromClock = Number.isFinite(started) && Number.isFinite(finished) && finished >= started
    ? finished - started : null;
  const telemetry = {
    inputTokens: tokenCount(raw.inputTokens),
    cachedInputTokens: tokenCount(raw.cachedInputTokens),
    outputTokens: tokenCount(raw.outputTokens),
    reasoningTokens: tokenCount(raw.reasoningTokens),
    costUsd: finiteNumber(raw.costUsd),
    costSource: typeof raw.costSource === 'string' && COST_SOURCE.test(raw.costSource) ? raw.costSource : null,
    latencyMs: tokenCount(raw.durationMs) ?? tokenCount(raw.latencyMs) ?? latencyFromClock,
    inputBytes: tokenCount(raw.inputBytes) ?? tokenCount(entry.output?.inputBytes) ?? tokenCount(entry.input?.inputBytes),
    model
  };
  const cachedShare = finiteNumber(raw.cachedShare);
  const prefixSharedChars = tokenCount(raw.prefixSharedChars);
  const prefixStableShare = finiteNumber(raw.prefixStableShare);
  if (cachedShare !== null) telemetry.cachedShare = cachedShare;
  if (prefixSharedChars !== null) telemetry.prefixSharedChars = prefixSharedChars;
  if (prefixStableShare !== null) telemetry.prefixStableShare = prefixStableShare;
  if (Object.values(telemetry).every(value => value === null)) return null;
  return Object.freeze(telemetry);
}

function fail(code) {
  throw new Error(code);
}

function classifyRecordedEvent(entry) {
  const name = String(entry?.name ?? '').toLowerCase();
  const status = String(entry?.status ?? '').toLowerCase();
  if (status === 'failed' || /failed|failure|error/.test(name)) return 'error';
  if (status === 'blocked' || status === 'unknown' || /approval|required|blocked|stall|reconcil/.test(name)) return 'attention';
  if (status === 'completed' || /saved|integrat|completed|evaluated/.test(name)) return 'checkpoint';
  return 'activity';
}

/**
 * Build a privacy-bounded replay projection from the authoritative RunJournal.
 * A verified hash chain proves journal integrity, not the truth of a recorded
 * outcome; the projection deliberately exposes those as separate concepts.
 */
export async function createMissionReplaySnapshot({
  journal, missionId, limit = MAX_REPLAY_ITEMS, goal = null, executionStatus = null
} = {}) {
  if (!journal || !Array.isArray(journal.entries) || typeof journal.verify !== 'function') {
    fail('MISSION_REPLAY_JOURNAL_REQUIRED');
  }
  if (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128) {
    fail('MISSION_REPLAY_MISSION_ID_INVALID');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_REPLAY_ITEMS) {
    fail('MISSION_REPLAY_LIMIT_INVALID');
  }
  if (journal.tail && typeof journal.tail.then === 'function') await journal.tail;
  const chainVerified = await journal.verify();
  if (!chainVerified) fail('MISSION_REPLAY_JOURNAL_INTEGRITY_FAILED');

  const matching = journal.entries.filter(entry => resolveJournalEntryMissionId(entry) === missionId);
  const scoped = matching.find(entry => entry?.projectId || entry?.input?.planDigest) ?? matching[0] ?? null;
  const projectId = typeof scoped?.projectId === 'string' ? scoped.projectId : null;
  const planDigest = matching.map(entry => entry?.input?.planDigest).find(value => typeof value === 'string') ?? null;
  const selected = matching.slice(-limit);
  const items = selected.map(entry => {
    const validPreviousHash = entry.seq === 1
      ? entry.previousHash === 'GENESIS'
      : DIGEST.test(entry.previousHash ?? '');
    if (!DIGEST.test(entry.hash ?? '') || !validPreviousHash) {
      fail('MISSION_REPLAY_RECEIPT_HASH_INVALID');
    }
    const diagnostic = sourceDiagnostic(entry) ?? costCeilingDiagnostic(entry) ?? toolFailureDiagnostic(entry);
    const telemetry = modelTelemetryProjection(entry);
    const laboratory = laboratoryReplay(entry);
    return Object.freeze({
      id: entry.runId + ':' + entry.seq + ':' + entry.hash,
      runId: entry.runId,
      missionId,
      attemptId: typeof entry.attemptId === 'string' ? entry.attemptId : null,
      seq: entry.seq,
      kind: entry.kind,
      name: entry.name,
      status: entry.status,
      eventClass: classifyRecordedEvent(entry),
      occurredAt: entry.finishedAt ?? entry.startedAt ?? null,
      receiptHash: entry.hash,
      previousHash: entry.previousHash,
      chainIntegrity: 'verified',
      outcomeVerification: 'not_asserted',
      ...(entry.kind === 'tool' ? { subject: toolCallSubject(entry.name, entry.input ?? {}) } : {}),
      ...(diagnostic ? { diagnostic } : {}),
      ...(laboratory ? { laboratory } : {}),
      ...(telemetry ? { telemetry } : {})
    });
  });

  const outcome = composeMissionOutcomeVerification({
    receipts: matching, chainIntegrity: chainVerified ? 'verified' : 'failed', goal, executionStatus,
    missionId, projectId, planDigest, committedDelivery: matching.some(entry =>
      entry?.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(entry?.name)),
    resultDigest: findDeliveredResultDigest(matching)
  });
  return Object.freeze({
    schema: 'nyaninja/mission-replay-snapshot/v1',
    missionId,
    source: 'run-journal',
    chainIntegrity: 'verified',
    outcomeVerification: outcome.outcomeVerification,
    outcome,
    journalEntryCount: matching.length,
    returnedEntryCount: items.length,
    truncated: matching.length > items.length,
    headHash: journal.tip,
    items: Object.freeze(items)
  });
}

export { MAX_REPLAY_ITEMS };
