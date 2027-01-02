import { compareExperiment, compareRuntimeExperiment } from '../core/experiment-comparison.mjs';
import { evaluateGameQualityDecision } from '../core/game-quality-director.mjs';
import { extractGameClaims } from '../core/game-claim-ledger.mjs';
import { gameVisualContract } from '../core/game-visual-contract.mjs';

export const GAMEPLAY_REALITY_FEEDBACK_SCHEMA = 'nyaninja/gameplay-reality-feedback/v1';

const DIGEST = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/**
 * Score whether the owner's requested mechanics were actually proven.
 * Adapted from Neuralwiz/Ninja `src/reality-loop.mjs` at
 * `74e0d348326542cc99519e1c717c904483ec071c`: a moving canvas is not proof of
 * loot, combat or a boss. Missing ledger rows stay not_run.
 */
export function judgeGameplayClaimFidelity({ goal = '', ledger = null } = {}) {
  const requested = extractGameClaims(goal);
  if (!requested.length) {
    return Object.freeze({
      schema: 'nyaninja/gameplay-claim-fidelity/v1',
      status: 'not_run',
      reasons: Object.freeze(['NO_REQUESTED_GAME_CLAIMS']),
      proven: Object.freeze([]),
      unproven: Object.freeze([]),
      authority: 'advisory_only'
    });
  }
  if (!isRecord(ledger) || !Array.isArray(ledger.claims)) {
    return Object.freeze({
      schema: 'nyaninja/gameplay-claim-fidelity/v1',
      status: 'not_run',
      reasons: Object.freeze(['NO_PLAYTEST_LEDGER']),
      proven: Object.freeze([]),
      unproven: Object.freeze(requested.map(row => row.id)),
      authority: 'advisory_only'
    });
  }
  const byId = new Map(ledger.claims.filter(row => isRecord(row) && typeof row.id === 'string').map(row => [row.id, row]));
  const proven = [];
  const unproven = [];
  const reasons = [];
  for (const claim of requested) {
    const row = byId.get(claim.id);
    if (row?.status === 'proven') proven.push(claim.id);
    else {
      unproven.push(claim.id);
      reasons.push((row?.status === 'failed' ? 'MECHANIC_FAILED:' : 'MECHANIC_NOT_PROVEN:') + claim.id);
    }
  }
  const status = unproven.length === 0 ? 'proven' : proven.length ? 'partial' : reasons.some(reason => reason.startsWith('MECHANIC_FAILED:')) ? 'failed' : 'not_run';
  return Object.freeze({
    schema: 'nyaninja/gameplay-claim-fidelity/v1',
    status,
    reasons: Object.freeze(reasons),
    proven: Object.freeze(proven),
    unproven: Object.freeze(unproven),
    authority: 'advisory_only'
  });
}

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
  const fidelity = judgeGameplayClaimFidelity({ goal: contract.intent, ledger });
  const visual = gameVisualContract({ goal: contract.intent });
  const failed = observations.some(row => row.status === 'failed') || fidelity.status === 'failed';
  const missing = decision.missingEvidence.length > 0 || fidelity.unproven.length > 0;
  const posture = failed ? 'cautious' : missing ? 'alert' : 'normal';

  return Object.freeze({
    schema: GAMEPLAY_REALITY_FEEDBACK_SCHEMA,
    artifactDigest: ledger.artifactDigest,
    playtestVerdict: ledger.verdict ?? 'unknown',
    playtestSummary: ledger.summary ?? null,
    fidelity,
    visual,
    observations,
    decision,
    posture,
    authority: 'advisory_only',
    execution: 'not_performed',
    caveat: 'This feedback is bound to one playtested artifact. It ranks a possible next step but does not execute it, certify overall game quality, or authorize any tool.'
  });
}


const ASSET_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function boundModelIdentity(row) {
  return Boolean(row && typeof row.assetId === 'string' && ASSET_ID.test(row.assetId) &&
    typeof row.sha256 === 'string' && DIGEST.test(row.sha256) &&
    typeof row.gameObjectId === 'string' && ASSET_ID.test(row.gameObjectId));
}

function instantiatedBoundModel(row) {
  return boundModelIdentity(row) && row.instantiated === true &&
    row.sceneAttached === true && Number(row.meshCount) > 0;
}

function boundModelRows(ledger) {
  return (Array.isArray(ledger?.boundModels) ? ledger.boundModels : []).filter(instantiatedBoundModel);
}

function uninstantiatedBoundModels(ledger) {
  return (Array.isArray(ledger?.boundModels) ? ledger.boundModels : [])
    .some(row => boundModelIdentity(row) && !instantiatedBoundModel(row));
}

function lineageDigest(row) {
  return typeof row?.sha256 === 'string' && DIGEST.test(row.sha256) ? row.sha256
    : typeof row?.glbSha256 === 'string' && DIGEST.test(row.glbSha256) ? row.glbSha256
      : null;
}

function lineagePrevious(row) {
  return typeof row?.previousSha256 === 'string' && DIGEST.test(row.previousSha256) ? row.previousSha256
    : typeof row?.parentSha256 === 'string' && DIGEST.test(row.parentSha256) ? row.parentSha256
      : null;
}

