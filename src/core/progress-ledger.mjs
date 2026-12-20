/**
 * Progress ledger: tells real progress from activity.
 *
 * A step that "succeeded" is not a step that moved the mission forward. Running the same
 * failing test again, re-reading the same page or getting the same error back is activity
 * with no information gain. The ledger fingerprints every tool receipt (the action and its
 * outcome, with volatile fields such as ids, timestamps and durations stripped) and classifies
 * each step against everything the run has already observed, using Omega's failure transitions:
 *
 *   RESOLVED    an action that failed before now succeeds
 *   SHIFTED     the same action fails in a different way (needs a new diagnosis, but it moved)
 *   PROGRESSED  new evidence: a successful outcome this run has not seen before
 *   STAGNATED   the same action failed the same way again, or nothing new was observed
 *   REGRESSED   an action that succeeded before now fails
 *
 * A step counts as progress only for a new outcome that RESOLVED, SHIFTED or PROGRESSED
 * something. Oscillating between familiar failures and successes earns no new credit. The state is
 * plain data so the agent checkpoint can carry it across a resume. Deterministic, no model calls.
 */
import {createHash} from 'node:crypto';

export const PROGRESS_TRANSITIONS = Object.freeze(['RESOLVED', 'SHIFTED', 'PROGRESSED', 'STAGNATED', 'REGRESSED']);
const PROGRESSING = new Set(['RESOLVED', 'SHIFTED', 'PROGRESSED']);
const VOLATILE_KEYS = new Set([
 'receipt', 'receiptId', 'executionId', 'idempotencyKey', 'requestId', 'runId', 'callId', 'toolCallId',
 'at', 'ts', 'time', 'timestamp', 'startedAt', 'finishedAt', 'completedAt', 'createdAt', 'updatedAt', 'fetchedAt', 'capturedAt',
 'durationMs', 'elapsedMs', 'latencyMs', 'tookMs', 'ms', 'leaseExpiresAt', 'expiresAt', 'nonce'
]);
const MAX_ACTIONS = 400;
const PROGRESS_LEDGER_SCHEMA = 'nyaninja/progress-ledger/v1';
const sha = value => createHash('sha256').update(value).digest('hex');

/** Canonical JSON encoding without lossy depth or collection truncation. */
function canonicalEvidence(value, strip = true) {
 const chunks = [];
 const active = new WeakSet();
 const stack = [{type: 'value', value}];
 while (stack.length) {
  const frame = stack.pop();
  if (frame.type === 'raw') { chunks.push(frame.value); continue; }
  if (frame.type === 'exit') { active.delete(frame.value); continue; }
  const current = frame.value;
  if (current === null || current === undefined) { chunks.push('null'); continue; }
  if (typeof current === 'string') {
   const normalized = current.length > 4000
    ? current.slice(0, 4000) + '#sha256:' + sha(current) + '#len:' + current.length
    : current;
   chunks.push(JSON.stringify(normalized));
   continue;
  }
  if (typeof current !== 'object') {
   const encoded = JSON.stringify(current);
   chunks.push(encoded === undefined ? 'null' : encoded);
   continue;
  }
  if (active.has(current)) { chunks.push(JSON.stringify('[circular]')); continue; }
  active.add(current);
  stack.push({type: 'exit', value: current});
  if (Array.isArray(current)) {
   stack.push({type: 'raw', value: ']'});
   for (let index = current.length - 1; index >= 0; index--) {
    stack.push({type: 'value', value: current[index]});
    if (index > 0) stack.push({type: 'raw', value: ','});
   }
   stack.push({type: 'raw', value: '['});
   continue;
  }
  const keys = Object.keys(current).sort().filter(key => !strip || !VOLATILE_KEYS.has(key));
  stack.push({type: 'raw', value: '}'});
  for (let index = keys.length - 1; index >= 0; index--) {
   const key = keys[index];
   stack.push({type: 'value', value: current[key]});
   stack.push({type: 'raw', value: ':'});
   stack.push({type: 'raw', value: JSON.stringify(key)});
   if (index > 0) stack.push({type: 'raw', value: ','});
  }
  stack.push({type: 'raw', value: '{'});
 }
 return chunks.join('');
}
const fingerprint = (value, strip = true) => { try { return sha(canonicalEvidence(value, strip)); } catch { return 'unserializable'; } };

