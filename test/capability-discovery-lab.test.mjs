import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createCapabilityExperiment, verifyCapabilityExperiment,
  evaluateCapabilityExperiment, verifyCapabilityEvaluation
} from '../src/core/capability-discovery-lab.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const experiment = () => createCapabilityExperiment({
  experimentId: 'capability-001', capability: 'cross_domain_transfer',
  taskClass: 'unseen structured problem solving',
  hypothesis: 'The candidate improves verified success on unseen tasks.',
  counterHypothesis: 'The apparent gain is overfitting or environmental noise.',
  baselineDigest: hash('baseline'), candidateDigest: hash('candidate'),
  evaluatorDigest: hash('evaluator'),
  successCriteria: ['independent verifier accepts result', 'no invariant regression'],
  resourceBudget: { maxAttempts: 100, maxCostUnits: 500 }
});
const measurements = () => ['baseline', 'candidate', 'no_change'].flatMap(arm =>
  ['development', 'holdout'].map(partition => {
    const candidate = arm === 'candidate';
    const baseline = arm === 'baseline';
    const successes = candidate ? 8 : baseline ? 5 : 5;
    return {
      arm, partition,
      environmentDigest: candidate ? hash('candidate') : hash('baseline'),
      evaluatorDigest: hash('evaluator'),
      evidenceDigest: hash(arm + ':' + partition),
      attempts: 10, verifiedSuccesses: successes,
      costUnits: candidate ? 12 : 10, latencyMs: candidate ? 90 : 100,
      regressions: 0
    };
  })
);

test('experiment is falsifiable, bounded and non-executable', () => {
  const value = experiment();
  assert.equal(verifyCapabilityExperiment(value), true);
  assert.equal(value.authority.promotionAllowed, false);
  assert.deepEqual(value.protocol.requiredArms, ['baseline', 'candidate', 'no_change']);
});
test('tampering with experiment invalidates its digest', () => {
  const value = structuredClone(experiment());
  value.hypothesis = 'rewritten';
  assert.equal(verifyCapabilityExperiment(value), false);
});
test('supports gain only when development and held-out evidence beat baseline and control', () => {
  const result = evaluateCapabilityExperiment({ experiment: experiment(), measurements: measurements() });
  assert.equal(result.verdict, 'capability_gain_supported');
  assert.equal(result.authority.candidatePromoted, false);
  assert.equal(verifyCapabilityEvaluation(result), true);
});
test('does not call a development-only gain a capability improvement', () => {
  const rows = measurements().map(item => item.partition === 'holdout' && item.arm === 'candidate'
    ? { ...item, verifiedSuccesses: 4 } : item);
  const result = evaluateCapabilityExperiment({ experiment: experiment(), measurements: rows });
  assert.equal(result.verdict, 'candidate_underperforms');
});
test('unknown, missing, duplicate or mismatched evidence cannot pass', () => {
  assert.throws(() => evaluateCapabilityExperiment({ experiment: experiment(), measurements: measurements().slice(0, 5) }),
    /CAPABILITY_MEASUREMENTS_INCOMPLETE/);
  const rows = measurements();
  rows[0] = { ...rows[0], evaluatorDigest: hash('other') };
  assert.throws(() => evaluateCapabilityExperiment({ experiment: experiment(), measurements: rows }),
    /CAPABILITY_EVALUATOR_MISMATCH/);
  const duplicated = measurements();
  duplicated[1] = { ...duplicated[0] };
  assert.throws(() => evaluateCapabilityExperiment({ experiment: experiment(), measurements: duplicated }),
    /CAPABILITY_DUPLICATE_ARM_PARTITION/);
});
test('rejects candidate regressions even when success rate rises', () => {
  const rows = measurements().map(item => item.arm === 'candidate'
    ? { ...item, regressions: 1 } : item);
  const result = evaluateCapabilityExperiment({ experiment: experiment(), measurements: rows });
  assert.equal(result.verdict, 'regression_detected');
});

test('enforces total attempt and cost budgets across every experiment arm', () => {
  const value = createCapabilityExperiment({
    experimentId: 'capability-budget-001', capability: 'bounded_reasoning',
    taskClass: 'unseen structured tasks',
    hypothesis: 'Candidate improves verified outcomes.',
    counterHypothesis: 'The apparent gain is noise.',
    baselineDigest: hash('budget-baseline'), candidateDigest: hash('budget-candidate'),
    evaluatorDigest: hash('budget-evaluator'),
    successCriteria: ['holdout gain'], resourceBudget: { maxAttempts: 50, maxCostUnits: 500 }
  });
  const rows = measurements().map(item => ({
    ...item,
    environmentDigest: item.arm === 'candidate' ? hash('budget-candidate') : hash('budget-baseline'),
    evaluatorDigest: hash('budget-evaluator')
  }));
  assert.throws(() => evaluateCapabilityExperiment({ experiment: value, measurements: rows }),
    /CAPABILITY_EXPERIMENT_RESOURCE_BUDGET_EXCEEDED/);
});

test('no-change control must use the exact baseline environment', () => {
  const rows = measurements().map(item => item.arm === 'no_change'
    ? { ...item, environmentDigest: hash('other-control') } : item);
  assert.throws(() => evaluateCapabilityExperiment({ experiment: experiment(), measurements: rows }),
    /CAPABILITY_NO_CHANGE_ENVIRONMENT_MISMATCH/);
});
