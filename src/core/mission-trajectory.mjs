/**
 * Mission trajectory analysis over existing journal receipts.
 * Measures verified progress, not tool activity. It recommends a bounded
 * replan signal for the existing Operator and grants no authority.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { createProgressLedger } from './progress-ledger.mjs';
import { receiptWorkspaceRevision, receiptRepository, receiptCommitSha, receiptEnvironmentDigest } from './receipt-applicability.mjs';

function verificationApplies(entry, { workspaceRevision = null, currentSubgoal = null } = {}) {
  if (workspaceRevision != null) {
    const recorded = receiptWorkspaceRevision(entry);
    if (recorded == null || recorded !== workspaceRevision) return false;
  }
  if (typeof currentSubgoal === 'string' && currentSubgoal) {
    const bound = entry?.subgoal ?? entry?.output?.subgoal ?? entry?.input?.subgoal ?? entry?.output?.taskId ?? null;
    if (typeof bound === 'string' && bound && bound !== currentSubgoal) return false;
  }
  return true;
}
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

export const MISSION_TRAJECTORY_SCHEMA = 'nyaninja/mission-trajectory/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');

const READ_TOOLS = new Set([
  'workspace_read_file', 'mission_workspace_read', 'workspace_search',
  'github_inspect_public_source', 'github_inspect_source', 'mission_repository_observe'
]);
const PROGRESS = new Set(['PROGRESSED', 'RESOLVED']);

export function analyzeMissionTrajectory({
  receipts = [], verificationStatus = 'not_run', claimedComplete = false,
  workspaceRevision = null, currentSubgoal = null
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const tools = rows.filter(entry => entry?.kind === 'tool' && !['duplicate', 'in_progress'].includes(entry.status));
  const verified = rows.filter(entry =>
    entry?.kind === 'verification' && (entry.status === 'passed' || entry.output?.status === 'passed') &&
    verificationApplies(entry, { workspaceRevision, currentSubgoal }));
  let ledger = createProgressLedger();
  let episode = [];
  let repeatedReads = 0;
  let scope = null;
  let contradictory = false;
  for (const entry of rows) {
    if (entry?.kind === 'verification' && (entry.status === 'passed' || entry.output?.status === 'passed')) {
      if (!verificationApplies(entry, { workspaceRevision, currentSubgoal })) continue;
      episode = [];
      contradictory = false;
      continue;
    }
    if (entry?.kind !== 'tool' || ['duplicate', 'in_progress'].includes(entry.status)) continue;
    // The same arguments after a checkout or workspace change are a new
    // experiment, not evidence that the earlier strategy is stuck.
    const identity = [
      receiptWorkspaceRevision(entry), receiptRepository(entry), receiptCommitSha(entry), receiptEnvironmentDigest(entry)
    ];
    if (identity.some(value => value != null)) {
      if (scope && identity.some((value, index) => value != null && scope[index] != null && value !== scope[index])) {
        ledger = createProgressLedger();
        episode = [];
        contradictory = false;
      }
      scope = identity.map((value, index) => value ?? scope?.[index] ?? null);
    }
    const result = ledger.observeStep([entry]).transitions[0];
    if (!result) continue;
    const outcome = classifyToolOutcome(entry);
    const repeatedRead = READ_TOOLS.has(entry.name) && outcome === 'success' && result.transition === 'STAGNATED';
    if (repeatedRead) repeatedReads += 1;
    const conflict = entry.output?.knowledgeState === 'source_contradicted' || entry.output?.status === 'hash_conflict';
    if (PROGRESS.has(result.transition) && !conflict) {
      episode = [];
      contradictory = false;
    } else {
      episode.push({ ...result, outcome, repeatedRead });
      if (episode.length > 8) episode.shift();
      if (conflict) contradictory = true;
    }
  }
  const recent = episode.slice(-4);
  const last = recent.at(-1);
  // A → B → A is often a healthy inspect/edit/inspect sequence. Only a
  // repeated alternating action (same arguments), without new evidence, is a loop.
  const oscillation = recent.length === 4 &&
    recent.every(item => ['success', 'failure', 'partial'].includes(item.outcome)) &&
    recent[0].actionFingerprint === recent[2].actionFingerprint &&
    recent[1].actionFingerprint === recent[3].actionFingerprint &&
    recent[0].actionFingerprint !== recent[1].actionFingerprint;
  const identicalFailureRepeat = recent.length >= 2 &&
    recent.at(-1)?.outcome === 'failure' && recent.at(-2)?.outcome === 'failure' &&
    recent.at(-1)?.actionFingerprint === recent.at(-2)?.actionFingerprint;
  const repeatedWithoutNewObservation = recent.length >= 3 && recent.slice(-3).every(item =>
    item.repeated === true && ['success', 'failure', 'partial'].includes(item.outcome));
  const noVerifiedProgress = identicalFailureRepeat || repeatedWithoutNewObservation || oscillation;
  const invalidCompletion = claimedComplete === true && verificationStatus !== 'passed';
  const findings = [];
  if (last?.repeatedRead) findings.push('repeated_reads');
  if (oscillation) findings.push('strategy_oscillation');
  if (noVerifiedProgress) findings.push('stagnation');
  if (contradictory) findings.push('contradictory_observations');
  if (invalidCompletion) findings.push('invalid_completion');
  const body = {
    schema: MISSION_TRAJECTORY_SCHEMA,
    toolActivity: tools.length,
    verifiedProgress: verified.length,
    repeatedReads,
    oscillation,
    stagnation: noVerifiedProgress,
    contradictory,
    invalidCompletion,
    findings,
    nextAction: invalidCompletion ? 'change_strategy'
      : contradictory ? 'diagnose'
      : noVerifiedProgress || oscillation ? 'change_strategy'
      : last?.repeatedRead ? 'reuse_observations' : 'observe'
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

export function formatMissionTrajectory(trajectory) {
  if (!trajectory || trajectory.schema !== MISSION_TRAJECTORY_SCHEMA) return null;
  return 'MISSION TRAJECTORY (verified progress, not tool activity): verified ' + trajectory.verifiedProgress +
    ', tool receipts ' + trajectory.toolActivity +
    (trajectory.findings.length ? '. Findings: ' + trajectory.findings.join(', ') + '.' : '. No trajectory defect detected.') +
    ' Recommended next action: ' + trajectory.nextAction + '. This grants no authority.';
}