function lineageReceipt(row) {
  for (const value of [row?.receiptId, row?.attemptId, row?.buildAttemptId, row?.correctionId]) {
    if (typeof value === 'string' && value.length >= 2 && value.length <= 160) return value;
  }
  return null;
}

/** Walk recorded revisions from the candidate digest back to the baseline digest. */
export function assetRevisionLineageLinks({
  assetId, baselineSha256, candidateSha256, lineage = [], verifiedReceipts = []
} = {}) {
  if (typeof assetId !== 'string' || !ASSET_ID.test(assetId) ||
      !DIGEST.test(baselineSha256 ?? '') || !DIGEST.test(candidateSha256 ?? '')) return false;
  if (baselineSha256 === candidateSha256) return true;
  const verified = new Set((Array.isArray(verifiedReceipts) ? verifiedReceipts : [])
    .filter(value => typeof value === 'string' && value.length >= 2 && value.length <= 160));
  if (!verified.size) return false;
  const previous = new Map();
  for (const row of Array.isArray(lineage) ? lineage : []) {
    if (row?.assetId !== assetId) continue;
    const digest = lineageDigest(row);
    const parent = lineagePrevious(row);
    const receipt = lineageReceipt(row);
    if (digest && parent && receipt && verified.has(receipt)) previous.set(digest, parent);
  }
  const seen = new Set();
  for (let digest = candidateSha256; digest && !seen.has(digest); digest = previous.get(digest)) {
    if (digest === baselineSha256) return true;
    seen.add(digest);
  }
  return false;
}

function compareBoundModelIdentity({ baseline, candidate, lineage = [], verifiedReceipts = [] } = {}) {
  if (uninstantiatedBoundModels(baseline) || uninstantiatedBoundModels(candidate)) {
    return Object.freeze({
      status: 'unknown',
      reason: 'ASSET_NOT_INSTANTIATED',
      assets: Object.freeze([])
    });
  }
  const before = boundModelRows(baseline);
  const after = boundModelRows(candidate);
  if (!before.length && !after.length) {
    return Object.freeze({ status: 'not_applicable', reason: null, assets: Object.freeze([]) });
  }
  if (!before.length || !after.length) {
    return Object.freeze({
      status: 'unknown',
      reason: 'ASSET_IDENTITY_MISSING',
      assets: Object.freeze([])
    });
  }
  const present = value => typeof value === 'string' && value.length > 0;
  const same = (left, right) => present(left) && present(right) && left === right;
  if (!same(baseline.projectId, candidate.projectId) ||
      !same(baseline.sceneId, candidate.sceneId) ||
      !same(baseline.scenarioDigest, candidate.scenarioDigest) ||
      !same(baseline.environmentDigest, candidate.environmentDigest)) {
    return Object.freeze({
      status: 'unknown',
      reason: 'ASSET_COMPARISON_CONTEXT_MISMATCH',
      assets: Object.freeze([])
    });
  }
  const assets = [];
  for (const prior of before) {
    const next = after.find(row => row.assetId === prior.assetId);
    const record = {
      assetId: prior.assetId,
      baselineSha256: prior.sha256,
      candidateSha256: next?.sha256 ?? null
    };
    if (!next) {
      assets.push({ ...record, status: 'unknown', reason: 'ASSET_IDENTITY_MISSING' });
      continue;
    }
    const linked = assetRevisionLineageLinks({
      assetId: prior.assetId,
      baselineSha256: prior.sha256,
      candidateSha256: next.sha256,
      lineage,
      verifiedReceipts
    });
    assets.push({
      ...record,
      status: linked ? 'comparable' : 'unknown',
      reason: linked ? null : 'ASSET_LINEAGE_UNVERIFIED'
    });
  }
  const unknown = assets.find(row => row.status === 'unknown');
  return Object.freeze({
    status: unknown ? 'unknown' : 'comparable',
    reason: unknown?.reason ?? null,
    assets: Object.freeze(assets)
  });
}

/**
 * Compare two immutable playtest ledgers from the same claim/scenario contract.
 * This is the Reality Loop's baseline-versus-candidate gate for gameplay:
 * it detects regressions and improvements but never promotes or deploys a build.
 * Bound-model identity is the logical asset id plus a verified revision lineage.
 * Exact digests are recorded on both sides; an unlinked digest stays unknown.
 */
