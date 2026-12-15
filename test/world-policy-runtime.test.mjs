import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const policyInput = id => ({
  id,
  agents: [{
    id: 'grid-operator', role: 'energy coordinator', priority: 90,
    goals: [{ metric: 'energy.reserve', direction: 'maximize', target: 20, weight: 1 }],
    rules: [{ id: 'low-reserve', metric: 'energy.reserve', operator: 'lt', threshold: 20,
      action: { kind: 'increase_reserve', targetId: 'regional-grid', magnitude: 0.4 } }]
  }]
});

test('WorldForge agent policy sets and proposals share the Mission journal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-policy-runtime' });
  const policySet = await runtime.createWorldPolicySet(policyInput('policy-a'));
  const evaluation = await runtime.evaluateWorldPolicies({
    policySet, observations: { 'energy.reserve': 10 }, generation: 2
  });
  assert.equal(evaluation.decisions.length, 1);
  assert.equal(evaluation.decisions[0].status, 'proposal_only');
  assert.equal(evaluation.authority.actionsExecuted, false);
  assert.equal(evaluation.authority.worldMutated, false);
  const names = runtime.journal.entries.map(entry => entry.name);
  assert.ok(names.includes('cognition.worldforge_policy_set_created'));
  assert.ok(names.includes('cognition.worldforge_policy_evaluated'));
});

test('WorldForge refuses policy sets from another Mission', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-policy-local' });
  const foreign = createNyaNinjaRuntime({ runId: 'worldforge-policy-foreign' });
  const policySet = await foreign.createWorldPolicySet(policyInput('foreign-policy'));
  await assert.rejects(() => runtime.evaluateWorldPolicies({
    policySet, observations: { 'energy.reserve': 1 }
  }), /WORLDFORGE_POLICY_SET_NOT_BOUND_TO_MISSION/);
});

test('WorldForge policy identity cannot silently change within one Mission', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'worldforge-policy-identity' });
  await runtime.createWorldPolicySet(policyInput('stable-policy'));
  await assert.rejects(() => runtime.createWorldPolicySet({
    id: 'stable-policy', agents: [{
      id: 'grid-operator', role: 'energy coordinator', priority: 90, goals: [],
      rules: [{ id: 'different-rule', metric: 'energy.reserve', operator: 'lt', threshold: 5,
        action: { kind: 'increase_reserve', targetId: 'regional-grid', magnitude: 0.4 } }]
    }]
  }), /WORLDFORGE_POLICY_SET_ID_ALREADY_BOUND/);
});
