/**
 * Revision-aware continuity across separate Mission-run journals.
 * Journals stay append-only and per run. Prior receipts are projected as
 * historical evidence only after their identity is namespaced. Validity is
 * decided later by the observation working set and hypothesis set against the
 * current revision and commit. This module is not a store, not permission
 * and not proof.
 */
import { RunJournal } from './journal.mjs';
import { latestIndependentVerification } from './mission-outcome-verification.mjs';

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
      const pulse = receipt.kind === 'cognition' && receipt.name === 'intelligence.pulse';
      if (receipt.kind !== 'tool' && !verification && !pulse) continue;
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

/**
 * Load every prior-run capability synthesis charge for one Mission.
 * The bounded evidence window is not an accounting ledger: a later tool receipt
 * must not erase an earlier acquisition charge, and another Mission's journal
 * must not spend this Mission's allowance.
 */
export async function loadMissionCapabilityChargeReceipts({
  coordinator,
  projectId,
  missionId,
  currentRunId = null
} = {}) {
  if (!coordinator || typeof coordinator.listMissionEvents !== 'function' ||
      typeof coordinator.listJournalEntries !== 'function' ||
      typeof projectId !== 'string' || typeof missionId !== 'string') {
    return Object.freeze({ status: 'unavailable', receipts: Object.freeze([]) });
  }
  let events;
  try { events = await coordinator.listMissionEvents({ projectId, missionId }); } catch {
    return Object.freeze({ status: 'unavailable', receipts: Object.freeze([]) });
  }
  const runIds = [...new Set((Array.isArray(events) ? events : [])
    .filter(event => event?.type === 'mission.agent_run_started')
    .map(event => event?.payload?.runId)
    .filter(runId => typeof runId === 'string' && RUN_ID.test(runId) && runId !== currentRunId))];
  const store = { list: prefix => coordinator.listJournalEntries({ prefix }) };
  const receipts = [];
  for (const runId of runIds) {
    const journal = new RunJournal({ runId, store, projectId, missionId });
    try {
      await journal.hydrate();
      if (!await journal.verify()) {
        return Object.freeze({ status: 'unavailable', receipts: Object.freeze([]) });
      }
      if (journal.entries.some(row => row.runId !== runId || row.projectId !== projectId || row.missionId !== missionId)) {
        return Object.freeze({ status: 'unavailable', receipts: Object.freeze([]) });
      }
      for (const receipt of journal.entries) {
        if (receipt?.name === 'capability.acquisition' && receipt.status === 'completed' &&
            Number.isSafeInteger(receipt.output?.costUnits) && receipt.output.costUnits > 0) {
          receipts.push(receipt);
        }
      }
    } catch {
      return Object.freeze({ status: 'unavailable', receipts: Object.freeze([]) });
    }
  }
  return Object.freeze({ status: 'loaded', receipts: Object.freeze(receipts) });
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

/**
 * Load every receipt of one named tool across all runs of one Mission.
 * Authorization decisions use this instead of the bounded continuity window:
 * any unreadable or foreign journal makes the whole history unavailable.
 */
export async function loadMissionToolReceipts({
  coordinator, projectId, missionId, toolName, currentJournal = null
} = {}) {
  const unavailable = Object.freeze({ status: 'unavailable', receipts: Object.freeze([]) });
  if (!coordinator || typeof coordinator.listMissionEvents !== 'function' ||
      typeof coordinator.listJournalEntries !== 'function' ||
      typeof projectId !== 'string' || typeof missionId !== 'string' || typeof toolName !== 'string') {
    return unavailable;
  }
  let events;
  try { events = await coordinator.listMissionEvents({ projectId, missionId }); } catch { return unavailable; }
  if (!Array.isArray(events)) return unavailable;
  const currentRunId = currentJournal?.runId ?? null;
  const runIds = [...new Set(events
    .filter(event => event?.type === 'mission.agent_run_started')
    .map(event => event?.payload?.runId)
    .filter(runId => typeof runId === 'string' && RUN_ID.test(runId) && runId !== currentRunId))];
  const store = { list: prefix => coordinator.listJournalEntries({ prefix }) };
  const receipts = [];
  const collect = async (journal, runId) => {
    if (!await journal.verify()) return false;
    if (journal.entries.some(row => row.runId !== runId || row.projectId !== projectId || row.missionId !== missionId)) return false;
    for (const row of journal.entries) {
      if (row.kind === 'tool' && row.name === toolName) receipts.push(row);
    }
    return true;
  };
  try {
    for (const runId of runIds) {
      const journal = new RunJournal({ runId, store, projectId, missionId });
      await journal.hydrate();
      if (!await collect(journal, runId)) return unavailable;
    }
    if (currentJournal && !await collect(currentJournal, currentRunId)) return unavailable;
  } catch {
    return unavailable;
  }
  return Object.freeze({ status: 'loaded', receipts: Object.freeze(receipts) });
}

const RESULT_DIGEST = /^[a-f0-9]{64}$/;
const RECEIPT_HASH = /^[a-f0-9]{64}$/;

function verifiedLessonBinding(lesson) {
  const metadata = lesson?.metadata ?? lesson;
  if (metadata?.schema !== 'nyaninja/verified-experience-memory/v1') return null;
  if (metadata.verificationStatus !== 'passed' || metadata.independentVerifier !== true) return null;
  if (!RESULT_DIGEST.test(metadata.resultDigest ?? '')) return null;
  const runId = metadata.sourceReceipt?.runId;
  const receiptId = metadata.sourceReceipt?.receiptId;
  const receiptHash = metadata.sourceReceipt?.receiptHash;
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) return null;
  if (typeof receiptId !== 'string' || !/^r[1-9][0-9]*$/.test(receiptId)) return null;
  if (!RECEIPT_HASH.test(receiptHash ?? '')) return null;
  return { runId, receiptId, receiptHash, resultDigest: metadata.resultDigest };
}

