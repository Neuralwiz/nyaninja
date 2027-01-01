/**
 * Read-only Operator projection of mission journals in the current project.
 * Reuses RunJournal and the replay snapshot. It never returns raw payloads,
 * cookies, secrets or missions from another project.
 */
import { RunJournal } from '../core/journal.mjs';
import { createMissionReplaySnapshot } from '../core/mission-replay-projection.mjs';

const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_ITEMS = 40;
const MAX_RUNS = 8;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function finiteMetric(value) {
  return Number.isFinite(value) ? value : null;
}

function summarizeTelemetry(item) {
  const telemetry = item?.telemetry;
  if (!telemetry || typeof telemetry !== 'object') return null;
  return {
    model: typeof telemetry.model === 'string' ? telemetry.model.slice(0, 80) : null,
    inputTokens: Number.isSafeInteger(telemetry.inputTokens) ? telemetry.inputTokens : null,
    outputTokens: Number.isSafeInteger(telemetry.outputTokens) ? telemetry.outputTokens : null,
    cachedInputTokens: Number.isSafeInteger(telemetry.cachedInputTokens) ? telemetry.cachedInputTokens : null,
    reasoningTokens: finiteMetric(telemetry.reasoningTokens),
    latencyMs: finiteMetric(telemetry.latencyMs),
    inputBytes: finiteMetric(telemetry.inputBytes),
    cachedShare: finiteMetric(telemetry.cachedShare),
    prefixStableShare: finiteMetric(telemetry.prefixStableShare),
    prefixSharedChars: finiteMetric(telemetry.prefixSharedChars),
    costUsd: finiteMetric(telemetry.costUsd),
    costSource: typeof telemetry.costSource === 'string' ? telemetry.costSource.slice(0, 40) : null
  };
}