export function compareGameplayRealityRuns({ baseline, candidate, lineage = [], verifiedReceipts = [] } = {}) {
  const validLedger = ledger => isRecord(ledger) &&
    ledger.schema === 'nyaninja/game-claim-ledger/v1' &&
    DIGEST.test(ledger.artifactDigest ?? '') && Array.isArray(ledger.claims);
  if (!validLedger(baseline) || !validLedger(candidate)) fail('GAMEPLAY_COMPARISON_LEDGER_INVALID');
  if (baseline.artifactDigest === candidate.artifactDigest) fail('GAMEPLAY_COMPARISON_ARTIFACTS_IDENTICAL');
  const assetComparison = compareBoundModelIdentity({ baseline, candidate, lineage, verifiedReceipts });
  const runtime = Boolean(baseline.scenarioDigest || candidate.scenarioDigest);
  const missingContext = runtime && [baseline, candidate].some(row =>
    !row.environmentDigest || !row.scenarioDigest || !row.projectId || row.status !== 'observed');
  if (assetComparison.status === 'unknown' || missingContext) {
    return Object.freeze({
      schema: 'nyaninja/gameplay-reality-comparison/v1',
      status: 'unknown',
      candidateDisposition: 'more_evidence_required',
      baselineArtifactDigest: baseline.artifactDigest,
      candidateArtifactDigest: candidate.artifactDigest,
      assetComparison,
      summary: { total: 0, improved: 0, regressed: 0, unresolved: 0, unchanged: 0 },
      regressions: Object.freeze([]),
      improvements: Object.freeze([]),
      unresolved: Object.freeze([]),
      rows: Object.freeze([]),
      recommendation: 'collect_evidence',
      promotion: 'not_performed',
      caveat: missingContext ? 'Runtime context incomplete. Collect observed receipts before comparison.' : 'An unrelated or unlinked asset digest is not a comparable revision. Exact digests are recorded as evidence only.'
    });
  }

  const index = ledger => {
    const map = new Map();
    for (const row of ledger.claims) {
      if (!isRecord(row) || typeof row.id !== 'string' || map.has(row.id) ||
          !['proven', 'failed', 'not_run', 'not_implemented'].includes(row.status)) {
        fail('GAMEPLAY_COMPARISON_CLAIMS_INVALID');
      }
      map.set(row.id, row);
    }
    return map;
  };
  const before = index(baseline), after = index(candidate);
  const ids = [...before.keys()].sort();
  if (ids.length !== after.size || ids.some(id => !after.has(id))) {
    fail('GAMEPLAY_COMPARISON_CLAIM_SET_MISMATCH');
  }

  if (!ids.length) fail('GAMEPLAY_COMPARISON_CLAIMS_INVALID');
  const metrics = map => Object.fromEntries([...map].flatMap(([id, row]) =>
    row.status === 'proven' ? [[id, 1]] : row.status === 'failed' ? [[id, 0]] : []));
  const objectives = ids.map(id => ({ id, direction: 'max' }));
  const comparison = runtime
    ? compareRuntimeExperiment({ objectives, baseline: { ...baseline, metrics: metrics(before) },
        candidate: { ...candidate, metrics: metrics(after) } })
    : compareExperiment({ objectives, baseline: metrics(before), candidate: metrics(after) });
  const rows = comparison.results.map(({ id, status }) => {
    const prior = before.get(id), next = after.get(id);
    if ((prior.scenario ?? null) !== (next.scenario ?? null)) {
      fail('GAMEPLAY_COMPARISON_SCENARIO_MISMATCH');
    }
    const missingAfterProof = prior.status === 'proven' &&
      (next.status === 'not_run' || next.status === 'not_implemented');
    return {
      id,
      scenario: next.scenario ?? null,
      baseline: prior.status,
      candidate: next.status,
      outcome: missingAfterProof ? 'regression' : status === 'inconclusive' ? 'unresolved' : status,
      baselineArtifactDigest: baseline.artifactDigest,
      candidateArtifactDigest: candidate.artifactDigest
    };
  });
  const regressions = rows.filter(row => row.outcome === 'regression');
  const improvements = rows.filter(row => row.outcome === 'improvement');
  const unresolved = rows.filter(row => row.outcome === 'unresolved');
  const candidateFailures = rows.filter(row => row.candidate === 'failed');
  const candidateComplete = rows.every(row => row.candidate === 'proven');
  const status = regressions.length ? 'candidate_regressed'
    : candidateFailures.length ? 'repair_required'
      : candidateComplete && !unresolved.length ? 'candidate_ready_for_review'
        : 'evidence_required';

  return Object.freeze({
    schema: 'nyaninja/gameplay-reality-comparison/v1',
    status,
    candidateDisposition: ['candidate_regressed', 'repair_required'].includes(status) ? 'repair_required'
      : status === 'evidence_required' ? 'more_evidence_required'
        : 'eligible_for_review',
    baselineArtifactDigest: baseline.artifactDigest,
    candidateArtifactDigest: candidate.artifactDigest,
    assetComparison,
    summary: {
      total: rows.length,
      improved: improvements.length,
      regressed: regressions.length,
      unresolved: unresolved.length,
      unchanged: rows.filter(row => row.outcome === 'unchanged').length
    },
    regressions,
    improvements,
    unresolved,
    rows,
    recommendation: regressions.length ? 'retain_baseline'
      : comparison.recommendation === 'review_candidate' && status !== 'candidate_ready_for_review'
        ? 'collect_evidence' : comparison.recommendation,
    promotion: 'not_performed',
    caveat: 'A clean matched playtest makes a candidate eligible for review only. It does not establish fun, balance, general quality, or deployment approval.'
  });
}