export function progressActionFingerprint(name, input) {
 return sha(String(name || 'unknown') + ':' + fingerprint(input, false));
}

// Only collapse arguments for read adapters with source-bound results. This does
// not change dispatch, authorization, idempotency or the identity of a failed call.
function sourceObservation({name, input, output, projectId, contractDigest}) {
 if (!output || typeof output !== 'object') return null;
 const scope = {name, projectId, contractDigest};
 if (name === 'github_inspect_source' && output.commitSha) {
  const repository = output.repository ?? input?.repository;
  const path = output.path ?? input?.path;
  if (!repository) return null;
  const {commitSha, sha, startLine, endLine, content, files, matchingCount, complete, truncated} = output;
  if (path && typeof content === 'string') {
   return fingerprint({...scope, repository, commitSha, path, sha, startLine, endLine, content});
  }
  if (!path && Array.isArray(files)) {
   return fingerprint({...scope, repository, commitSha, prefix:input?.prefix ?? '', files, matchingCount, complete, truncated});
  }
 }
 if (name === 'workspace_read_file' || name === 'workspace_read_file_version') {
  const {path, version, sha256, offset, nextOffset, totalChars, content} = output;
  if (path && sha256 && Number.isSafeInteger(offset) && typeof content === 'string') {
   return fingerprint({...scope, path, version, sha256, offset, nextOffset, totalChars, content});
  }
 }
 if (name === 'workspace_search' && output.schema === 'nyaninja/project-workspace-search/v1') {
  return fingerprint({...scope, output});
 }
 return null;
}

/** A tool can report failure inside an ok receipt: a non-zero exit code, ok:false, a failed status. */
export function failureOf(receipt) {
 const output = receipt?.output;
 if (receipt.status !== 'ok') {
  const code = typeof output?.error === 'string' ? output.error : typeof output?.reason === 'string' ? output.reason : receipt.status;
  return String(code).slice(0, 100);
 }
 if (output === null && (receipt.name === 'workspace_read_file' || receipt.name === 'workspace_read_file_version')) return 'WORKSPACE_FILE_NOT_FOUND';
 if (!output || typeof output !== 'object') return null;
 if (Number.isSafeInteger(output.exitCode) && output.exitCode !== 0) return 'EXIT_' + output.exitCode + ':' + fingerprint(output);
 if (typeof output.status === 'string' && /^(blocked|invalid|unavailable|unknown|not_run|awaiting_approval|needs_human|cancelled|output_redacted)$/i.test(output.status)) return output.status.toUpperCase() + ':' + fingerprint(output);
 if (output.ok === false) return 'NOT_OK:' + fingerprint(output);
 if (typeof output.status === 'string' && /^(failed|failure|error|errored)$/i.test(output.status)) return 'FAILED:' + fingerprint(output);
 return null;
}

