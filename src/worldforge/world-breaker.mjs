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
      !Array.isArray(plan.scenarios) || plan.generatedCount !== plan.scenarios.length ||
      !Number.isInteger(plan.maxScenarios) || plan.maxScenarios < 1 || plan.maxScenarios > 50 ||
      plan.scenarios.length > plan.maxScenarios || plan.scenarios.some(item =>
        !item || typeof item.id !== 'string' || typeof item.label !== 'string' ||
        !Array.isArray(item.events) || item.events.length !== 1) ||
      plan.authority?.worldMutation !== false || plan.authority?.externalEffects !== false ||
      plan.authority?.executionAuthority !== 'none') return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = plan;
  return digest === sha(payload);
}
