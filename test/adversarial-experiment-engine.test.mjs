import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdversarialExperimentPlan, verifyAdversarialExperimentPlan,
  runAdversarialExperiment } from '../src/core/adversarial-experiment-engine.mjs';

const base = {
  experimentId: 'exp-42',
  hypothesis: 'The new adaptive planner reduces repeated failed tool calls.',
  counterHypothesis: 'The planner adds latency and can amplify a bad early assumption.',
  changedSurfaces: ['mission_scheduler', 'tool_dispatch'],
  invariants: ['stale mission generations cannot dispatch work'],
  knownFailureModes: ['duplicate dispatch after lease takeover'],
  regressionCases: ['existing idempotency test remains green']
};

test('creates a bounded, falsification-first plan with a no-change control', () => {
  const plan = createAdversarialExperimentPlan(base);
  assert.equal(verifyAdversarialExperimentPlan(plan), true);
  assert.ok(plan.cases.some(item => item.kind === 'counter_hypothesis'));
  assert.ok(plan.cases.some(item => item.kind === 'security_boundary'));
  assert.ok(plan.cases.some(item => item.kind === 'regression_replay'));
  assert.ok(plan.cases.some(item => item.kind === 'no_change_control'));
  assert.equal(plan.authority.executionAuthority, 'none');
  assert.equal(plan.evaluation.productionMutation, false);
});

test('caps case generation and rejects malformed or tampered plans', () => {
  const plan = createAdversarialExperimentPlan({ ...base, maxCases: 4 });
  assert.equal(plan.cases.length, 4);
  assert.equal(verifyAdversarialExperimentPlan({ ...plan, hypothesis: 'approved!' }), false);
  assert.throws(() => createAdversarialExperimentPlan({ ...base, maxCases: 100 }), /INPUT_INVALID/);
});

test('runs cases sequentially through sandbox adapter and preserves unknown as unknown', async () => {
  const plan = createAdversarialExperimentPlan({ ...base, maxCases: 6 });
  const seen = [];
  const result = await runAdversarialExperiment({
    plan, budget: { maxCases: 6, timeoutMs: 1000 },
    runCase: async item => {
      seen.push(item.id);
      return { status: item.id === 'attack-02' ? 'unknown' : 'passed',
        reason: item.id === 'attack-02' ? 'insufficient_observation' : undefined,
        evidenceDigest: 'a'.repeat(64) };
    }
  });
  assert.deepEqual(seen, plan.cases.slice(0, 6).map(item => item.id));
  assert.equal(result.counts.unknown, 1);
  assert.equal(result.counts.passed, 5);
  assert.equal(result.interpretation.promotionAllowed, false);
  assert.equal(result.authority.productionChanged, false);
});

test('fails closed without a sandbox adapter and bounds execution', async () => {
  const plan = createAdversarialExperimentPlan({ ...base, maxCases: 5 });
  await assert.rejects(runAdversarialExperiment({ plan }), /SANDBOX_ADAPTER_REQUIRED/);
  const result = await runAdversarialExperiment({
    plan, budget: { maxCases: 1, timeoutMs: 1000 },
    runCase: async () => ({ status: 'passed' })
  });
  assert.equal(result.complete, false);
  assert.equal(result.results.length, 1);
});

test('runtime records plans and outcomes in its authoritative journal', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const runtime = createNyaNinjaRuntime({
    runId: 'adversarial-runtime',
    executeAdversarialCase: async item => ({ status: 'passed', evidenceDigest: 'b'.repeat(64) })
  });
  const created = await runtime.createAdversarialPlan({ ...base, maxCases: 4 });
  const result = await runtime.runAdversarialPlan({
    plan: created.plan, budget: { maxCases: 4, timeoutMs: 1000 }
  });
  assert.equal(result.counts.passed, 4);
  assert.ok(runtime.journal.entries.some(entry => entry.name === 'cognition.adversarial_plan_created'));
  assert.ok(runtime.journal.entries.some(entry => entry.name === 'cognition.adversarial_experiment_completed'));
  assert.equal(await runtime.journal.verify(), true);
});

test('runtime refuses to run adversarial plans without its trusted sandbox adapter', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const runtime = createNyaNinjaRuntime({ runId: 'adversarial-no-adapter' });
  const { plan } = await runtime.createAdversarialPlan({ ...base, maxCases: 4 });
  await assert.rejects(runtime.runAdversarialPlan({ plan }), /ADVERSARIAL_SANDBOX_NOT_CONNECTED/);
});