export function createProgressLedger(state = null) {
 // Checkpoint data is persisted across resumes and must never be trusted merely because it
 // has the right shape. A missing/unknown schema or malformed digest resets the ledger rather
 // than allowing stale or forged observations to suppress real progress.
 const compatibleState = state?.schema === PROGRESS_LEDGER_SCHEMA;
 const actionEntries = compatibleState && Array.isArray(state.actions) ? state.actions.slice(-MAX_ACTIONS) : [];
 const actions = new Map(actionEntries.filter(entry => Array.isArray(entry) && entry.length === 2 &&
  typeof entry[0] === 'string' && entry[0].length > 0 && entry[0].length <= 8192 &&
  entry[1] && typeof entry[1] === 'object' && !Array.isArray(entry[1]) &&
  typeof entry[1].outcome === 'string' && /^[a-f0-9]{64}$/.test(entry[1].outcome) &&
  (entry[1].failure === null || (typeof entry[1].failure === 'string' && entry[1].failure.length <= 100))));
 const outcomeEntries = compatibleState && Array.isArray(state.outcomes) ? state.outcomes.slice(-MAX_ACTIONS * 2) : [];
 const outcomes = new Set(outcomeEntries.filter(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)));
 return {
  /**
   * Classify one step from its tool receipts. Non-tool receipts (model, plan, notices) and
   * idempotent duplicates carry no new evidence about the world and are ignored.
   */
  observeStep(receipts) {
   const transitions = [];
   for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (receipt?.kind !== 'tool' || receipt.status === 'duplicate' || receipt.status === 'in_progress') continue;
    if (receipt.status === 'blocked' && receipt.output?.reason === 'MISSION_STRATEGY_FROZEN') continue;
    const name = String(receipt.name || 'unknown');
    // The call is what the agent chose to do: every argument matters. Only the result has noise.
    const actionKey = name + ':' + fingerprint(receipt.input, false);
    const failure = failureOf(receipt);
    const outcome = (failure ? null : sourceObservation(receipt)) ??
     sha(actionKey + '|' + (failure ?? 'ok:' + fingerprint(receipt.output)));
    const newEvidence = !outcomes.has(outcome);
    const before = actions.get(actionKey);
    let transition;
    if (before?.failure && !failure) transition = 'RESOLVED';
    else if (before && !before.failure && failure) transition = 'REGRESSED';
    else if (before?.failure && failure) transition = before.failure === failure ? 'STAGNATED' : 'SHIFTED';
    // A first attempt that fails is not progress; only a new successful observation is.
    else transition = failure || !newEvidence ? 'STAGNATED' : 'PROGRESSED';
    transitions.push({tool: name, transition, failure: failure ? failure.split(':')[0] : null,
     receiptId: typeof receipt.id === 'string' ? receipt.id : null, actionFingerprint: sha(actionKey),
     outcomeFingerprint: outcome, newEvidence, fingerprint: sha(actionKey + '|' + (failure ?? 'no-new-evidence')),
     repeated: before !== undefined});
    outcomes.add(outcome);
    actions.delete(actionKey); actions.set(actionKey, {outcome, failure});
    while (actions.size > MAX_ACTIONS) actions.delete(actions.keys().next().value);
   }
   while (outcomes.size > MAX_ACTIONS * 2) outcomes.delete(outcomes.values().next().value);
   const progressed = transitions.some(item => item.newEvidence && PROGRESSING.has(item.transition));
   const counts = Object.fromEntries(PROGRESS_TRANSITIONS.map(key => [key, transitions.filter(item => item.transition === key).length]).filter(([, n]) => n));
   return {progressed, transitions, counts};
  },
  /** Plain data for the agent checkpoint. */
  snapshot() {
   // Checkpoints are exported across trust boundaries; never leak mutable Map values.
   return {
    schema: PROGRESS_LEDGER_SCHEMA,
    actions: [...actions.entries()].map(([key, value]) => [key, {outcome: value.outcome, failure: value.failure}]),
    outcomes: [...outcomes]
   };
  }
 };
}

/** One line for the model: what repeated without effect, so the next step can change route. */
export function describeNoProgress(transitions) {
 const stuck = transitions.filter(item => item.transition === 'STAGNATED' || item.transition === 'REGRESSED');
 if (!stuck.length) return 'No tool produced a result this run has not already seen.';
 const parts = [...new Map(stuck.map(item => [item.tool + item.transition, item])).values()].slice(0, 4)
  .map(item => item.tool + (item.transition === 'REGRESSED' ? ' now fails where it worked before' : item.failure ? ' failed the same way again (' + item.failure + ')' : ' returned exactly what it returned before'));
 return 'Repeated without effect: ' + parts.join('; ') + '.';
}
