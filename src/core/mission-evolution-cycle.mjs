import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';


export const MISSION_EVOLUTION_CYCLE_SCHEMA = 'nyaninja/mission-evolution-cycle/v1';
export const MISSION_EVOLUTION_DECISION_SCHEMA = 'nyaninja/mission-evolution-decision/v1';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};
const text = (value, pattern, code, max = 160) => {
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) fail(code);
  return value;
};
const positive = (value, max, code) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(code);
  return value;
};
const record = (value, code, maxBytes = 16384) => {
  if (!isRecord(value) || Buffer.byteLength(canonicalJson(value), 'utf8') > maxBytes) fail(code);
  return structuredClone(value);
};

/**
 * Defines one bounded generation experiment. It does not create processes,
 * grant capabilities, authenticate evidence or promote repository changes.
 */
export function createMissionEvolutionCycle(input) {
  if (!isRecord(input)) fail('MISSION_EVOLUTION_INPUT_INVALID');
  const missionId = text(input.missionId, ID, 'MISSION_EVOLUTION_MISSION_INVALID');
  const projectId = text(input.projectId, ID, 'MISSION_EVOLUTION_PROJECT_INVALID');
  const cycleId = text(input.cycleId, ID, 'MISSION_EVOLUTION_CYCLE_ID_INVALID');
  const baseSha = text(input.baseSha, SHA, 'MISSION_EVOLUTION_BASE_SHA_INVALID', 64);
  const parentInstanceId = text(input.parentInstanceId, ID, 'MISSION_EVOLUTION_PARENT_INVALID');
  const objective = input.objective;
  if (!isRecord(objective)) fail('MISSION_EVOLUTION_OBJECTIVE_INVALID');
  const metric = text(objective.metric, /^[a-z][a-z0-9_.-]{0,63}$/, 'MISSION_EVOLUTION_METRIC_INVALID');
  const direction = ['maximize', 'minimize'].includes(objective.direction)
    ? objective.direction : fail('MISSION_EVOLUTION_DIRECTION_INVALID');
  if (typeof objective.minImprovement !== 'number' || !Number.isFinite(objective.minImprovement) ||
      objective.minImprovement < 0 || objective.minImprovement > 1e9) fail('MISSION_EVOLUTION_IMPROVEMENT_INVALID');
  const baseline = record(input.baseline, 'MISSION_EVOLUTION_BASELINE_INVALID');
  if (typeof baseline[metric] !== 'number' || !Number.isFinite(baseline[metric])) fail('MISSION_EVOLUTION_BASELINE_METRIC_INVALID');
  const acceptance = input.acceptance;
  if (!isRecord(acceptance) || !Array.isArray(acceptance.requiredChecks) ||
      acceptance.requiredChecks.length < 1 || acceptance.requiredChecks.length > 32) {
    fail('MISSION_EVOLUTION_ACCEPTANCE_INVALID');
  }
  const checkIds = acceptance.requiredChecks.map(id =>
    text(id, /^[a-z][a-z0-9_-]{0,63}$/, 'MISSION_EVOLUTION_CHECK_ID_INVALID'));
  if (new Set(checkIds).size !== checkIds.length) fail('MISSION_EVOLUTION_CHECK_DUPLICATE');
  const budget = input.budget;
  if (!isRecord(budget)) fail('MISSION_EVOLUTION_BUDGET_INVALID');
  const normalizedBudget = {
    maxCandidates: positive(budget.maxCandidates, 6, 'MISSION_EVOLUTION_CANDIDATE_LIMIT_INVALID'),
    maxParallelism: positive(budget.maxParallelism, 4, 'MISSION_EVOLUTION_PARALLELISM_INVALID'),
    maxCostUnits: positive(budget.maxCostUnits, 100000000, 'MISSION_EVOLUTION_COST_LIMIT_INVALID'),
    maxWallMs: positive(budget.maxWallMs, 60 * 60_000, 'MISSION_EVOLUTION_WALL_LIMIT_INVALID')
  };
  if (normalizedBudget.maxCandidates < 2 || normalizedBudget.maxParallelism > normalizedBudget.maxCandidates) {
    fail('MISSION_EVOLUTION_BUDGET_INCONSISTENT');
  }
  const candidates = input.candidates;
  if (!Array.isArray(candidates) || candidates.length < 2 || candidates.length > normalizedBudget.maxCandidates) {
    fail('MISSION_EVOLUTION_CANDIDATE_COUNT_INVALID');
  }
  const ids = new Set(), instances = new Set();
  const normalizedCandidates = candidates.map(candidate => {
    if (!isRecord(candidate)) fail('MISSION_EVOLUTION_CANDIDATE_INVALID');
    const candidateId = text(candidate.candidateId, ID, 'MISSION_EVOLUTION_CANDIDATE_ID_INVALID');
    const instanceId = text(candidate.instanceId, ID, 'MISSION_EVOLUTION_INSTANCE_ID_INVALID');
    if (candidateId === 'baseline' || ids.has(candidateId) || instances.has(instanceId) || instanceId === parentInstanceId) {
      fail('MISSION_EVOLUTION_CANDIDATE_IDENTITY_NOT_UNIQUE');
    }
    ids.add(candidateId); instances.add(instanceId);
    return {
      candidateId, instanceId,
      hypothesis: text(candidate.hypothesis, /^[\s\S]{1,1000}$/, 'MISSION_EVOLUTION_HYPOTHESIS_INVALID', 1000),
      variant: text(candidate.variant, /^[a-z][a-z0-9_.-]{0,63}$/, 'MISSION_EVOLUTION_VARIANT_INVALID')
    };
  });
  const body = {
    schema: MISSION_EVOLUTION_CYCLE_SCHEMA,
    missionId, projectId, cycleId, parentInstanceId, baseSha,
    objective: { metric, direction, minImprovement: objective.minImprovement },
    baseline, acceptance: { requiredChecks: checkIds }, budget: normalizedBudget, candidates: normalizedCandidates
  };
  return freeze({ ...body, cycleDigest: sha256(canonicalJson(body)) });
}

