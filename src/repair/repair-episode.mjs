import { canonicalJson, sha256, verifyChangeCapsule } from './change-capsule.mjs';

export const REPAIR_EPISODE_SCHEMA = 'nyaninja/repair-episode/v1';

function digestPatch(candidate) {
  if (!Array.isArray(candidate?.patch) || candidate.patch.length === 0) return null;
  return sha256(canonicalJson(candidate.patch));
}

/**
 * Compact, rebuildable projection of one repair attempt. It deliberately omits
 * source contents, prompts, and raw logs; the capsule/evidence digests remain
 * the authoritative links to those artifacts.
 */
export function createRepairEpisode({
  capsule,
  candidates = [],
  selection = null,
  patternLearning = null,
  strategyContext = null,
  createdAt = new Date().toISOString()
} = {}) {
  if (!verifyChangeCapsule(capsule)) throw new Error('REPAIR_EPISODE_CAPSULE_INVALID');
  if (!Array.isArray(candidates)) throw new Error('REPAIR_EPISODE_CANDIDATES_INVALID');

  const rankingById = new Map((selection?.ranking ?? []).map(item => [item.candidateId, item]));
  const episode = {
    schema: REPAIR_EPISODE_SCHEMA,
    episodeId: 'repair_' + capsule.runId,
    runId: capsule.runId,
    createdAt,
    baselineDigest: capsule.baseline.sourceSha256,
    evaluator: {
      id: capsule.evaluator.id,
      sha256: capsule.evaluator.sha256
    },
    capsuleSha256: capsule.capsuleSha256,
    baselineDiagnostic: structuredClone(capsule.environment?.baselineDiagnostic ?? { status: 'not_run' }),
    diagnosticExecution: capsule.environment?.diagnosticExecution ? {
      schema: capsule.environment.diagnosticExecution.schema ?? null,
      status: capsule.environment.diagnosticExecution.status ?? 'unknown',
      kind: capsule.environment.diagnosticExecution.kind ?? null,
      hypothesisId: capsule.environment.diagnosticExecution.hypothesisId ?? null,
      outcome: capsule.environment.diagnosticExecution.outcome ?? null,
      executionSource: capsule.environment.diagnosticExecution.executionSource ?? null,
      baselineDigest: capsule.environment.diagnosticExecution.baselineDigest ?? null,
      evidenceSha256: capsule.environment.diagnosticExecution.evidenceSha256 ?? null,
      reason: capsule.environment.diagnosticExecution.reason ?? null
    } : { status: 'not_run' },
    candidates: candidates.map(candidate => {
      const ranking = rankingById.get(candidate.id);
      const sandbox = candidate.evaluation?.sandbox ?? {};
      const hasHoldout = Number.isInteger(sandbox.holdoutPassed) &&
        Number.isInteger(sandbox.holdoutTotal);
      return {
        candidateId: candidate.id,
        patchSha256: ranking?.patchSha256 ?? digestPatch(candidate),
        eligible: candidate.eligible === true && ranking?.eligible === true,
        rejection: ranking?.rejection ?? candidate.reason ?? null,
        integrity: candidate.integrity ? {
          schema: candidate.integrity.schema ?? null,
          status: candidate.integrity.status ?? 'unknown',
          passed: candidate.integrity.passed === true,
          guardDigest: /^[a-f0-9]{64}$/.test(candidate.integrity.guardDigest ?? '')
            ? candidate.integrity.guardDigest : null,
          findings: (candidate.integrity.findings ?? []).slice(0, 12).map(item => ({
            code: typeof item?.code === 'string' ? item.code.slice(0, 100) : 'UNKNOWN',
            path: typeof item?.path === 'string' ? item.path.slice(0, 240) : null
          }))
        } : { status: 'not_run' },
        evaluation: {
          status: candidate.evaluation?.status ?? 'not_run',
          exitCode: Number.isInteger(candidate.evaluation?.exitCode) ? candidate.evaluation.exitCode : null,
          testsPassed: candidate.evaluation?.testsPassed === true,
          evaluatorTrusted: candidate.evaluation?.evaluatorTrusted === true,
          artifactDigest: candidate.evaluation?.artifactDigest ?? null,
          logsDigest: candidate.evaluation?.logsDigest ?? null,
          holdout: hasHoldout ? {
            passed: sandbox.holdoutPassed,
            total: sandbox.holdoutTotal
          } : null,
          projectTestSuite: sandbox.testSuite ? {
            passed: sandbox.testSuite.passed === true,
            exitCode: Number.isInteger(sandbox.testSuite.exitCode) ? sandbox.testSuite.exitCode : null
          } : null
        }
      };
    }),
    decision: {
      status: capsule.decision.status,
      candidateId: capsule.decision.candidateId ?? null,
      selector: capsule.decision.selector ?? null,
      ranking: capsule.decision.ranking ?? []
    },
    promotion: { status: capsule.promotion?.status ?? 'not_run' },
    rollback: { status: capsule.rollback?.status ?? 'not_run' },
    patternLearning: {
      status: patternLearning?.status ?? 'not_connected',
      observationIds: Array.isArray(patternLearning?.observationIds)
        ? patternLearning.observationIds.slice(0, 40) : []
    },
    strategyContext: {
      status: strategyContext?.status ?? 'not_connected',
      reason: strategyContext?.reason ?? null,
      cards: (strategyContext?.cards ?? []).slice(0, 4).map(card => ({
        patternId: card.patternId,
        maturity: card.maturity,
        evidence: (card.evidence ?? []).slice(-4).map(item => ({
          outcome: item.outcome,
          scope: item.scope ?? null,
          verificationStatus: item.verificationStatus ?? 'not_run',
          independentVerifier: item.independentVerifier === true,
          verifierId: item.verifierId ?? null,
          proofDigest: item.proofDigest ?? null,
          evidenceRefs: (item.evidenceRefs ?? []).slice(0, 12),
          baselineDigest: item.baselineDigest ?? null,
          candidateDigest: item.candidateDigest ?? null
        }))
      }))
    }
  };

  // Hash the JSON-portable projection, so an undefined property cannot disappear during export and invalidate its digest.
  const portableEpisode = JSON.parse(JSON.stringify(episode));
  return Object.freeze({ ...portableEpisode, episodeSha256: sha256(canonicalJson(portableEpisode)) });
}

/** Append the episode to the caller's existing RunJournal; no second store. */
export async function appendRepairEpisode(journal, episode) {
  if (!journal || typeof journal.append !== 'function') {
    return { status: 'unavailable', reason: 'REPAIR_EPISODE_JOURNAL_REQUIRED' };
  }
  try {
    const receipt = await journal.append({
      kind: 'repair_episode',
      name: 'repair_episode_recorded',
      status: episode.decision.status,
      input: { episode },
      output: {
        episodeId: episode.episodeId,
        episodeSha256: episode.episodeSha256,
        capsuleSha256: episode.capsuleSha256,
        candidateCount: episode.candidates.length
      },
      startedAt: episode.createdAt,
      finishedAt: episode.createdAt
    });
    return {
      status: 'recorded',
      receipt: { id: receipt.id, seq: receipt.seq, hash: receipt.hash }
    };
  } catch (error) {
    return {
      status: 'unknown',
      reason: String(error?.code ?? error?.message ?? error?.name ?? 'REPAIR_EPISODE_APPEND_FAILED').slice(0, 160)
    };
  }
}
