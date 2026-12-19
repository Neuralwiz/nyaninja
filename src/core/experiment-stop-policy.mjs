import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const EXPERIMENT_STOP_POLICY = 'nyaninja/experiment-stop-policy/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function validateReceipt(receipt, role, claimId, scopeDigest, subjectDigest) {
  if (!isRecord(receipt) || receipt.role !== role || receipt.status !== 'passed' ||
      receipt.claimId !== claimId || receipt.scopeDigest !== scopeDigest ||
      receipt.subjectDigest !== subjectDigest || !ID.test(receipt.runId ?? '') ||
      !ID.test(receipt.producerId ?? '') || !ID.test(receipt.trustDomain ?? '') ||
      !HASH.test(receipt.evidenceDigest ?? '')) return false;
  return true;
}

/**
 * Deterministic stop decision for a bounded experiment.
 *
 * Inputs must be populated by trusted execution/verifier adapters, never copied
 * directly from model prose. A proof stop requires two source-bound receipts
 * from distinct runs, producers and trust domains. Boundary/emergency signals
 * stop immediately even when proof is incomplete.
 */
export function decideExperimentStop(input) {
  if (!isRecord(input) || input.schema !== EXPERIMENT_STOP_POLICY ||
      !ID.test(input.missionId ?? '') || !ID.test(input.experimentId ?? '') ||
      !HASH.test(input.scopeDigest ?? '') || !HASH.test(input.subjectDigest ?? '') ||
      typeof input.boundaryViolation !== 'boolean' || typeof input.emergency !== 'boolean') {
    fail('EXPERIMENT_STOP_INPUT_INVALID');
  }

  let stop = false;
  let reason = 'proof_not_established';
  let evidence = [];

  if (input.emergency) {
    stop = true;
    reason = 'emergency_stop';
  } else if (input.boundaryViolation) {
    stop = true;
    reason = 'boundary_stop';
  } else {
    const proof = input.proof;
    const valid = isRecord(proof) &&
      ID.test(proof.claimId ?? '') &&
      validateReceipt(proof.reproduction, 'reproduction', proof.claimId, input.scopeDigest, input.subjectDigest) &&
      validateReceipt(proof.independentVerification, 'independent_verification', proof.claimId, input.scopeDigest, input.subjectDigest);

    if (valid) {
      const first = proof.reproduction;
      const second = proof.independentVerification;
      const independent = first.runId !== second.runId &&
        first.producerId !== second.producerId &&
        first.trustDomain !== second.trustDomain;
      if (independent) {
        stop = true;
        reason = 'proof_stop';
        evidence = [first.evidenceDigest, second.evidenceDigest];
      }
    }
  }

  const body = {
    schema: EXPERIMENT_STOP_POLICY,
    missionId: input.missionId,
    experimentId: input.experimentId,
    scopeDigest: input.scopeDigest,
    subjectDigest: input.subjectDigest,
    stop,
    reason,
    action: stop ? 'halt_experiment_and_revoke_run_permit' : 'continue_within_existing_budget',
    evidenceDigests: evidence
  };
  return Object.freeze({ ...body, decisionDigest: digest(body) });
}

/** Fail closed if a stop decision is missing, malformed or has been altered. */
function assertValidStopDecision(decision) {
  if (!isRecord(decision)) fail('EXPERIMENT_STOP_DECISION_REQUIRED');
  const { decisionDigest, ...body } = decision;
  const validReasons = new Set(['proof_not_established', 'proof_stop', 'boundary_stop', 'emergency_stop']);
  const expectedAction = body.stop === true
    ? 'halt_experiment_and_revoke_run_permit'
    : 'continue_within_existing_budget';
  const evidence = body.evidenceDigests;
  const evidenceValid = Array.isArray(evidence) && evidence.length <= 2 &&
    evidence.every(item => HASH.test(item)) &&
    (body.reason === 'proof_stop'
      ? evidence.length === 2 && evidence[0] !== evidence[1]
      : evidence.length === 0);
  if (!HASH.test(decisionDigest ?? '') || digest(body) !== decisionDigest ||
      body.schema !== EXPERIMENT_STOP_POLICY || typeof body.stop !== 'boolean' ||
      !validReasons.has(body.reason) || body.stop !== (body.reason !== 'proof_not_established') ||
      body.action !== expectedAction || !evidenceValid ||
      !ID.test(body.missionId ?? '') || !ID.test(body.experimentId ?? '') ||
      !HASH.test(body.scopeDigest ?? '') || !HASH.test(body.subjectDigest ?? '')) {
    fail('EXPERIMENT_STOP_DECISION_INVALID');
  }
  return body;
}

export function assertExperimentStopDecision(decision) {
  return Object.freeze({ ...assertValidStopDecision(decision) });
}

export function assertExperimentMayContinue(decision) {
  const body = assertValidStopDecision(decision);
  if (body.stop) fail('EXPERIMENT_ALREADY_STOPPED');
  return true;
}

/** Append the decision to the existing run journal; this does not create a new ledger. */
export async function appendExperimentStopDecision(journal, decision, {
  runId,
  missionId,
  experimentId
} = {}) {
  const decisionBody = assertValidStopDecision(decision);
  if (!journal || typeof journal.append !== 'function' ||
      typeof runId !== 'string' || !ID.test(runId) ||
      missionId !== decisionBody.missionId || experimentId !== decisionBody.experimentId ||
      journal.runId !== runId || (journal.missionId && journal.missionId !== missionId)) {
    fail('EXPERIMENT_STOP_JOURNAL_FENCE_MISMATCH');
  }
  return journal.append({
    kind: 'event',
    name: 'experiment.stop_decision',
    status: decision.stop ? 'failed' : 'not_run',
    input: { missionId, experimentId, runId, scopeDigest: decisionBody.scopeDigest },
    output: { decision: structuredClone(decision), decisionDigest: decision.decisionDigest }
  });
}
