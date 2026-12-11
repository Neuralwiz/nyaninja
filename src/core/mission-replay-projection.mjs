const MAX_REPLAY_ITEMS = 600;
const DIGEST = /^[a-f0-9]{64}$/;

function fail(code) {
  throw new Error(code);
}

function resolveMissionId(entry) {
  // A journal's top-level missionId is run scope; task and evidence records may
  // carry a narrower missionId and must win for cross-mission run histories.
  if (typeof entry?.input?.missionId === 'string' && entry.input.missionId) return entry.input.missionId;
  if (typeof entry?.input?.evidence?.missionId === 'string' && entry.input.evidence.missionId) {
    return entry.input.evidence.missionId;
  }
  if (typeof entry?.missionId === 'string' && entry.missionId) return entry.missionId;
  return null;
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
export async function createMissionReplaySnapshot({ journal, missionId, limit = MAX_REPLAY_ITEMS } = {}) {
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

  const matching = journal.entries.filter(entry => resolveMissionId(entry) === missionId);
  const selected = matching.slice(-limit);
  const items = selected.map(entry => {
    const validPreviousHash = entry.seq === 1
      ? entry.previousHash === 'GENESIS'
      : DIGEST.test(entry.previousHash ?? '');
    if (!DIGEST.test(entry.hash ?? '') || !validPreviousHash) {
      fail('MISSION_REPLAY_RECEIPT_HASH_INVALID');
    }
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
      outcomeVerification: 'not_asserted'
    });
  });

  return Object.freeze({
    schema: 'nyaninja/mission-replay-snapshot/v1',
    missionId,
    source: 'run-journal',
    chainIntegrity: 'verified',
    outcomeVerification: 'not_asserted',
    journalEntryCount: matching.length,
    returnedEntryCount: items.length,
    truncated: matching.length > items.length,
    headHash: journal.tip,
    items: Object.freeze(items)
  });
}

export { MAX_REPLAY_ITEMS };
