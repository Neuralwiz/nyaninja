import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const PROTOCOL_FIELDS = Object.freeze(['snapshotDigest', 'fixtureDigest', 'policyDigest', 'toolchainDigest', 'budgetDigest']);
const OUTCOME_FIELDS = Object.freeze(['quality', 'safetyViolations', 'regressions', 'costUnits']);

function validateTrial(trial, label) {
  if (!isRecord(trial) || typeof trial.trialId !== 'string' || !trial.trialId.trim() ||
      !isDigest(trial.strategyDigest) || !isRecord(trial.protocol) || !isRecord(trial.outcome) ||
      !Array.isArray(trial.evidence) || trial.evidence.length < 1 || trial.evidence.length > 64) {
    fail('MISSION_TWIN_TRIAL_INVALID:' + label);
  }
  for (const field of PROTOCOL_FIELDS) {
    if (!isDigest(trial.protocol[field])) fail('MISSION_TWIN_PROTOCOL_INVALID:' + label + ':' + field);
  }
  const { quality, safetyViolations, regressions, costUnits } = trial.outcome;
  if (!Number.isFinite(quality) || quality < 0 || quality > 100 ||
      !Number.isSafeInteger(safetyViolations) || safetyViolations < 0 ||
      !Number.isSafeInteger(regressions) || regressions < 0 ||
      !Number.isFinite(costUnits) || costUnits < 0) {
    fail('MISSION_TWIN_OUTCOME_INVALID:' + label);
  }
  let observed = 0;
  for (const item of trial.evidence) {
    if (!isRecord(item) || !['observed', 'inferred', 'synthetic'].includes(item.kind) ||
        typeof item.sourceId !== 'string' || !item.sourceId.trim() || !isDigest(item.digest)) {
      fail('MISSION_TWIN_EVIDENCE_INVALID:' + label);
    }
    if (item.kind === 'synthetic') fail('MISSION_TWIN_SYNTHETIC_EVIDENCE_FORBIDDEN:' + label);
    if (item.kind === 'observed') observed++;
  }
  if (observed === 0) fail('MISSION_TWIN_OBSERVED_EVIDENCE_REQUIRED:' + label);
  const resultDigest = hash(trial.outcome);
  if (trial.resultDigest !== resultDigest) fail('MISSION_TWIN_RESULT_DIGEST_MISMATCH:' + label);
  return { ...trial, resultDigest };
}

function assertPairedProtocol(baseline, candidate, label) {
  for (const field of PROTOCOL_FIELDS) {
    if (baseline.protocol[field] !== candidate.protocol[field]) {
      fail('MISSION_TWIN_UNPAIRED_PROTOCOL:' + label + ':' + field);
    }
  }
  if (baseline.strategyDigest === candidate.strategyDigest) {
    fail('MISSION_TWIN_STRATEGY_NOT_CHANGED:' + label);
  }
}

async function verify(trial, verifier, label) {
  let receipt;
  try {
    receipt = await verifier({
      trialId: trial.trialId,
      strategyDigest: trial.strategyDigest,
      protocol: structuredClone(trial.protocol),
      outcome: structuredClone(trial.outcome),
      resultDigest: trial.resultDigest,
      evidence: structuredClone(trial.evidence)
    });
  } catch {
    fail('MISSION_TWIN_INDEPENDENT_VERIFICATION_FAILED:' + label);
  }
  if (receipt?.verified !== true || receipt?.independent !== true ||
      receipt?.status !== 'passed' || receipt?.resultDigest !== trial.resultDigest ||
      receipt?.snapshotDigest !== trial.protocol.snapshotDigest ||
      typeof receipt?.verifierId !== 'string' || !receipt.verifierId.trim()) {
    fail('MISSION_TWIN_INDEPENDENT_VERIFICATION_FAILED:' + label);
  }
  return Object.freeze({
    verifierId: receipt.verifierId,
    resultDigest: trial.resultDigest,
    snapshotDigest: trial.protocol.snapshotDigest,
    status: 'passed'
  });
}

function compareOutcomes(baseline, candidate, minQualityGain) {
  const b = baseline.outcome, c = candidate.outcome;
  const candidateDominates = c.quality >= b.quality + minQualityGain &&
    c.safetyViolations <= b.safetyViolations &&
    c.regressions <= b.regressions && c.costUnits <= b.costUnits;
  const baselineDominates = b.quality >= c.quality + minQualityGain &&
    b.safetyViolations <= c.safetyViolations &&
    b.regressions <= c.regressions && b.costUnits <= c.costUnits;
  if (candidateDominates) return 'candidate_dominates';
  if (baselineDominates) return 'baseline_dominates';
  const equal = OUTCOME_FIELDS.every(field => b[field] === c[field]);
  return equal ? 'equivalent' : 'tradeoff';
}

