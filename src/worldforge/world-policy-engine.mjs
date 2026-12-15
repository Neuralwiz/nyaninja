import { createHash } from 'node:crypto';

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ACTIONS = new Set(['reduce_demand', 'increase_reserve', 'restore_flow', 'share_surplus', 'protect_population']);
const OPS = new Set(['lt', 'lte', 'gt', 'gte', 'eq']);
const finite = value => Number.isFinite(value);

function fail(code) { throw new Error(code); }

export function createWorldPolicySet(input = {}) {
  if (!input || typeof input !== 'object' || !ID.test(input.id ?? '') ||
      !Array.isArray(input.agents) || input.agents.length < 1 || input.agents.length > 64) {
    fail('WORLDFORGE_POLICY_SET_INVALID');
  }
  const agentIds = new Set();
  let totalRules = 0;
  const agents = input.agents.map(agent => {
    if (!agent || !ID.test(agent.id ?? '') || agentIds.has(agent.id) ||
        typeof agent.role !== 'string' || !agent.role.trim() || agent.role.length > 80 ||
        !Number.isInteger(agent.priority) || agent.priority < 0 || agent.priority > 100 ||
        !Array.isArray(agent.goals) || agent.goals.length > 16 ||
        !Array.isArray(agent.rules) || agent.rules.length > 32) fail('WORLDFORGE_AGENT_INVALID');
    agentIds.add(agent.id);
    const goalIds = new Set();
    const goals = agent.goals.map(goal => {
      if (!goal || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(goal.metric ?? '') ||
          !['minimize', 'maximize', 'maintain'].includes(goal.direction) ||
          !finite(goal.target) || !finite(goal.weight) || goal.weight <= 0 || goal.weight > 1 ||
          goalIds.has(goal.metric)) fail('WORLDFORGE_AGENT_GOAL_INVALID');
      goalIds.add(goal.metric);
      return { metric: goal.metric, direction: goal.direction, target: goal.target, weight: goal.weight };
    });
    const ruleIds = new Set();
    const rules = agent.rules.map(rule => {
      totalRules++;
      if (!rule || !ID.test(rule.id ?? '') || ruleIds.has(rule.id) ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(rule.metric ?? '') ||
          !OPS.has(rule.operator) || !finite(rule.threshold) ||
          !rule.action || !ACTIONS.has(rule.action.kind) ||
          !ID.test(rule.action.targetId ?? '') ||
          !finite(rule.action.magnitude) || rule.action.magnitude <= 0 || rule.action.magnitude > 1) {
        fail('WORLDFORGE_AGENT_RULE_INVALID');
      }
      ruleIds.add(rule.id);
      return { id: rule.id, metric: rule.metric, operator: rule.operator, threshold: rule.threshold,
        action: { kind: rule.action.kind, targetId: rule.action.targetId, magnitude: rule.action.magnitude } };
    });
    return { id: agent.id, role: agent.role.trim(), priority: agent.priority, goals, rules };
  });
  if (totalRules > 512) fail('WORLDFORGE_POLICY_RULE_BUDGET_EXCEEDED');
  const payload = { schema: 'nyaninja/worldforge-policy-set/v1', id: input.id,
    agents: agents.sort((a, b) => a.id.localeCompare(b.id)),
    limits: { maxAgents: 64, maxRules: 512, maxDecisionsPerEvaluation: 64 },
    constraints: { declarativeOnly: true, noArbitraryCode: true, noPermissionInheritance: true } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldPolicySet(policySet) {
  if (!policySet || policySet.schema !== 'nyaninja/worldforge-policy-set/v1' ||
      !HASH.test(policySet.digest ?? '') || policySet.constraints?.declarativeOnly !== true ||
      policySet.constraints?.noArbitraryCode !== true ||
      policySet.constraints?.noPermissionInheritance !== true) return false;
  try {
    const rebuilt = createWorldPolicySet({ id: policySet.id, agents: policySet.agents });
    return rebuilt.digest === policySet.digest;
  } catch {
    return false;
  }
}

export function evaluateWorldPolicies({ policySet, observations, generation = 0 } = {}) {
  if (!verifyWorldPolicySet(policySet)) fail('WORLDFORGE_POLICY_SET_UNVERIFIED');
  if (!observations || typeof observations !== 'object' || Array.isArray(observations) ||
      Object.keys(observations).length > 512 || !Number.isInteger(generation) ||
      generation < 0 || generation > 100000) fail('WORLDFORGE_OBSERVATIONS_INVALID');
  for (const [key, value] of Object.entries(observations)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(key) || !finite(value)) {
      fail('WORLDFORGE_OBSERVATION_INVALID');
    }
  }
  const goalAssessments = policySet.agents.flatMap(agent => agent.goals.map(goal => {
    if (!Object.hasOwn(observations, goal.metric)) return {
      agentId: agent.id, metric: goal.metric, direction: goal.direction,
      target: goal.target, status: 'unknown', weightedDeviation: null
    };
    const observed = observations[goal.metric];
    const scale = Math.max(1, Math.abs(goal.target));
    const deviation = goal.direction === 'maximize'
      ? Math.max(0, goal.target - observed) / scale
      : goal.direction === 'minimize'
        ? Math.max(0, observed - goal.target) / scale
        : Math.abs(observed - goal.target) / scale;
    return { agentId: agent.id, metric: goal.metric, direction: goal.direction,
      target: goal.target, observed, status: 'observed',
      weightedDeviation: deviation * goal.weight };
  }));
  const candidates = [];
  for (const agent of policySet.agents) {
    for (const rule of agent.rules) {
      if (!Object.hasOwn(observations, rule.metric)) continue;
      const value = observations[rule.metric];
      const matched = rule.operator === 'lt' ? value < rule.threshold
        : rule.operator === 'lte' ? value <= rule.threshold
        : rule.operator === 'gt' ? value > rule.threshold
        : rule.operator === 'gte' ? value >= rule.threshold
        : value === rule.threshold;
      if (matched) candidates.push({ agentId: agent.id, role: agent.role, priority: agent.priority,
        ruleId: rule.id, observedMetric: rule.metric, observedValue: value,
        threshold: rule.threshold, action: { ...rule.action } });
    }
  }
  candidates.sort((a, b) => b.priority - a.priority ||
    a.agentId.localeCompare(b.agentId) || a.ruleId.localeCompare(b.ruleId));
  const maxDecisions = policySet.limits.maxDecisionsPerEvaluation;
  const boundedCandidates = candidates.slice(0, maxDecisions);
  const claimed = new Set();
  const decisions = boundedCandidates.map(candidate => {
    const key = candidate.action.kind + ':' + candidate.action.targetId;
    const conflict = claimed.has(key);
    if (!conflict) claimed.add(key);
    return { ...candidate, status: conflict ? 'deferred_conflict' : 'proposal_only',
      conflictKey: key };
  });
  const payload = { schema: 'nyaninja/worldforge-policy-evaluation/v1',
    policySetDigest: policySet.digest, generation,
    observationDigest: sha(observations), observations: { ...observations },
    goalAssessments, decisions, summary: { evaluatedAgents: policySet.agents.length,
      observedGoals: goalAssessments.filter(item => item.status === 'observed').length,
      unknownGoals: goalAssessments.filter(item => item.status === 'unknown').length,
      matchedRules: candidates.length, decisionsOmittedByBudget: candidates.length - boundedCandidates.length,
      proposals: decisions.filter(item => item.status === 'proposal_only').length,
      deferredConflicts: decisions.filter(item => item.status === 'deferred_conflict').length },
    evidence: { deterministic: true, missingMetricsAreNotInferred: true,
      proposalsRequireSeparateWorldTransition: true, simulationOnly: true, realWorldValidated: false },
    authority: { actionsExecuted: false, worldMutated: false, permissionsGranted: false,
      productionMutation: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldPolicyEvaluation(evaluation, policySet) {
  if (!evaluation || evaluation.schema !== 'nyaninja/worldforge-policy-evaluation/v1' ||
      !verifyWorldPolicySet(policySet) || evaluation.policySetDigest !== policySet.digest ||
      evaluation.authority?.actionsExecuted !== false || evaluation.authority?.worldMutated !== false ||
      evaluation.authority?.permissionsGranted !== false ||
      evaluation.authority?.executionAuthority !== 'none') return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = evaluation;
  return HASH.test(digest ?? '') && sha(payload) === digest;
}
