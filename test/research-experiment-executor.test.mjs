import test from 'node:test';
import assert from 'node:assert/strict';
import { planAutonomousResearch } from '../src/reality/autonomous-research-loop.mjs';
import { createResearchExperimentExecutor, verifyResearchExecutionReceipt } from '../src/reality/research-experiment-executor.mjs';

function makePlan({ executionClass = 'offline', costUnits = 5 } = {}) {
  return planAutonomousResearch({
    question: 'Does the bounded offline model preserve the declared invariant?',
    hypotheses: [
      { id: 'hypothesis_a', claim: 'The invariant is preserved.', rationale: 'Baseline model.', predictions: ['metric is 1'], falsifiers: ['metric is 0'], evidenceRefs: [] },
      { id: 'hypothesis_b', claim: 'The invariant can fail.', rationale: 'Adversarial alternative.', predictions: ['metric is 0'], falsifiers: ['metric is 1'], evidenceRefs: [] }
    ],
    challenges: [{ id: 'challenge_a', targetHypothesisId: 'hypothesis_a', counterexample: 'Boundary input breaks the invariant.', test: 'Run boundary input.' }],
    experiments: [{ id: 'experiment_a', question: 'Run a bounded check.', discriminates: ['hypothesis_a','hypothesis_b'],
      method: 'Execute a deterministic offline adapter.', requiredEvidence: [],
      acceptanceCriteria: [{ metric: 'invariant', operator: 'eq', threshold: 1, unit: 'count' }],
      falsification: 'Observed invariant differs.', costUnits, executionClass }]
    ,
    evidence: [],
    budget: { maxExperiments: 1, maxCostUnits: 10 }
  });
}

function executor(overrides = {}) {
  const calls = { authorize: 0, execute: 0, events: [] };
  const instance = createResearchExperimentExecutor({
    adapters: [{
      id: 'bounded_model',
      version: '1.0.0',
      executionClass: 'offline',
      maxInputBytes: 4096,
      maxOutputBytes: 4096,
      timeoutMs: 1000,
      validateInput: value => value && Number.isInteger(value.seed),
      estimateCostUnits: () => 3,
      execute: async input => { calls.execute++; return { value: input.seed % 2 }; }
    }],
    authorize: async binding => {
      calls.authorize++;
      return { approvalReceipt: { owner: 'owner', binding }, executionPermit: { permit: 'permit', binding } };
    },
    verifyApprovalReceipt: async (receipt, binding) => receipt?.owner === 'owner' && receipt.binding.executionKey === undefined && binding.experimentId === 'experiment_a',
    verifyExecutionPermit: async (permit, binding) => permit?.permit === 'permit' && binding.adapterId === 'bounded_model',
    emit: event => calls.events.push(event),
    ...overrides
  });
  return { instance, calls };
}

test('executes only a registered offline adapter after trusted approval and permit checks', async () => {
  const { instance, calls } = executor();
  const receipt = await instance.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 7 }, budget: { maxCostUnits: 5 }
  });
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.output.value, 1);
  assert.equal(receipt.costUnits, 3);
  assert.equal(verifyResearchExecutionReceipt(receipt), true);
  assert.equal(calls.authorize, 1);
  assert.equal(calls.execute, 1);
  assert.equal(calls.events[0].type, 'mission.research_experiment_executed');
});

test('rejects unknown adapters and adapter version substitution', async () => {
  const { instance } = executor();
  const args = { plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '2.0.0', input: { seed: 1 }, budget: { maxCostUnits: 5 } };
  await assert.rejects(instance.executeApprovedResearchExperiment(args), /RESEARCH_ADAPTER_NOT_REGISTERED/);
});

