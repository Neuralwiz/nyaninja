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
 *   SHIFTED     the same action fails in a different way; this is a changed failure, not verified progress
 *   PROGRESSED  new evidence: a successful outcome this run has not seen before
 *   STAGNATED   the same action failed the same way again, or nothing new was observed
 *   REGRESSED   an action that succeeded before now fails
 *   INSUFFICIENT_EVIDENCE  the receipt is unknown, partial or unbound
 *
 * A step counts as verified progress only if it RESOLVED or PROGRESSED something.
 * A changed fingerprint or a changed failure is not proof of progress. The state is
 * plain data so the agent checkpoint can carry it across a resume. Deterministic, no model calls.
 */
import {createHash} from 'node:crypto';
import {classifyToolOutcome} from './tool-outcome-classification.mjs';

export const PROGRESS_TRANSITIONS = Object.freeze(['RESOLVED', 'SHIFTED', 'PROGRESSED', 'STAGNATED', 'REGRESSED', 'INSUFFICIENT_EVIDENCE']);
const PROGRESSING = new Set(['RESOLVED', 'PROGRESSED']);
const VOLATILE_KEYS = new Set([
 'receipt', 'receiptId', 'executionId', 'idempotencyKey', 'requestId', 'runId', 'callId', 'toolCallId',
 'at', 'ts', 'time', 'timestamp', 'startedAt', 'finishedAt', 'completedAt', 'createdAt', 'updatedAt', 'fetchedAt', 'capturedAt',
 'durationMs', 'elapsedMs', 'latencyMs', 'tookMs', 'ms', 'leaseExpiresAt', 'expiresAt', 'nonce',
 'observedAt', 'seq'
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

/** A tool can report failure inside an ok receipt: a non-zero exit code, ok:false, a failed status. */
export function failureOf(receipt) {
 const output = receipt?.output;
 if (receipt.status !== 'ok') {
  const code = typeof output?.error === 'string' ? output.error : typeof output?.reason === 'string' ? output.reason : receipt.status;
  return String(code).slice(0, 100);
 }
 if (!output || typeof output !== 'object') return null;
 // Match Mission Intelligence's source-evidence recovery contract.
 if (['github_inspect_source','github_inspect_public_source'].includes(receipt.name) &&
     (output.sourceRead === false || output.status === 'incomplete')) {
  return 'SOURCE_EVIDENCE_INCOMPLETE';
 }
 // The workspace revision and command timings change on every attempted fix.
 // Compare diagnostics, not the synchronization envelope, for root checks.
 if (receipt.name === 'terminal_exec' && output.checkInputsDigest && Number.isSafeInteger(output.exitCode) && output.exitCode !== 0) {
  const clean = text => typeof text === 'string' ? text.replace(/(duration_ms:?\s+)\d+(?:\.\d+)?/g, '$1<time>') : null;
  return 'EXIT_' + output.exitCode + ':' + fingerprint({stdout:clean(output.stdout),stderr:clean(output.stderr),
   inputs:output.checkInputsDigest, complete:output.workspaceSync?.complete});
 }
 if (receipt.name === 'project_build' && output.status === 'commands_passed') {
  if (output.assetAudit?.status === 'failed' || output.browserStatus === 'failed') return 'BUILD_DELIVERY_FAILED';
  if (output.claimLedger && !['proven','not_applicable'].includes(output.claimLedger.verdict)) {
   return 'PLAYTEST_INCOMPLETE:' + fingerprint(output.claimLedger.claims?.map(row => [row?.id,row?.status,row?.reason]));
  }
  if (output.productReality && ['failed','partial'].includes(output.productReality.status)) {
   return 'PRODUCT_REALITY_INCOMPLETE:' + fingerprint({
     status: output.productReality.status,
     unproven: output.productReality.unproven ?? [],
     reasons: output.productReality.reasons ?? []
   });
  }
 }
 if (Number.isSafeInteger(output.exitCode) && output.exitCode !== 0) return 'EXIT_' + output.exitCode + ':' + fingerprint(output);
 if (typeof output.status === 'string' && /^(blocked|unknown|not_run|awaiting_approval|awaiting_input|needs_human|cancelled|output_redacted)$/i.test(output.status)) return output.status.toUpperCase() + ':' + fingerprint(output);
 if (['browser_act','browser_act_sequence','browser_snapshot','browser_tabs','browser_upload'].includes(receipt.name) && typeof output.status === 'string' && /^(no_effect|stale_ref|unexpected|incomplete|needs_approval)$/i.test(output.status)) return output.status.toUpperCase() + ':' + fingerprint({reason:output.reason??null});
 if (receipt.name === 'terminal_exec' && (output.success === false || output.workspaceSync?.complete === false))
  return 'TERMINAL_INCOMPLETE:' + fingerprint({ exit: output.exitCode, rejected: output.workspaceSync?.rejected });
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
 const evidence = new Set((compatibleState&&Array.isArray(state.evidence)?state.evidence.slice(-MAX_ACTIONS*2):[]).filter(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)));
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
    const classified = classifyToolOutcome(receipt);
    const failure = failureOf(receipt) ?? (classified === 'failure' || classified === 'blocked' || classified === 'partial' ? classified.toUpperCase() : null);
    const outcome = sha(actionKey + '|' + (failure ?? 'ok:' + fingerprint(receipt.output)));
    const before = actions.get(actionKey);
    // Only deduplicate observations with explicit source identity. Identical generic
    // acknowledgements from distinct writes are not interchangeable evidence.
    const source=receipt.output;
    const evidenceKey=!failure&&(name==='github_inspect_source'||name==='github_inspect_public_source')&&source&&typeof source==='object'&&typeof source.commitSha==='string'&&typeof (source.path??receipt.input?.path)==='string'&&typeof (source.repository??receipt.input?.repository)==='string'&&typeof source.content==='string'
      ? sha(canonicalEvidence({repository:source.repository??receipt.input?.repository,path:source.path??receipt.input?.path,commitSha:source.commitSha,startLine:source.startLine??null,endLine:source.endLine??null,content:source.content})) : null;
    const evidenceRepeated = evidenceKey !== null && evidence.has(evidenceKey);
    let transition;
    if (classified === 'unknown' && !failure) transition = 'INSUFFICIENT_EVIDENCE';
    else if (before?.failure && !failure && classified === 'success') transition = 'RESOLVED';
    else if (before && !before.failure && failure) transition = 'REGRESSED';
    else if (before?.failure && failure) transition = before.failure === failure || receipt.status === 'blocked' ? 'STAGNATED' : 'SHIFTED';
    // A first attempt that fails is not progress; only a new successful observation is.
    else transition = failure || classified !== 'success' || outcomes.has(outcome) || evidenceRepeated ? 'STAGNATED' : 'PROGRESSED';
    if(evidenceKey){evidence.delete(evidenceKey);evidence.add(evidenceKey);}
    transitions.push({tool: name, transition, failure: failure ? failure.split(':')[0] : null, receiptId: typeof receipt.id === 'string' ? receipt.id : null, actionFingerprint: sha(actionKey), fingerprint: sha(actionKey + '|' + (failure ?? 'no-new-evidence')), repeated: before !== undefined, evidenceRepeated});
    outcomes.add(outcome);
    actions.delete(actionKey); actions.set(actionKey, {outcome, failure});
    while (actions.size > MAX_ACTIONS) actions.delete(actions.keys().next().value);
   }
   while(evidence.size>MAX_ACTIONS*2)evidence.delete(evidence.values().next().value);
   while (outcomes.size > MAX_ACTIONS * 2) outcomes.delete(outcomes.values().next().value);
   const progressed = transitions.some(item => PROGRESSING.has(item.transition));
   const counts = Object.fromEntries(PROGRESS_TRANSITIONS.map(key => [key, transitions.filter(item => item.transition === key).length]).filter(([, n]) => n));
   return {progressed, transitions, counts};
  },
  /** Plain data for the agent checkpoint. */
  snapshot() {
   // Checkpoints are exported across trust boundaries; never leak mutable Map values.
   return {
    schema: PROGRESS_LEDGER_SCHEMA,
    actions: [...actions.entries()].map(([key, value]) => [key, {outcome: value.outcome, failure: value.failure}]),
    outcomes: [...outcomes], evidence:[...evidence]
   };
  }
 };
}

/** A step gained information when it resolved, progressed, shifted failure, or observed a new action. */
export function stepHasNewObservation(transitions) {
 return (Array.isArray(transitions) ? transitions : []).some(item =>
  item?.transition === 'PROGRESSED' ||
  item?.transition === 'RESOLVED' ||
  item?.transition === 'SHIFTED' ||
  (item?.repeated !== true && item?.evidenceRepeated !== true && item?.transition !== 'INSUFFICIENT_EVIDENCE')
 );
}

/** One line for the model: what repeated without effect, so the next step can change route. */
export function describeNoProgress(transitions) {
 const stuck = transitions.filter(item => item.transition === 'STAGNATED' || item.transition === 'REGRESSED');
 if (!stuck.length) return 'No tool produced a result this run has not already seen.';
 const parts = [...new Map(stuck.map(item => [item.tool + item.transition, item])).values()].slice(0, 4)
  .map(item => item.tool + (item.transition === 'REGRESSED' ? ' now fails where it worked before' : item.failure ? ' failed the same way again (' + item.failure + ')' : ' returned exactly what it returned before'));
 return 'Repeated without effect: ' + parts.join('; ') + '.';
}