export function verifyMissionEvolutionCycle(cycle) {
  try {
    if (!isRecord(cycle) || cycle.schema !== MISSION_EVOLUTION_CYCLE_SCHEMA) return false;
    const { cycleDigest, ...body } = cycle;
    const rebuilt = createMissionEvolutionCycle(body);
    return cycleDigest === rebuilt.cycleDigest && canonicalJson(cycle) === canonicalJson(rebuilt);
  } catch { return false; }
}

/**
 * Selects only among completed, same-baseline candidate reports with complete
 * independent-review and benchmark evidence. Evidence digests are integrity
 * references; a trusted adapter must authenticate their provenance separately.
 */
export function evaluateMissionEvolutionCycle({ cycle, results } = {}) {
  if (!verifyMissionEvolutionCycle(cycle)) fail('MISSION_EVOLUTION_CYCLE_NOT_VERIFIED');
  if (!Array.isArray(results) || results.length !== cycle.candidates.length) fail('MISSION_EVOLUTION_RESULTS_INCOMPLETE');
  const expected = new Map(cycle.candidates.map(candidate => [candidate.candidateId, candidate]));
  const seen = new Set();
  const evaluated = results.map(result => {
    if (!isRecord(result)) fail('MISSION_EVOLUTION_RESULT_INVALID');
    const candidate = expected.get(result.candidateId);
    if (!candidate || seen.has(result.candidateId)) fail('MISSION_EVOLUTION_RESULT_IDENTITY_INVALID');
    seen.add(result.candidateId);
    const instanceId = text(result.instanceId, ID, 'MISSION_EVOLUTION_RESULT_INSTANCE_INVALID');
    if (instanceId !== candidate.instanceId) fail('MISSION_EVOLUTION_RESULT_INSTANCE_MISMATCH');
    const candidateSha = text(result.candidateSha, SHA, 'MISSION_EVOLUTION_CANDIDATE_SHA_INVALID', 64);
    if (text(result.baseSha, SHA, 'MISSION_EVOLUTION_RESULT_BASE_SHA_INVALID', 64) !== cycle.baseSha) {
      fail('MISSION_EVOLUTION_RESULT_BASE_MISMATCH');
    }
    const status = ['completed', 'failed', 'unknown', 'not_run'].includes(result.status)
      ? result.status : fail('MISSION_EVOLUTION_RESULT_STATUS_INVALID');
    const benchmarkDigest = text(result.benchmarkDigest, DIGEST, 'MISSION_EVOLUTION_BENCHMARK_DIGEST_INVALID');
    const verificationDigest = text(result.verificationDigest, DIGEST, 'MISSION_EVOLUTION_VERIFICATION_DIGEST_INVALID');
    const reviewerId = text(result.independentReviewerId, ID, 'MISSION_EVOLUTION_REVIEWER_INVALID');
    if (reviewerId === candidate.instanceId || reviewerId === cycle.parentInstanceId) {
      fail('MISSION_EVOLUTION_REVIEW_NOT_INDEPENDENT');
    }
    const costUnits = result.costUnits;
    if (!Number.isSafeInteger(costUnits) || costUnits < 0) fail('MISSION_EVOLUTION_COST_INVALID');
    const wallMs = result.wallMs;
    if (!Number.isSafeInteger(wallMs) || wallMs < 0) fail('MISSION_EVOLUTION_WALL_TIME_INVALID');
    const metrics = record(result.metrics, 'MISSION_EVOLUTION_METRICS_INVALID', 8192);
    const score = metrics[cycle.objective.metric];
    if (status === 'completed' && (typeof score !== 'number' || !Number.isFinite(score))) {
      fail('MISSION_EVOLUTION_SCORE_MISSING');
    }
    const checks = result.checks;
    if (!Array.isArray(checks) || checks.length < 1 || checks.length > 32) fail('MISSION_EVOLUTION_CHECKS_INVALID');
    const observedCheckIds = new Set();
    const normalizedChecks = checks.map(check => {
      if (!isRecord(check)) fail('MISSION_EVOLUTION_CHECK_INVALID');
      const id = text(check.id, /^[a-z][a-z0-9_-]{0,63}$/, 'MISSION_EVOLUTION_CHECK_ID_INVALID');
      if (observedCheckIds.has(id)) fail('MISSION_EVOLUTION_CHECK_DUPLICATE');
      observedCheckIds.add(id);
      const checkStatus = ['passed', 'failed', 'unknown', 'not_run'].includes(check.status)
        ? check.status : fail('MISSION_EVOLUTION_CHECK_STATUS_INVALID');
      const evidenceDigest = text(check.evidenceDigest, DIGEST, 'MISSION_EVOLUTION_CHECK_EVIDENCE_INVALID');
      return { id, status: checkStatus, evidenceDigest };
    });
    if (observedCheckIds.size !== cycle.acceptance.requiredChecks.length ||
        cycle.acceptance.requiredChecks.some(id => !observedCheckIds.has(id))) {
      fail('MISSION_EVOLUTION_CHECK_SET_MISMATCH');
    }
    const passed = status === 'completed' && costUnits <= cycle.budget.maxCostUnits &&
      wallMs <= cycle.budget.maxWallMs && normalizedChecks.every(check => check.status === 'passed');
    return {
      candidateId: candidate.candidateId, instanceId: candidate.instanceId,
      candidateSha, baseSha: cycle.baseSha, status, metrics, score: typeof score === 'number' ? score : null,
      costUnits, wallMs, benchmarkDigest, verificationDigest, independentReviewerId: reviewerId,
      checks: normalizedChecks, eligible: passed
    };
  });
  if (seen.size !== expected.size) fail('MISSION_EVOLUTION_RESULTS_INCOMPLETE');
  // maxCostUnits is a generation-wide budget, not a per-candidate allowance.
  // Parallel candidates share one finite spend envelope; individually cheap runs
  // must not collectively exceed the parent Mission's authorized budget.
  const totalCostUnits = evaluated.reduce((sum, row) =>
    sum > Number.MAX_SAFE_INTEGER - row.costUnits ? Number.MAX_SAFE_INTEGER : sum + row.costUnits, 0);
  const generationWithinCostBudget = totalCostUnits <= cycle.budget.maxCostUnits;
  const baselineScore = cycle.baseline[cycle.objective.metric];
  const direction = cycle.objective.direction;
  const improvement = score => direction === 'maximize' ? score - baselineScore : baselineScore - score;
  const eligible = evaluated.filter(row => generationWithinCostBudget && row.eligible &&
    improvement(row.score) >= cycle.objective.minImprovement);
  eligible.sort((a, b) => {
    const delta = direction === 'maximize' ? b.score - a.score : a.score - b.score;
    return delta || a.costUnits - b.costUnits || a.candidateId.localeCompare(b.candidateId);
  });
  const winner = eligible[0] ?? null;
  const body = {
    schema: MISSION_EVOLUTION_DECISION_SCHEMA,
    missionId: cycle.missionId, projectId: cycle.projectId, cycleId: cycle.cycleId,
    cycleDigest: cycle.cycleDigest, baseSha: cycle.baseSha,
    status: winner ? 'candidate_selected_for_review' : 'no_candidate_promoted',
    selectedCandidateId: winner?.candidateId ?? null,
    baselineScore, selectedScore: winner?.score ?? null,
    improvement: winner ? improvement(winner.score) : null,
    budget: {
      maxCostUnits: cycle.budget.maxCostUnits,
      totalCostUnits,
      costWithinBudget: generationWithinCostBudget
    },
    candidates: evaluated.map(row => ({
      candidateId: row.candidateId, candidateSha: row.candidateSha,
      status: row.status, score: row.score, costUnits: row.costUnits, wallMs: row.wallMs,
      eligible: row.eligible && generationWithinCostBudget, checks: row.checks,
      benchmarkDigest: row.benchmarkDigest, verificationDigest: row.verificationDigest,
      independentReviewerId: row.independentReviewerId
    }))
  };
  return freeze({ ...body, decisionDigest: sha256(canonicalJson(body)) });
}

