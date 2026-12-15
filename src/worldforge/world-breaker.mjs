import { createHash } from 'node:crypto';
import { verifyWorldModel } from './world-model.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Creates bounded, declarative stress scenarios; never executes model-authored code. */
export function createWorldBreakPlan({ model, maxScenarios = 12 } = {}) {
  if (!verifyWorldModel(model)) throw new Error('WORLDFORGE_MODEL_UNVERIFIED');
  if (!Number.isInteger(maxScenarios) || maxScenarios < 1 || maxScenarios > 50) throw new Error('WORLDFORGE_BREAK_BUDGET_INVALID');
  const scenarios = [];
  const add = (kind, targetId, value, tick) => {
    if (scenarios.length >= maxScenarios) return;
    const id = 'stress-' + String(scenarios.length + 1).padStart(3, '0');
    scenarios.push({ id, label: kind + ':' + targetId, events: [{ id: id + '-event',
      tick, kind, targetId, value }] });
  };
  for (const node of model.nodes) {
    if (Object.keys(node.production).length) add('production_multiplier', node.id, 0, Math.floor(model.horizon / 3));
    if (Object.keys(node.demand).length) add('demand_multiplier', node.id, 2, Math.floor(model.horizon / 3));
  }
  for (const flow of model.flows) add('flow_disabled', flow.id, true, Math.floor(model.horizon / 3));
  if (scenarios.length < maxScenarios && model.nodes.length > 1) {
    const producer = model.nodes.find(node => Object.keys(node.production).length);
    if (producer) add('production_multiplier', producer.id, 0.25, Math.floor(model.horizon / 2));
  }
  const payload = { schema: 'nyaninja/worldforge-break-plan/v1', modelDigest: model.digest,
    scenarios, maxScenarios, generatedCount: scenarios.length,
    evidence: { adversarialHypothesesNotPredictions: true, exhaustiveCoverage: false },
    authority: { worldMutation: false, externalEffects: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldBreakPlan(plan) {
  if (!plan || plan.schema !== 'nyaninja/worldforge-break-plan/v1' ||
      !/^[a-f0-9]{64}$/.test(plan.modelDigest ?? '') ||
      !Array.isArray(plan.scenarios) || plan.generatedCount !== plan.scenarios.length ||
      !Number.isInteger(plan.maxScenarios) || plan.maxScenarios < 1 || plan.maxScenarios > 50 ||
      plan.scenarios.length > plan.maxScenarios ||
      new Set(plan.scenarios.map(item => item?.id)).size !== plan.scenarios.length ||
      plan.scenarios.some(item => !item || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(item.id ?? '') ||
        typeof item.label !== 'string' || !item.label.trim() || item.label.length > 160 ||
        !Array.isArray(item.events) || item.events.length !== 1 ||
        !item.events[0] || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(item.events[0].id ?? '') ||
        !Number.isInteger(item.events[0].tick) || item.events[0].tick < 0 ||
        !['production_multiplier', 'demand_multiplier', 'flow_disabled'].includes(item.events[0].kind) ||
        typeof item.events[0].targetId !== 'string' ||
        (item.events[0].kind === 'flow_disabled'
          ? typeof item.events[0].value !== 'boolean'
          : !Number.isFinite(item.events[0].value) || item.events[0].value < 0 || item.events[0].value > 10)) ||
      plan.authority?.worldMutation !== false || plan.authority?.externalEffects !== false ||
      plan.authority?.executionAuthority !== 'none') return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = plan;
  return digest === sha(payload);
}
