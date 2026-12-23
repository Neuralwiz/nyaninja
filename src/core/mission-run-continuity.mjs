/**
 * Revision-aware continuity across separate Mission-run journals.
 * Journals stay append-only and per run. Prior receipts are projected as
 * historical evidence only after their identity is namespaced. Validity is
 * decided later by the observation working set and hypothesis set against the
 * current revision and commit. This module is not a store, not permission
 * and not proof.
 */
import { RunJournal } from './journal.mjs';

const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_PRIOR_RUNS = 4;
const MAX_PRIOR_RECEIPTS = 80;

export function projectPriorMissionReceipts(runs, { currentRunId = null, limit = MAX_PRIOR_RECEIPTS } = {}) {
  const projected = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run.runId !== 'string' || !RUN_ID.test(run.runId) || run.runId === currentRunId) continue;
    for (const receipt of Array.isArray(run.receipts) ? run.receipts : []) {
      if (!receipt) continue;
      const verification = receipt.kind === 'verification' ||
        (receipt.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(receipt.name));
      if (receipt.kind !== 'tool' && !verification) continue;
      const localId = typeof receipt.id === 'string' && receipt.id ? receipt.id : 'r' + (receipt.seq ?? projected.length + 1);
      projected.push(Object.freeze({
        ...receipt,
        id: run.runId + ':' + localId,
        priorRunId: run.runId,
        historical: true
      }));
    }
  }
  const bound = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_PRIOR_RECEIPTS) : MAX_PRIOR_RECEIPTS;
  return Object.freeze(projected.slice(-bound));
}

export function continuityReceipts(priorReceipts, currentReceipts) {
  return [
    ...(Array.isArray(priorReceipts) ? priorReceipts : []),
    ...(Array.isArray(currentReceipts) ? currentReceipts : [])
  ];
}

export async function loadPriorMissionReceipts({
  coordinator,
  projectId,
  missionId,
  currentRunId = null
} = {}) {
  if (!coordinator || typeof coordinator.listMissionEvents !== 'function' ||
      typeof coordinator.listJournalEntries !== 'function' ||
      typeof projectId !== 'string' || typeof missionId !== 'string') {
    return Object.freeze([]);
  }
  let events;
  try { events = await coordinator.listMissionEvents({ projectId, missionId }); } catch {
    // Historical evidence is optional; a transient history failure must not prevent a fresh run.
    return Object.freeze([]);
  }
  const runIds = [...new Set((Array.isArray(events) ? events : [])
    .filter(event => event?.type === 'mission.agent_run_started')
    .map(event => event?.payload?.runId)
    .filter(runId => typeof runId === 'string' && RUN_ID.test(runId) && runId !== currentRunId))]
    .slice(-MAX_PRIOR_RUNS);
  const store = { list: prefix => coordinator.listJournalEntries({ prefix }) };
  const runs = [];
  for (const runId of runIds) {
    const journal = new RunJournal({ runId, store, projectId, missionId });
    try {
      await journal.hydrate();
      if (!await journal.verify()) continue;
      // A valid hash chain alone does not establish ownership of its contents.
      if (journal.entries.some(row => row.runId !== runId || row.projectId !== projectId || row.missionId !== missionId)) continue;
      runs.push({ runId, receipts: journal.entries });
    } catch {
      // A corrupt prior journal is omitted. It must not become current evidence.
    }
  }
  return projectPriorMissionReceipts(runs, { currentRunId });
}