/**
 * Admit tool receipts from independently verified experience journals.
 * A lesson conclusion alone is not evidence. The source run must still hash-verify,
 * belong to this project, contain the bound consolidation receipt, and still show
 * the same passed independent verification digest.
 */
export async function loadVerifiedExperienceReceipts({
  coordinator,
  projectId,
  currentRunId = null,
  lessons = []
} = {}) {
  if (!coordinator || typeof coordinator.listJournalEntries !== 'function' || typeof projectId !== 'string') {
    return Object.freeze([]);
  }
  const store = { list: prefix => coordinator.listJournalEntries({ prefix }) };
  const runs = [];
  const seen = new Set();
  for (const lesson of (Array.isArray(lessons) ? lessons : []).slice(0, 3)) {
    const binding = verifiedLessonBinding(lesson);
    if (!binding || binding.runId === currentRunId || seen.has(binding.runId)) continue;
    seen.add(binding.runId);
    const journal = new RunJournal({ runId: binding.runId, store, projectId });
    try {
      await journal.hydrate();
      if (!await journal.verify() || !journal.entries.length) continue;
      if (journal.entries.some(row => row.runId !== binding.runId || row.projectId !== projectId)) continue;
      const source = journal.entries.find(row => row.id === binding.receiptId && row.hash === binding.receiptHash);
      if (!source) continue;
      const verification = latestIndependentVerification(journal.entries);
      if (verification.status !== 'passed' || verification.resultDigest !== binding.resultDigest) continue;
      runs.push({ runId: binding.runId, receipts: journal.entries });
    } catch {
      // A missing or corrupt experience journal is omitted. The lesson text stays historical only.
    }
  }
  return Object.freeze(projectPriorMissionReceipts(runs, { currentRunId }).map(row => Object.freeze({
    ...row,
    verifiedExperience: true
  })));
}

export function mergeHistoricalReceipts(...groups) {
  const merged = [];
  const seen = new Set();
  for (const group of groups) {
    for (const row of Array.isArray(group) ? group : []) {
      if (!row || typeof row.id !== 'string' || seen.has(row.id)) continue;
      seen.add(row.id);
      merged.push(row);
    }
  }
  return Object.freeze(merged.slice(-80));
}