/**
 * Identify complementary partial candidates. Complementary parent test coverage
 * is a recombination hypothesis only. Combined candidates never inherit a pass
 * from their parents and must be rebuilt on the immutable baseline and verified
 * again in isolation.
 */
export function identifyComplementaryCandidates(evaluated = []) {
  const eligible = (Array.isArray(evaluated) ? evaluated : []).filter(row =>
    row && Array.isArray(row.passedChecks) && Array.isArray(row.failedChecks) &&
    row.passedChecks.length > 0 && row.failedChecks.length > 0 &&
    typeof row.candidateId === 'string' && typeof row.baseSha === 'string');
  if (eligible.length < 2) return null;
  let best = null;
  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const a = eligible[i];
      const b = eligible[j];
      if (a.baseSha !== b.baseSha) continue;
      const aPass = new Set(a.passedChecks);
      const bPass = new Set(b.passedChecks);
      const aCoversB = b.failedChecks.some(id => aPass.has(id));
      const bCoversA = a.failedChecks.some(id => bPass.has(id));
      if (!aCoversB || !bCoversA) continue;
      const overlappingWrites = Array.isArray(a.changedPaths) && Array.isArray(b.changedPaths) &&
        a.changedPaths.some(path => b.changedPaths.includes(path));
      const score = new Set([...aPass, ...bPass]).size;
      if (!best || score > best.combinedPassedCount) {
        best = {
          parentA: a.candidateId,
          parentB: b.candidateId,
          baseSha: a.baseSha,
          combinedPassedCount: score,
          overlappingWrites,
          compatible: overlappingWrites !== true,
          inheritedPass: false,
          requiresIsolatedRecombination: true,
          requiresFreshFullVerification: true
        };
      }
    }
  }
  return best;
}

