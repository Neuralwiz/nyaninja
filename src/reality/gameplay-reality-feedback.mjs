import { evaluateGameQualityDecision } from '../core/game-quality-director.mjs';

export const GAMEPLAY_REALITY_FEEDBACK_SCHEMA = 'nyaninja/gameplay-reality-feedback/v1';

const DIGEST = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/**
 * Turn the existing artifact-bound playtest ledger into evidence-backed inputs
 * for the existing Game Quality Director. This is an adapter, not another
 * runtime: it does not execute repairs, mutate a project, or grant permissions.
 *
 * Bindings are explicit because a generic playtest claim must never be guessed
 * to represent a project-specific objective.
 */
export function buildGameplayRealityFeedback({
  ledger, contract, bindings, actions = []
} = {}) {
  if (!isRecord(ledger) || ledger.schema !== 'nyaninja/game-claim-ledger/v1' ||
      !DIGEST.test(ledger.artifactDigest ?? '') || !Array.isArray(ledger.claims)) {
    fail('GAMEPLAY_FEEDBACK_LEDGER_INVALID');
  }
  if (!isRecord(contract) || !Array.isArray(contract.objectives) ||
      !Array.isArray(bindings) || !Array.isArray(actions)) {
    fail('GAMEPLAY_FEEDBACK_INPUT_INVALID');
  }

  const claims = new Map();
  for (const row of ledger.claims) {
    if (!isRecord(row) || typeof row.id !== 'string' || claims.has(row.id)) {
      fail('GAMEPLAY_FEEDBACK_LEDGER_CLAIMS_INVALID');
    }
    claims.set(row.id, row);
  }

  const objectiveIds = new Set(contract.objectives.map(row => row?.id));
  const seenObjectives = new Set();
  const observations = bindings.map(binding => {
    if (!isRecord(binding) || !objectiveIds.has(binding.objectiveId) ||
        seenObjectives.has(binding.objectiveId) ||
        !Array.isArray(binding.claimIds) || binding.claimIds.length < 1 ||
        binding.claimIds.length > 12 ||
        !Number.isFinite(binding.impact) || binding.impact < 0 || binding.impact > 1) {
      fail('GAMEPLAY_FEEDBACK_BINDING_INVALID');
    }
    seenObjectives.add(binding.objectiveId);

    const rows = binding.claimIds.map(id => {
      if (typeof id !== 'string' || !claims.has(id)) fail('GAMEPLAY_FEEDBACK_CLAIM_UNKNOWN');
      return claims.get(id);
    });
    const statuses = rows.map(row => row.status);
    const status = statuses.every(value => value === 'proven') ? 'verified'
      : statuses.some(value => value === 'failed') ? 'failed'
        : 'not_run';
    const evidenceRows = status === 'failed' ? rows.filter(row => row.status === 'failed')
      : status === 'verified' ? rows : rows;
    const evidence = evidenceRows.map(row => ({
      kind: 'playtest_claim',
      ref: 'playtest:' + ledger.artifactDigest + ':' + row.id,
      status: row.status === 'proven' ? 'observed'
        : row.status === 'failed' ? 'failed' : 'not_run',
      artifactDigest: ledger.artifactDigest,
      ...(Array.isArray(row.frames) && row.frames.some(frame => DIGEST.test(frame?.sha256 ?? ''))
        ? { sha256: row.frames.find(frame => DIGEST.test(frame?.sha256 ?? '')).sha256 } : {}),
      note: String(row.reason ?? row.label ?? 'Playtest claim').slice(0, 360)
    }));
    const finding = rows.map(row => row.id + ': ' + row.status +
      (row.reason ? ' (' + row.reason + ')' : '')).join('; ').slice(0, 800);
    return {
      objectiveId: binding.objectiveId,
      status,
      impact: binding.impact,
      confidence: status === 'verified' ? 0.95 : status === 'failed' ? 0.9 : 0,
      evidence,
      finding
    };
  });

  const decision = evaluateGameQualityDecision({ contract, observations, actions });
  const failed = observations.some(row => row.status === 'failed');
  const missing = decision.missingEvidence.length > 0;
  const posture = failed ? 'cautious' : missing ? 'alert' : 'normal';

  return Object.freeze({
    schema: GAMEPLAY_REALITY_FEEDBACK_SCHEMA,
    artifactDigest: ledger.artifactDigest,
    playtestVerdict: ledger.verdict ?? 'unknown',
    playtestSummary: ledger.summary ?? null,
    observations,
    decision,
    posture,
    authority: 'advisory_only',
    execution: 'not_performed',
    caveat: 'This feedback is bound to one playtested artifact. It ranks a possible next step but does not execute it, certify overall game quality, or authorize any tool.'
  });
}