export async function readMissionDiagnostics({
  coordinator,
  projectId,
  currentMissionId = null,
  missionId = null,
  allowProjectHistory = true,
  offset = 0,
  limit = 20
} = {}) {
  if (!coordinator || typeof projectId !== 'string' || !projectId) fail('MISSION_DIAGNOSTICS_PROJECT_REQUIRED');
  if (typeof coordinator.getMission !== 'function' || typeof coordinator.listMissionEvents !== 'function' ||
      typeof coordinator.listJournalEntries !== 'function') {
    fail('MISSION_DIAGNOSTICS_UNAVAILABLE');
  }
  const targetId = missionId ?? currentMissionId;
  if (typeof targetId !== 'string' || !MISSION_ID.test(targetId)) fail('MISSION_DIAGNOSTICS_MISSION_ID_INVALID');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10_000) fail('MISSION_DIAGNOSTICS_OFFSET_INVALID');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_ITEMS) fail('MISSION_DIAGNOSTICS_LIMIT_INVALID');

  if (!allowProjectHistory && targetId !== currentMissionId) fail('MISSION_NOT_FOUND');
  const mission = await coordinator.getMission({ projectId, missionId: targetId });
  if (!mission || mission.projectId !== projectId || mission.missionId !== targetId) {
    fail('MISSION_NOT_FOUND');
  }
  const events = await coordinator.listMissionEvents({ projectId, missionId: targetId });
  if (!Array.isArray(events)) fail('MISSION_DIAGNOSTICS_EVENTS_INVALID');
  const starts = events.filter(event => event?.type === 'mission.agent_run_started');
  const validIds = starts.map(event => event.payload?.runId)
    .filter(runId => typeof runId === 'string' && RUN_ID.test(runId));
  const distinctIds = [...new Set(validIds)];
  const runIds = distinctIds.slice(-MAX_RUNS);
  let historyTruncated = distinctIds.length > MAX_RUNS || validIds.length !== starts.length;
  const latest = starts.at(-1);
  const latestId = latest?.payload?.runId;
  const completion = typeof latestId === 'string' && RUN_ID.test(latestId)
    ? events.slice(events.lastIndexOf(latest) + 1).reverse().find(event =>
      event?.type === 'mission.agent_run_completed' &&
      (event.payload?.runId === latestId || (starts.length === 1 && event.payload?.runId == null)))
    : null;
  const executionStatus = typeof completion?.payload?.status === 'string' ? completion.payload.status : null;
  const store = { list: prefix => coordinator.listJournalEntries({ prefix }) };
  const items = [];
  let journalEntryCount = 0;
  let chainIntegrity = runIds.length && validIds.length === starts.length ? 'verified' : 'not_run';
  for (const runId of runIds) {
    const journal = new RunJournal({ runId, store, projectId, missionId: targetId });
    await journal.hydrate();
    // A valid chain can still have been returned under the wrong storage key.
    for (const entry of journal.entries) {
      if (entry.runId !== runId || entry.projectId !== projectId || entry.missionId !== targetId ||
          (entry.input?.evidence?.missionId && entry.input?.missionId &&
            entry.input.evidence.missionId !== entry.input.missionId)) {
        fail('MISSION_DIAGNOSTICS_SCOPE_MISMATCH');
      }
    }
    const snapshot = await createMissionReplaySnapshot({
      journal, missionId: targetId, limit: 600,
      goal: typeof mission.goal === 'string' ? mission.goal : null,
      executionStatus
    });
    if (snapshot.chainIntegrity !== 'verified') chainIntegrity = 'failed';
    if (!snapshot.journalEntryCount && chainIntegrity !== 'failed') chainIntegrity = 'not_run';
    if (snapshot.journalEntryCount > snapshot.items.length) historyTruncated = true;
    journalEntryCount += snapshot.journalEntryCount;
    for (const item of snapshot.items) {
      const telemetry = summarizeTelemetry(item);
      items.push({
        runId: item.runId,
        seq: item.seq,
        kind: item.kind,
        name: item.name,
        status: item.status,
        occurredAt: item.occurredAt,
        receiptHash: item.receiptHash,
        chainIntegrity: item.chainIntegrity,
        ...(item.diagnostic ? { diagnostic: item.diagnostic } : {}),
        ...(telemetry ? { telemetry } : {})
      });
    }
  }
  const page = items.slice(offset, offset + limit);
  let rows = null;
  if (allowProjectHistory && typeof coordinator.listRecentMissions === 'function') {
    try {
      const recent = await coordinator.listRecentMissions({ projectId, limit: 12 });
      rows = Array.isArray(recent) ? recent : Array.isArray(recent?.missions) ? recent.missions : null;
    } catch {
      // The optional index is independent of the verified journal.
    }
  }
  const listed = (rows ?? [])
    .filter(row => row?.projectId === projectId && typeof row.missionId === 'string' && MISSION_ID.test(row.missionId))
    .slice(0, 12)
    .map(row => ({
      missionId: row.missionId,
      status: typeof row.status === 'string' ? row.status.slice(0, 40) : typeof row.state === 'string' ? row.state.slice(0, 40) : null,
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null
    }));
  return {
    schema: 'nyaninja/mission-read-diagnostics/v1',
    projectId,
    missionId: targetId,
    currentMission: targetId === currentMissionId,
    executionStatus,
    chainIntegrity,
    journalEntryCount,
    returnedEntryCount: page.length,
    offset,
    truncated: offset + page.length < items.length,
    historyTruncated,
    recentMissionsAvailable: rows !== null,
    missions: listed,
    items: page
  };
}

export function createMissionReadDiagnosticsTool({ coordinator, projectId, missionId, allowProjectHistory = false }) {
  return {
    name: 'mission_read_diagnostics',
    description: allowProjectHistory
      ? 'Read bounded diagnostics for the current mission or an earlier mission in this same project: tool names and status, error codes, timestamps, model token and cache counts, cost status, blocked steps, journal integrity and recent mission ids. Does not return raw payloads, cookies, secrets or another project. Use this before guessing paths or repeating a failed investigation.'
      : 'Read bounded journal diagnostics for the current mission only.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: {
      type: 'object',
      properties: {
        missionId: { type: 'string', minLength: 1, maxLength: 128 },
        offset: { type: 'integer', minimum: 0, maximum: 10000 },
        limit: { type: 'integer', minimum: 1, maximum: 40 }
      },
      additionalProperties: false
    },
    execute: async (input = {}) => readMissionDiagnostics({
      coordinator, projectId, allowProjectHistory, currentMissionId: missionId,
      missionId: input.missionId ?? missionId,
      offset: input.offset ?? 0,
      limit: input.limit ?? 20
    })
  };
}