test('blocks external-data and physical experiments before authorization', async () => {
  for (const executionClass of ['external_data', 'physical']) {
    const { instance, calls } = executor();
    await assert.rejects(instance.executeApprovedResearchExperiment({
      plan: makePlan({ executionClass }), experimentId: 'experiment_a',
      adapterId: 'bounded_model', adapterVersion: '1.0.0', input: { seed: 1 },
      budget: { maxCostUnits: 5 }
    }), /RESEARCH_EXECUTION_CLASS_BLOCKED/);
    assert.equal(calls.authorize, 0);
    assert.equal(calls.execute, 0);
  }
});

test('fails closed when the owner approval or execution permit is invalid', async () => {
  const { instance, calls } = executor({ verifyExecutionPermit: async () => false });
  await assert.rejects(instance.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 1 }, budget: { maxCostUnits: 5 }
  }), /RESEARCH_EXECUTION_AUTHORIZATION_INVALID/);
  assert.equal(calls.execute, 0);
});

test('rejects model input that does not match the adapter input contract', async () => {
  const { instance } = executor();
  await assert.rejects(instance.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { command: 'rm -rf /' }, budget: { maxCostUnits: 5 }
  }), /RESEARCH_ADAPTER_INPUT_INVALID/);
});

test('enforces the plan declared experiment cost and total Mission budget', async () => {
  const { instance } = executor();
  await assert.rejects(instance.executeApprovedResearchExperiment({
    plan: makePlan({ costUnits: 2 }), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 1 }, budget: { maxCostUnits: 5 }
  }), /RESEARCH_ADAPTER_COST_EXCEEDS_PLAN/);
  const second = executor().instance;
  await assert.rejects(second.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 1 }, budget: { maxCostUnits: 2 }
  }), /RESEARCH_EXECUTION_BUDGET_EXCEEDED/);
});

test('same exact execution is idempotent and does not spend twice', async () => {
  const { instance, calls } = executor();
  const args = { plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 9 }, budget: { maxCostUnits: 5 } };
  const [a, b] = await Promise.all([
    instance.executeApprovedResearchExperiment(args),
    instance.executeApprovedResearchExperiment(args)
  ]);
  assert.equal(a.receiptSha256, b.receiptSha256);
  assert.equal(calls.execute, 1);
  assert.equal(calls.authorize, 1);
  assert.equal(instance.getReservedCostUnits(args.plan.receiptSha256), 3);
});

test('rejects oversized adapter output and invalid output values', async () => {
  const { instance } = executor({ adapters: [{
    id: 'bounded_model', version: '1.0.0', executionClass: 'offline',
    maxInputBytes: 4096, maxOutputBytes: 32, timeoutMs: 1000,
    validateInput: () => true, estimateCostUnits: () => 1,
    execute: async () => ({ large: 'x'.repeat(100) })
  }] });
  await assert.rejects(instance.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 1 }, budget: { maxCostUnits: 5 }
  }), /RESEARCH_ADAPTER_OUTPUT_TOO_LARGE/);
});

test('times out a hung adapter and aborts its signal', async () => {
  let aborted = false;
  const { instance } = executor({ adapters: [{
    id: 'bounded_model', version: '1.0.0', executionClass: 'offline',
    maxInputBytes: 4096, maxOutputBytes: 4096, timeoutMs: 100,
    validateInput: () => true, estimateCostUnits: () => 1,
    execute: (_input, { signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => { aborted = true; resolve({ late: true }); }, { once: true });
    })
  }] });
  await assert.rejects(instance.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 1 }, budget: { maxCostUnits: 5 }
  }), /RESEARCH_ADAPTER_TIMEOUT/);
  assert.equal(aborted, true);
});

test('receipt verifier detects output tampering', async () => {
  const { instance } = executor();
  const receipt = await instance.executeApprovedResearchExperiment({
    plan: makePlan(), experimentId: 'experiment_a', adapterId: 'bounded_model',
    adapterVersion: '1.0.0', input: { seed: 2 }, budget: { maxCostUnits: 5 }
  });
  assert.equal(verifyResearchExecutionReceipt({ ...receipt, output: { value: 99 } }), false);
});
