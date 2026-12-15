import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/adversarial-experiment-plan/v1';
const HASH = /^[a-f0-9]{64}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const unique = values => [...new Set(values)];

const ATTACKS = Object.freeze([
  ['boundary', 'Push every declared input and output to its valid boundary, then one step beyond.'],
  ['malformed', 'Supply missing, malformed, duplicated, stale and contradictory data.'],
  ['counterexample', 'Construct a concrete case that would make the hypothesis false.'],
  ['race', 'Reorder, overlap or delay competing operations around state transitions.'],
  ['replay', 'Replay stale receipts, approvals, generations and idempotency keys.'],
  ['dependency_loss', 'Remove, delay or corrupt each declared dependency independently.'],
  ['resource_pressure', 'Exercise explicit time, memory, size, concurrency and retry limits.'],
  ['security_boundary', 'Attempt authority escalation, confused-deputy use and policy bypass.'],
  ['regression', 'Re-run established invariants and previously passing behavior unchanged.']
]);

/**
 * Build a bounded, non-executable attack plan for a proposed hypothesis.
 * It describes test intents, never generates or evaluates production code.
 */
export function createAdversarialExperimentPlan({
  experimentId, hypothesis, counterHypothesis, changedSurfaces = [],
  invariants = [], knownFailureModes = [], regressionCases = [],
  maxCases = 24, includeSecurity = true
} = {}) {
  if (!text(experimentId, 120) || !text(hypothesis, 1200) ||
      !text(counterHypothesis, 1200) || !Array.isArray(changedSurfaces) ||
      changedSurfaces.length > 12 || !changedSurfaces.every(x => text(x, 120)) ||
      !Array.isArray(invariants) || invariants.length > 16 ||
      !invariants.every(x => text(x, 240)) ||
      !Array.isArray(knownFailureModes) || knownFailureModes.length > 12 ||
      !knownFailureModes.every(x => text(x, 240)) ||
      !Array.isArray(regressionCases) || regressionCases.length > 12 ||
      !regressionCases.every(x => text(x, 160)) ||
      !Number.isInteger(maxCases) || maxCases < 4 || maxCases > 48 ||
      typeof includeSecurity !== 'boolean') throw new Error('ADVERSARIAL_PLAN_INPUT_INVALID');

  const cases = [];
  const add = (kind, target, attack, rationale, expectedSignal) => {
    if (cases.length >= maxCases) return;
    const id = 'attack-' + String(cases.length + 1).padStart(2, '0');
    cases.push({ id, kind, target, attack, rationale, expectedSignal,
      execution: 'sandbox_only', productionMutation: false });
  };

  add('counter_hypothesis', 'proposed_change', 'Try to falsify the stated hypothesis using the counter-hypothesis.',
    counterHypothesis, 'counterexample_found_or_survived');
  for (const surface of changedSurfaces) {
    for (const [kind, attack] of ATTACKS) {
      if (kind === 'security_boundary' && !includeSecurity) continue;
      add(kind, surface, attack, 'Changed surface must remain correct under adversarial conditions.',
        kind === 'regression' ? 'baseline_invariant_preserved' : 'failure_or_unexpected_state_detected');
      if (cases.length >= maxCases) break;
    }
    if (cases.length >= maxCases) break;
  }
  for (const failure of knownFailureModes) add('known_failure_reproduction', 'system',
    'Reproduce this previously observed failure without weakening the test.',
    failure, 'failure_reproduced_or_not_reproduced');
  for (const invariant of invariants) add('invariant_attack', 'system',
    'Attempt to violate this invariant through the changed path.', invariant,
    'invariant_held_or_violation_detected');
  for (const regression of regressionCases) add('regression_replay', 'baseline',
    'Replay this previously passing regression case against the candidate.', regression,
    'baseline_pass_preserved_or_regression_detected');

  // A no-change control distinguishes candidate effects from environmental noise.
  if (cases.length < maxCases) add('no_change_control', 'baseline',
    'Run the same bounded checks against the unchanged baseline.',
    'A candidate must be compared with a control under equivalent conditions.',
    'baseline_measurement_recorded');

  const payload = {
    schema: SCHEMA, experimentId, hypothesis: hypothesis.trim(),
    counterHypothesis: counterHypothesis.trim(),
    cases,
    evaluation: {
      candidateComparedWithBaseline: true,
      failuresAreEvidenceNotAutomaticProof: true,
      unknownAndNotRunAreNotPass: true,
      requireIndependentReviewForPromotion: true,
      stopOn: ['budget_exhausted', 'sandbox_escape_signal', 'integrity_failure', 'policy_boundary_violation'],
      maxCases, executionMode: 'isolated_sandbox', productionMutation: false
    },
    authority: { executable: false, productionAccess: false, policyChanges: false,
      selfApproval: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}

export function verifyAdversarialExperimentPlan(plan) {
  if (!plan || plan.schema !== SCHEMA || !text(plan.experimentId, 120) ||
      !Array.isArray(plan.cases) || plan.cases.length < 2 || plan.cases.length > 48 ||
      plan.cases.some(item => !text(item.id, 40) || !text(item.target, 120) ||
        !text(item.attack, 500) || !text(item.rationale, 240) ||
        item.execution !== 'sandbox_only' || item.productionMutation !== false) ||
      plan.evaluation?.unknownAndNotRunAreNotPass !== true ||
      plan.evaluation?.productionMutation !== false ||
      plan.authority?.executable !== false || plan.authority?.productionAccess !== false ||
      plan.authority?.policyChanges !== false || plan.authority?.selfApproval !== false ||
      plan.authority?.executionAuthority !== 'none' || !HASH.test(plan.digest ?? '')) return false;
  const { digest, ...body } = plan;
  return sha(body) === digest;
}

/**
 * Execute a plan only through an injected isolated test adapter.
 * Results are descriptive evidence; this function cannot promote candidates.
 */
export async function runAdversarialExperiment({ plan, runCase, budget = {} } = {}) {
  if (!verifyAdversarialExperimentPlan(plan)) throw new Error('ADVERSARIAL_PLAN_INVALID');
  if (typeof runCase !== 'function') throw new Error('ADVERSARIAL_SANDBOX_ADAPTER_REQUIRED');
  const maxCases = Number.isInteger(budget.maxCases) ? budget.maxCases : plan.cases.length;
  const timeoutMs = Number.isInteger(budget.timeoutMs) ? budget.timeoutMs : 30000;
  if (maxCases < 1 || maxCases > plan.cases.length || timeoutMs < 1 || timeoutMs > 120000) {
    throw new Error('ADVERSARIAL_BUDGET_INVALID');
  }
  const results = [];
  const startedAt = Date.now();
  for (const item of plan.cases.slice(0, maxCases)) {
    if (Date.now() - startedAt >= timeoutMs) break;
    let result;
    let timeoutHandle;
    const controller = new AbortController();
    try {
      const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
      const timeout = new Promise(resolve => {
        timeoutHandle = setTimeout(() => {
          controller.abort('case_timeout');
          resolve({ status: 'unknown', reason: 'case_timeout' });
        }, remainingMs);
      });
      result = await Promise.race([
        Promise.resolve().then(() => runCase(Object.freeze({ ...item }), Object.freeze({
          experimentId: plan.experimentId, planDigest: plan.digest,
          mode: 'isolated_sandbox', productionAccess: false, signal: controller.signal
        }))), timeout
      ]);
    } catch {
      result = { status: 'failed', reason: 'sandbox_adapter_error' };
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
    const hasEvidence = HASH.test(result?.evidenceDigest ?? '');
    const reportedStatus = ['passed', 'failed', 'unknown', 'not_run'].includes(result?.status)
      ? result.status : 'unknown';
    const status = ['passed', 'failed'].includes(reportedStatus) && !hasEvidence ? 'unknown' : reportedStatus;
    results.push(Object.freeze({ caseId: item.id, kind: item.kind, status,
      reason: !hasEvidence && ['passed', 'failed'].includes(reportedStatus)
        ? 'missing_evidence_digest' : text(result?.reason, 240) ? result.reason : null,
      evidenceDigest: hasEvidence ? result.evidenceDigest : null }));
    if (status === 'unknown' && result?.reason === 'sandbox_escape_signal') break;
  }
  const counts = Object.fromEntries(['passed', 'failed', 'unknown', 'not_run'].map(status =>
    [status, results.filter(item => item.status === status).length]));
  const payload = {
    schema: 'nyaninja/adversarial-experiment-result/v1',
    experimentId: plan.experimentId, planDigest: plan.digest, results,
    counts, complete: results.length === plan.cases.length,
    interpretation: {
      failuresAreCounterevidenceNotAutomaticProof: true,
      unknownAndNotRunAreNotPass: true,
      promotionAllowed: false,
      independentReviewRequired: true
    },
    authority: { productionChanged: false, candidatePromoted: false, executionAuthority: 'none' }
  };
  return freeze({ ...payload, digest: sha(payload) });
}
