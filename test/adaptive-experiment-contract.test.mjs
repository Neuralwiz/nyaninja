import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADAPTIVE_EXPERIMENT_SCHEMA, createAdaptiveExperimentContract, verifyAdaptiveExperimentContract
} from '../src/core/adaptive-experiment-contract.mjs';

const binding = Object.freeze({
  missionId: 'mission-01', runId: 'run-01', generation: 3,
  runtimeSessionId: 'browser-session-01', origin: 'https://app.example/',
  adapterId: 'browser.run', adapterDigest: 'a'.repeat(64), environmentDigest: 'b'.repeat(64)
});
const trustedOperations = Object.freeze([
  { id: 'snapshot', capability: 'browser.inspect', available: true, risk: 'read', requiresApproval: false, sideEffect: false },
  { id: 'click', capability: 'browser.interact', available: true, risk: 'write', requiresApproval: true, sideEffect: true }
]);
const proposal = () => ({
  schema: ADAPTIVE_EXPERIMENT_SCHEMA,
  hypothesis: 'The account navigation exposes the expected workspace entry.',
  objective: 'Determine whether the workspace route is reachable without changing account state.',
  preconditions: [{ id: 'origin-ready', statement: 'The owner-authorized application is loaded.', evidence: 'A fresh browser snapshot confirms the origin.' }],
  steps: [
    { id: 'observe', operationId: 'snapshot', args: { maxNodes: 80 }, observe: ['visible navigation', 'current URL'], expected: ['The navigation is captured without mutation.'] }
  ],
  observations: [{ id: 'route-visible', statement: 'A workspace entry is visible.', evidence: 'Accessibility snapshot and screenshot digest.' }],
  falsifiers: [{ id: 'no-entry', statement: 'No workspace entry is present in the observed navigation.', evidence: 'Complete bounded navigation snapshot.' }],
  stopConditions: [{ id: 'origin-change', statement: 'Stop if the active origin changes.', evidence: 'Observed URL origin differs from the bound origin.' }],
  evidenceRequirements: [{ id: 'snapshot-proof', statement: 'Retain the exact browser snapshot receipt.', evidence: 'Mission journal reference and SHA-256 digest.' }],
  budget: { maxActions: 4, maxDurationMs: 30_000, maxObservationBytes: 16_384 }
});

test('compiles open-vocabulary hypotheses into a bounded Mission-bound contract', () => {
  const contract = createAdaptiveExperimentContract({ proposal: proposal(), binding, trustedOperations, now: () => 1000 });
  assert.equal(contract.bindingDigest.length, 64);
  assert.equal(contract.steps[0].capability, 'browser.inspect');
  assert.equal(contract.steps[0].risk, 'read');
  assert.equal(verifyAdaptiveExperimentContract(contract, { binding, trustedOperations, now: () => 1500 }), true);
});

test('rejects a model-invented operation instead of dynamically resolving it', () => {
  const value = proposal();
  value.steps[0].operationId = 'execute-arbitrary-script';
  assert.throws(() => createAdaptiveExperimentContract({ proposal: value, binding, trustedOperations }), {
    message: 'ADAPTIVE_EXPERIMENT_STEP_INVALID'
  });
});

test('takes risk and approval semantics only from the trusted operation manifest', () => {
  const value = proposal();
  value.steps[0].risk = 'read';
  value.steps[0].requiresApproval = false;
  value.steps[0].sideEffect = false;
  value.steps.push({
    id: 'click', operationId: 'click', args: { target: 'workspace' },
    observe: ['navigation changed'], expected: ['Workspace page is visible.']
  });
  const contract = createAdaptiveExperimentContract({ proposal: value, binding, trustedOperations, now: () => 1000 });
  assert.equal(contract.steps[1].risk, 'write');
  assert.equal(contract.steps[1].requiresApproval, true);
  assert.equal(contract.steps[1].sideEffect, true);
});

test('rejects stale, tampered, or differently fenced contracts', () => {
  const contract = createAdaptiveExperimentContract({ proposal: proposal(), binding, trustedOperations, now: () => 1000 });
  assert.equal(verifyAdaptiveExperimentContract(contract, { binding, trustedOperations, now: () => 1000 + 15 * 60_000 + 1 }), false);
  assert.equal(verifyAdaptiveExperimentContract({ ...contract, objective: 'tampered' }, { binding, trustedOperations, now: () => 1001 }), false);
  assert.equal(verifyAdaptiveExperimentContract(contract, {
    binding: { ...binding, generation: 4 }, trustedOperations, now: () => 1001
  }), false);
});

test('invalidates a contract when the trusted operation capability or risk changes', () => {
  const contract = createAdaptiveExperimentContract({ proposal: proposal(), binding, trustedOperations, now: () => 1000 });
  const changed = [{ ...trustedOperations[0], capability: 'browser.admin' }, trustedOperations[1]];
  assert.equal(verifyAdaptiveExperimentContract(contract, { binding, trustedOperations: changed, now: () => 1001 }), false);
});

test('rejects unbounded action and observation budgets', () => {
  const value = proposal();
  value.budget.maxActions = 129;
  assert.throws(() => createAdaptiveExperimentContract({ proposal: value, binding, trustedOperations }), {
    message: 'ADAPTIVE_EXPERIMENT_BUDGET_INVALID'
  });
});

test('uses trusted argument validation before accepting operation inputs', () => {
  assert.throws(() => createAdaptiveExperimentContract({
    proposal: proposal(), binding, trustedOperations,
    validateOperationArgs: () => { throw new Error('schema mismatch'); }
  }), { message: 'ADAPTIVE_EXPERIMENT_STEP_ARGS_INVALID' });
});