export function planIsolatedRecombination({
  cycle, complementary, generationCostUnits = 0
} = {}) {
  if (!verifyMissionEvolutionCycle(cycle)) fail('MISSION_EVOLUTION_CYCLE_NOT_VERIFIED');
  if (!complementary || complementary.baseSha !== cycle.baseSha) {
    return freeze({
      status: 'not_run',
      reason: 'COMPLEMENTARY_PAIR_UNBOUND',
      inheritedPass: false,
      requiresFreshFullVerification: true
    });
  }
  if (complementary.compatible !== true) {
    return freeze({
      status: 'rejected',
      reason: 'INCOMPATIBLE_OVERLAPPING_WRITES',
      inheritedPass: false,
      requiresFreshFullVerification: true
    });
  }
  if (!Number.isSafeInteger(generationCostUnits) || generationCostUnits < 0 ||
      generationCostUnits >= cycle.budget.maxCostUnits) {
    return freeze({
      status: 'blocked',
      reason: 'GENERATION_BUDGET_EXHAUSTED',
      inheritedPass: false,
      requiresFreshFullVerification: true
    });
  }
  return freeze({
    status: 'planned',
    baseSha: cycle.baseSha,
    parentA: complementary.parentA,
    parentB: complementary.parentB,
    inheritedPass: false,
    isolated: true,
    requiresFreshFullVerification: true,
    remainingCostUnits: cycle.budget.maxCostUnits - generationCostUnits
  });
}

/**
 * Dual-evolution roles share the existing Mission evolution cycle.
 * Constructor and challenger stay isolated. The independent gate evaluates
 * immutable candidates against frozen acceptance checks. Neither role may
 * change acceptance criteria, security policy or promotion rules.
 */
export function evaluateDualEvolutionGate({
  cycle, constructorResult = null, challengerFindings = [], gateResult = null
} = {}) {
  if (!verifyMissionEvolutionCycle(cycle)) fail('MISSION_EVOLUTION_CYCLE_NOT_VERIFIED');
  const findings = Array.isArray(challengerFindings) ? challengerFindings : [];
  const constructorPassed = constructorResult?.status === 'completed' &&
    constructorResult?.candidateSha && constructorResult.baseSha === cycle.baseSha;
  const challengerIndependent = findings.every(item =>
    item?.independent === true && item?.modifiedAcceptance !== true);
  const gatePassed = gateResult?.status === 'passed' &&
    gateResult?.independent === true &&
    gateResult?.candidateSha === constructorResult?.candidateSha &&
    Array.isArray(gateResult?.checks) &&
    cycle.acceptance.requiredChecks.every(id =>
      gateResult.checks.some(check => check.id === id && check.status === 'passed'));
  const accepted = Boolean(constructorPassed && challengerIndependent && gatePassed &&
    findings.every(item => item?.status !== 'counterexample'));
  return freeze({
    schema: 'nyaninja/dual-evolution-gate/v1',
    constructor: constructorPassed ? 'completed' : 'not_run',
    challenger: findings.length ? (challengerIndependent ? 'completed' : 'rejected') : 'not_run',
    independentGate: gatePassed ? 'passed' : 'not_run',
    accepted,
    acceptanceFrozen: true,
    constructorMayModifyAcceptance: false,
    challengerMayModifyAcceptance: false
  });
}