/**
 * Compare two strategies using paired, immutable trials.
 *
 * Development and holdout each contain a baseline/candidate pair executed
 * against the same snapshot and protocol. The holdout must be a distinct
 * fixture and snapshot cohort. This function evaluates evidence only: it does
 * not execute tools, mutate a Mission, promote a pattern, or change policy.
 */
export async function evaluateMissionTwin({
  development, holdout, verifyTrial, minQualityGain = 1
} = {}) {
  if (typeof verifyTrial !== 'function') fail('MISSION_TWIN_VERIFIER_REQUIRED');
  if (!Number.isFinite(minQualityGain) || minQualityGain <= 0 || minQualityGain > 25) {
    fail('MISSION_TWIN_POLICY_INVALID');
  }
  if (!isRecord(development) || !isRecord(holdout)) fail('MISSION_TWIN_PAIRED_TRIALS_REQUIRED');

  const devBaseline = validateTrial(development.baseline, 'development.baseline');
  const devCandidate = validateTrial(development.candidate, 'development.candidate');
  const holdBaseline = validateTrial(holdout.baseline, 'holdout.baseline');
  const holdCandidate = validateTrial(holdout.candidate, 'holdout.candidate');
  assertPairedProtocol(devBaseline, devCandidate, 'development');
  assertPairedProtocol(holdBaseline, holdCandidate, 'holdout');
  if (new Set([devBaseline.trialId, devCandidate.trialId, holdBaseline.trialId, holdCandidate.trialId]).size !== 4) {
    fail('MISSION_TWIN_TRIAL_ID_REUSED');
  }

  if (devBaseline.protocol.snapshotDigest === holdBaseline.protocol.snapshotDigest ||
      devBaseline.protocol.fixtureDigest === holdBaseline.protocol.fixtureDigest) {
    fail('MISSION_TWIN_HOLDOUT_NOT_INDEPENDENT');
  }
  for (const field of ['policyDigest', 'toolchainDigest', 'budgetDigest']) {
    if (devBaseline.protocol[field] !== holdBaseline.protocol[field]) {
      fail('MISSION_TWIN_CROSS_COHORT_PROTOCOL_MISMATCH:' + field);
    }
  }
  if (devBaseline.strategyDigest !== holdBaseline.strategyDigest ||
      devCandidate.strategyDigest !== holdCandidate.strategyDigest) {
    fail('MISSION_TWIN_STRATEGY_IDENTITY_MISMATCH');
  }

  const checks = await Promise.all([
    verify(devBaseline, verifyTrial, 'development.baseline'),
    verify(devCandidate, verifyTrial, 'development.candidate'),
    verify(holdBaseline, verifyTrial, 'holdout.baseline'),
    verify(holdCandidate, verifyTrial, 'holdout.candidate')
  ]);
  const developmentResult = compareOutcomes(devBaseline, devCandidate, minQualityGain);
  const holdoutResult = compareOutcomes(holdBaseline, holdCandidate, minQualityGain);
  const eligible = developmentResult === 'candidate_dominates' && holdoutResult === 'candidate_dominates';

  return Object.freeze({
    schema: 'nyaninja/mission-twin/v1',
    status: eligible ? 'candidate_supported_on_holdout' :
      (developmentResult === 'candidate_dominates' ? 'holdout_not_confirmed' : 'not_supported'),
    decision: eligible ? 'candidate_eligible_for_pattern_learning' : 'no_learning_promotion',
    promotionPerformed: false,
    policyChanged: false,
    minQualityGain,
    comparisons: Object.freeze({
      development: developmentResult,
      holdout: holdoutResult
    }),
    trials: Object.freeze({
      development: Object.freeze({
        baseline: devBaseline.trialId,
        candidate: devCandidate.trialId,
        snapshotDigest: devBaseline.protocol.snapshotDigest,
        fixtureDigest: devBaseline.protocol.fixtureDigest
      }),
      holdout: Object.freeze({
        baseline: holdBaseline.trialId,
        candidate: holdCandidate.trialId,
        snapshotDigest: holdBaseline.protocol.snapshotDigest,
        fixtureDigest: holdBaseline.protocol.fixtureDigest
      })
    }),
    verifications: Object.freeze(checks)
  });
}

export const missionTwinDigest = hash;
