import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { runExperiment001 } from './experiment-001.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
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
export async function runAndRecordExperiment001({ ledger, runId, projectId, missionId = null, seed = 17, sourceCommitSha = null, sourceDigest = null } = {}) {
  if (!ledger || typeof ledger.append !== 'function') throw new Error('EXPERIMENT_EVIDENCE_LEDGER_REQUIRED');
  if (typeof runId !== 'string' || !runId.trim() || typeof projectId !== 'string' || !projectId.trim()) {
    throw new Error('EXPERIMENT_EVIDENCE_IDENTITY_REQUIRED');
  }
  const result = runExperiment001({ seed, sourceCommitSha, sourceDigest });
  const references = [
    ...(result.exploitCapsule ? [{ kind: 'exploit-capsule', id: result.exploitCapsule.capsuleId, digest: result.exploitCapsule.capsuleSha256 }] : []),
    { kind: 'baseline-trace', id: 'baseline-' + seed, digest: result.baseline.traceDigest },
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
    sourceDigest: result.baseline.stateDigest,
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
  return Object.freeze({ result, evidence });
}
