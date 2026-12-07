import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { runExperiment001 } from './experiment-001.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40,64}$/i;
const EVALUATOR_CONTRACT = Object.freeze({
  schema: 'nyaninja/experiment-001-evaluator/v2',
  checks: ['exploit_blocked', 'holdout_beatable', 'adversarial_suite', 'deterministic_replay', 'counterexample_one_minimal', 'exploit_capsule_verified', 'promotion_verified', 'rollback_verified'],
  attackRoundsMax: 3,
  promotionRequires: 'all_hard_checks_pass',
  rollbackMustBeExecutedAndVerified: true
});

/**
 * Runs Experiment 001 and records its outcome through the shared evidence ledger.
 * The caller owns journal persistence and key custody; this helper does not create either.
 */
export async function runAndRecordExperiment001({ ledger, runId, projectId, missionId = null, seed = 17, sourceCommitSha = null, sourceDigest = null, appendMissionEvent = null } = {}) {
  if (!ledger || typeof ledger.append !== 'function') throw new Error('EXPERIMENT_EVIDENCE_LEDGER_REQUIRED');
  if (typeof runId !== 'string' || !runId.trim() || typeof projectId !== 'string' || !projectId.trim()) {
    throw new Error('EXPERIMENT_EVIDENCE_IDENTITY_REQUIRED');
  }
  if (missionId != null && (!COMMIT.test(sourceCommitSha ?? '') || !DIGEST.test(sourceDigest ?? '') ||
      typeof appendMissionEvent !== 'function')) {
    throw new Error('EXPERIMENT_MISSION_EVIDENCE_BRIDGE_REQUIRED');
  }
  const result = runExperiment001({ seed, sourceCommitSha, sourceDigest });
  const references = [
    ...(result.exploitCapsule ? [{ kind: 'exploit-capsule', id: result.exploitCapsule.capsuleId, digest: result.exploitCapsule.capsuleSha256 }] : []),
    { kind: 'baseline-trace', id: 'baseline-' + seed, digest: result.baseline.traceDigest },
    { kind: 'baseline-state', id: 'baseline-state-' + seed, digest: result.baseline.stateDigest },
    { kind: 'counterexample-action-sequence', id: 'counterexample-' + seed, digest: result.counterexample.actionDigest },
    ...result.candidates.flatMap(candidate => [
      { kind: 'candidate-exploit-trace', id: candidate.id + '-exploit-' + seed, digest: candidate.evidence.exploitTraceDigest },
      { kind: 'candidate-holdout-trace', id: candidate.id + '-holdout-' + seed, digest: candidate.evidence.holdoutTraceDigest },
      ...candidate.evidence.adversarialTraceDigests.map(trace => ({
        kind: 'candidate-adversarial-trace', id: candidate.id + '-' + trace.scenarioId, digest: trace.digest
      }))
    ]),
    ...(result.promotion.promotionReceipt ? [
      { kind: 'candidate-revision', id: result.promotion.candidateRevisionId, digest: result.promotion.candidateDigest },
      { kind: 'promotion-receipt', id: 'promote-' + seed, digest: result.promotion.promotionReceipt.receiptDigest },
      { kind: 'rollback-receipt', id: 'rollback-' + seed, digest: result.promotion.rollbackReceipt.receiptDigest }
    ] : [])
  ];
  const evidence = await ledger.append({
    runId,
    projectId,
    missionId,
    kind: 'experiment',
    status: result.overall === 'passed' ? 'passed' : 'needs_human',
    subjectType: 'experiment',
    subjectId: result.experimentId,
    evidenceId: missionId ? 'exp001-' + hash(projectId + ':' + missionId + ':' + runId).slice(0, 40) : undefined,
    sourceDigest: sourceDigest ?? result.baseline.stateDigest,
    artifactDigest: result.promotion.candidateDigest ?? null,
    evaluatorDigest: hash(canonicalJson(EVALUATOR_CONTRACT)),
    environmentDigest: hash(canonicalJson({
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      model: result.model.name,
      fidelity: result.model.fidelity
    })),
    references
  });
  let missionEvent = null;
  if (missionId != null) {
    const evidenceDigest = hash(canonicalJson(evidence.evidence));
    const experimentDigest = hash(canonicalJson(result));
    const appended = await appendMissionEvent({
      projectId, missionId, type: 'mission.reality_evidence_recorded',
      actor: { kind: 'system', id: 'reality-evidence-ledger' },
      correlationId: missionId, causationId: runId,
      idempotencyKey: 'reality-evidence:' + evidenceDigest,
      payload: {
        runId, evidenceId: evidence.evidence.evidenceId,
        evidenceDigest, experimentId: result.experimentId, experimentDigest,
        sourceCommitSha, sourceDigest,
        artifactDigest: evidence.evidence.digests.artifact ?? null,
        evaluatorDigest: evidence.evidence.digests.evaluator,
        status: evidence.evidence.status
      }
    });
    const event = appended?.event ?? appended;
    if (!Number.isSafeInteger(event?.seq) || typeof event?.eventId !== 'string') {
      throw new Error('EXPERIMENT_MISSION_EVIDENCE_APPEND_UNCONFIRMED');
    }
    missionEvent = Object.freeze({ eventId: event.eventId, seq: event.seq, evidenceId: evidence.evidence.evidenceId });
  }
  return Object.freeze({ result, evidence, missionEvent });
}
