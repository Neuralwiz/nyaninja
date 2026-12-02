import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { runExperiment001 } from './experiment-001.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const EVALUATOR_CONTRACT = Object.freeze({
  schema: 'nyaninja/experiment-001-evaluator/v1',
  checks: ['exploit_blocked', 'holdout_beatable', 'deterministic_replay', 'counterexample_one_minimal'],
  promotionRequires: 'all_hard_checks_pass'
});

/**
 * Runs Experiment 001 and records its outcome through the shared evidence ledger.
 * The caller owns journal persistence and key custody; this helper does not create either.
 */
export async function runAndRecordExperiment001({ ledger, runId, projectId, missionId = null, seed = 17 } = {}) {
  if (!ledger || typeof ledger.append !== 'function') throw new Error('EXPERIMENT_EVIDENCE_LEDGER_REQUIRED');
  if (typeof runId !== 'string' || !runId.trim() || typeof projectId !== 'string' || !projectId.trim()) {
    throw new Error('EXPERIMENT_EVIDENCE_IDENTITY_REQUIRED');
  }
  const result = runExperiment001({ seed });
  const references = [
    { kind: 'baseline-trace', id: 'baseline-' + seed, digest: result.baseline.traceDigest },
    { kind: 'counterexample-action-sequence', id: 'counterexample-' + seed, digest: result.counterexample.actionDigest },
    ...result.candidates.flatMap(candidate => [
      { kind: 'candidate-exploit-trace', id: candidate.id + '-exploit-' + seed, digest: candidate.evidence.exploitTraceDigest },
      { kind: 'candidate-holdout-trace', id: candidate.id + '-holdout-' + seed, digest: candidate.evidence.holdoutTraceDigest }
    ])
  ];
  const evidence = await ledger.append({
    runId,
    projectId,
    missionId,
    kind: 'experiment',
    status: result.overall === 'passed' ? 'passed' : 'needs_human',
    subjectType: 'experiment',
    subjectId: result.experimentId,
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
