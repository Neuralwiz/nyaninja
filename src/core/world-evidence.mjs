import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { verifyWorldCohort } from './world-cohort.mjs';

const SCHEMA = 'nyaninja/world-evidence/v1';
const MAX_RECEIPTS = 24;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = code => { throw new Error(code); };
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

/**
 * Seal a bounded, read-only evidence envelope for one world in one Mission.
 *
 * This proves envelope integrity and task coverage, not verifier authenticity.
 * The caller must obtain each passed verification from the trusted Mission
 * verifier adapter before sealing. No result is promoted or executed here.
 */
export function sealWorldEvidence({
  compiledPlan, cohort, worldId, run, taskReceipts
} = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan) ||
      !verifyWorldCohort(cohort, { compiledPlan })) fail('WORLD_EVIDENCE_IDENTITY_INVALID');
  const world = cohort.worlds.find(item => item.id === worldId);
  if (!world) fail('WORLD_EVIDENCE_WORLD_UNKNOWN');
  if (!isRecord(run) || typeof run.runId !== 'string' || !run.runId.trim() || run.runId.length > 160 ||
      typeof run.attemptId !== 'string' || !run.attemptId.trim() || run.attemptId.length > 160 ||
      !Number.isSafeInteger(run.generation) || run.generation < 1) {
    fail('WORLD_EVIDENCE_RUN_FENCE_INVALID');
  }
  if (!Array.isArray(taskReceipts) || taskReceipts.length !== world.taskIds.length ||
      taskReceipts.length > MAX_RECEIPTS) fail('WORLD_EVIDENCE_TASK_COVERAGE_INVALID');

  const receipts = taskReceipts.map(receipt => {
    if (!isRecord(receipt) || typeof receipt.taskId !== 'string' ||
        !world.taskIds.includes(receipt.taskId) || receipt.status !== 'verified' ||
        !validDigest(receipt.resultDigest) || !isRecord(receipt.verification) ||
        receipt.verification.status !== 'passed' || receipt.verification.independent !== true ||
        receipt.verification.resultDigest !== receipt.resultDigest ||
        !validDigest(receipt.verification.snapshotDigest) ||
        typeof receipt.verification.verifierId !== 'string' ||
        !receipt.verification.verifierId.trim() || receipt.verification.verifierId.length > 160 ||
        !validDigest(receipt.verification.receiptDigest)) {
      fail('WORLD_EVIDENCE_TASK_RECEIPT_INVALID');
    }
    const verificationPayload = {
      taskId: receipt.taskId,
      resultDigest: receipt.resultDigest,
      snapshotDigest: receipt.verification.snapshotDigest,
      verifierId: receipt.verification.verifierId,
      status: 'passed',
      independent: true
    };
    if (sha(verificationPayload) !== receipt.verification.receiptDigest) {
      fail('WORLD_EVIDENCE_VERIFICATION_RECEIPT_DIGEST_INVALID');
    }
    return {
      taskId: receipt.taskId,
      resultDigest: receipt.resultDigest,
      verification: {
        status: 'passed',
        independent: true,
        snapshotDigest: receipt.verification.snapshotDigest,
        verifierId: receipt.verification.verifierId,
        receiptDigest: receipt.verification.receiptDigest
      }
    };
  }).sort((a, b) => a.taskId.localeCompare(b.taskId));

  if (new Set(receipts.map(item => item.taskId)).size !== receipts.length ||
      receipts.map(item => item.taskId).join('|') !== [...world.taskIds].sort().join('|')) {
    fail('WORLD_EVIDENCE_TASK_COVERAGE_INVALID');
  }

  const payload = {
    schema: SCHEMA,
    missionId: compiledPlan.missionId,
    projectId: compiledPlan.projectId,
    planDigest: compiledPlan.planDigest,
    cohortDigest: cohort.digest,
    worldId,
    strategyDigest: world.strategyDigest,
    run: { runId: run.runId, attemptId: run.attemptId, generation: run.generation },
    receipts,
    resultDigest: sha(receipts),
    boundary: {
      evidenceOnly: true,
      promotionPerformed: false,
      sharedWorkspaceChanged: false,
      policyRemainsSoleAuthority: true,
      unknownNeverPromotedToSuccess: true
    }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldEvidence(evidence, { compiledPlan, cohort } = {}) {
  if (!isRecord(evidence) || evidence.schema !== SCHEMA ||
      !verifyCompiledMissionPlan(compiledPlan) ||
      !verifyWorldCohort(cohort, { compiledPlan }) ||
      evidence.missionId !== compiledPlan.missionId ||
      evidence.projectId !== compiledPlan.projectId ||
      evidence.planDigest !== compiledPlan.planDigest ||
      evidence.cohortDigest !== cohort.digest ||
      evidence.boundary?.evidenceOnly !== true ||
      evidence.boundary?.promotionPerformed !== false ||
      evidence.boundary?.sharedWorkspaceChanged !== false ||
      evidence.boundary?.policyRemainsSoleAuthority !== true ||
      evidence.boundary?.unknownNeverPromotedToSuccess !== true ||
      !isRecord(evidence.run) || typeof evidence.run.runId !== 'string' || !evidence.run.runId.trim() ||
      typeof evidence.run.attemptId !== 'string' || !evidence.run.attemptId.trim() ||
      !Number.isSafeInteger(evidence.run.generation) || evidence.run.generation < 1 ||
      !Array.isArray(evidence.receipts)) return false;
  const world = cohort.worlds.find(item => item.id === evidence.worldId);
  if (!world || evidence.strategyDigest !== world.strategyDigest ||
      evidence.receipts.length !== world.taskIds.length ||
      evidence.receipts.some(receipt => {
        if (!isRecord(receipt) || typeof receipt.taskId !== 'string' || receipt.status !== undefined && receipt.status !== 'verified' ||
            receipt.verification?.status !== 'passed' || receipt.verification?.independent !== true ||
            receipt.verification?.resultDigest !== receipt.resultDigest || !validDigest(receipt.resultDigest) ||
            !validDigest(receipt.verification?.snapshotDigest) || !validDigest(receipt.verification?.receiptDigest) ||
            typeof receipt.verification?.verifierId !== 'string' || !receipt.verification.verifierId.trim()) return true;
        const verificationPayload = {
          taskId: receipt.taskId, resultDigest: receipt.resultDigest,
          snapshotDigest: receipt.verification.snapshotDigest,
          verifierId: receipt.verification.verifierId, status: 'passed', independent: true
        };
        return sha(verificationPayload) !== receipt.verification.receiptDigest;
      }) ||
      evidence.receipts.map(item => item.taskId).join('|') !== [...world.taskIds].sort().join('|') ||
      sha(evidence.receipts) !== evidence.resultDigest) return false;
  const { digest, ...payload } = evidence;
  return validDigest(digest) && sha(payload) === digest;
}
