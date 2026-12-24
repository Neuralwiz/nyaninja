/**
 * Mission trajectory analysis over existing journal receipts.
 * Measures verified progress, not tool activity. It recommends a bounded
 * replan signal for the existing Operator and grants no authority.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

export const MISSION_TRAJECTORY_SCHEMA = 'nyaninja/mission-trajectory/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');

function readKey(entry) {
  if (entry?.kind !== 'tool') return null;
  const path = entry.output?.path ?? entry.input?.path ?? null;
  const hash = entry.output?.contentSha256 ?? entry.output?.sha256 ?? null;
  if (typeof path !== 'string') return null;
  return entry.name + ':' + path + ':' + (typeof hash === 'string' ? hash : '');
}

export function analyzeMissionTrajectory({ receipts = [], verificationStatus = 'not_run', claimedComplete = false } = {}) {
  const tools = (Array.isArray(receipts) ? receipts : []).filter(entry => entry?.kind === 'tool');
  const verified = (Array.isArray(receipts) ? receipts : []).filter(entry =>
    entry?.kind === 'verification' && (entry.status === 'passed' || entry.output?.status === 'passed'));
  const reads = new Map();
  let repeatedReads = 0;
  for (const entry of tools) {
    const key = readKey(entry);
    if (!key) continue;
    const count = (reads.get(key) ?? 0) + 1;
    reads.set(key, count);
    if (count > 1) repeatedReads += 1;
  }
  const names = tools.map(entry => entry.name);
  let oscillation = false;
  for (let index = 2; index < names.length; index++) {
    if (names[index] === names[index - 2] && names[index] !== names[index - 1]) oscillation = true;
  }
  const recent = tools.slice(-4);
  const noVerifiedProgress = verified.length === 0 && recent.length >= 3 &&
    recent.every(entry => classifyToolOutcome(entry) !== 'success' || readKey(entry));
  const contradictory = tools.some(entry => entry.output?.knowledgeState === 'source_contradicted' ||
    entry.output?.status === 'hash_conflict');
  const invalidCompletion = claimedComplete === true && verificationStatus !== 'passed';
  const findings = [];
  if (repeatedReads > 0) findings.push('repeated_reads');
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
    nextAction: invalidCompletion || findings.includes('stagnation') || oscillation ? 'change_strategy'
      : repeatedReads > 0 ? 'reuse_observations'
      : contradictory ? 'diagnose'
      : 'observe'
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
