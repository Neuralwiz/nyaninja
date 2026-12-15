import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldPolicySet, verifyWorldPolicySet, evaluateWorldPolicies, verifyWorldPolicyEvaluation } from '../src/worldforge/world-policy-engine.mjs';

const fixture = () => createWorldPolicySet({
  id: 'regional-coordination',
  agents: [
    { id: 'grid-operator', role: 'energy coordinator', priority: 90,
      goals: [{ metric: 'energy.reserve', direction: 'maximize', target: 20, weight: 1 }],
      rules: [{ id: 'low-reserve', metric: 'energy.reserve', operator: 'lt', threshold: 20,
        action: { kind: 'increase_reserve', targetId: 'regional-grid', magnitude: 0.4 } }] },
    { id: 'community', role: 'local community', priority: 50, goals: [],
      rules: [
        { id: 'share', metric: 'energy.surplus', operator: 'gt', threshold: 10,
          action: { kind: 'increase_reserve', targetId: 'regional-grid', magnitude: 0.2 } },
        { id: 'protect', metric: 'food.security', operator: 'lt', threshold: 30,
          action: { kind: 'protect_population', targetId: 'village', magnitude: 0.5 } }
      ] }
  ]
});

test('policy set is bounded, declarative and tamper evident', () => {
  const policy = fixture();
  assert.equal(verifyWorldPolicySet(policy), true);
  assert.equal(verifyWorldPolicySet({ ...policy, agents: [] }), false);
  assert.throws(() => createWorldPolicySet({ id: 'bad', agents: [{
    id: 'agent', role: 'x', priority: 1, goals: [], rules: [{
      id: 'code', metric: 'energy.reserve', operator: 'lt', threshold: 10,
      action: { kind: 'execute_code', targetId: 'x', magnitude: 1 }
    }]
  }] }), /WORLDFORGE_AGENT_RULE_INVALID/);
});

test('policies produce deterministic proposals from observed metrics only', () => {
  const policySet = fixture();
  const observations = { 'energy.reserve': 10, 'energy.surplus': 20, 'food.security': 10 };
  const first = evaluateWorldPolicies({ policySet, observations, generation: 4 });
  const second = evaluateWorldPolicies({ policySet, observations, generation: 4 });
  assert.equal(first.digest, second.digest);
  assert.equal(verifyWorldPolicyEvaluation(first, policySet), true);
  assert.equal(first.summary.matchedRules, 3);
  assert.equal(first.summary.proposals, 2);
  assert.equal(first.summary.deferredConflicts, 1);
  assert.equal(first.authority.actionsExecuted, false);
  assert.equal(first.authority.worldMutated, false);
  assert.equal(first.decisions.find(item => item.agentId === 'grid-operator').status, 'proposal_only');
  assert.equal(first.goalAssessments[0].status, 'observed');
  assert.equal(first.goalAssessments[0].weightedDeviation, 0.5);
});

test('missing observations do not trigger rules and malformed observations fail closed', () => {
  const policySet = fixture();
  const result = evaluateWorldPolicies({ policySet, observations: {} });
  assert.equal(result.summary.matchedRules, 0);
  assert.equal(result.summary.unknownGoals, 1);
  assert.throws(() => evaluateWorldPolicies({ policySet, observations: { 'energy.reserve': NaN } }),
    /WORLDFORGE_OBSERVATION_INVALID/);
  assert.throws(() => evaluateWorldPolicies({ policySet, observations: {}, generation: -1 }),
    /WORLDFORGE_OBSERVATIONS_INVALID/);
});

test('priority and stable identity resolve conflicting proposals reproducibly', () => {
  const policySet = createWorldPolicySet({ id: 'conflict', agents: [
    { id: 'lower', role: 'lower', priority: 10, goals: [], rules: [{
      id: 'same', metric: 'risk', operator: 'gt', threshold: 0,
      action: { kind: 'reduce_demand', targetId: 'town', magnitude: 0.1 }
    }] },
    { id: 'higher', role: 'higher', priority: 90, goals: [], rules: [{
      id: 'same', metric: 'risk', operator: 'gt', threshold: 0,
      action: { kind: 'reduce_demand', targetId: 'town', magnitude: 0.5 }
    }] }
  ] });
  const result = evaluateWorldPolicies({ policySet, observations: { risk: 1 } });
  assert.equal(result.decisions[0].agentId, 'higher');
  assert.equal(result.decisions[0].status, 'proposal_only');
  assert.equal(result.decisions[1].status, 'deferred_conflict');
});

test('agent decision fan-out is capped and reports omitted proposals', () => {
  const agents = Array.from({ length: 3 }, (_, agentIndex) => ({
    id: 'agent-' + agentIndex, role: 'bounded agent', priority: 50 - agentIndex,
    goals: [], rules: Array.from({ length: 32 }, (_, ruleIndex) => ({
      id: 'rule-' + ruleIndex, metric: 'risk', operator: 'gte', threshold: 0,
      action: { kind: 'protect_population', targetId: 'target-' + agentIndex + '-' + ruleIndex, magnitude: 0.1 }
    }))
  }));
  const policySet = createWorldPolicySet({ id: 'decision-budget', agents });
  const result = evaluateWorldPolicies({ policySet, observations: { risk: 1 } });
  assert.equal(result.decisions.length, 64);
  assert.equal(result.summary.matchedRules, 96);
  assert.equal(result.summary.decisionsOmittedByBudget, 32);
});
