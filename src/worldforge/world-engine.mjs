import { createHash } from 'node:crypto';
import { verifyWorldModel } from './world-model.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const EPSILON = 1e-9;

function validateScenario(scenario, horizon, nodeIds, flowIds) {
  if (scenario == null) return [];
  if (!Array.isArray(scenario.events) || scenario.events.length > 2000) throw new Error('WORLDFORGE_SCENARIO_INVALID');
  const ids = new Set();
  const targetEvents = new Set();
  return scenario.events.map(event => {
    if (!event || typeof event.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(event.id) ||
        ids.has(event.id) || !Number.isInteger(event.tick) || event.tick < 0 || event.tick >= horizon ||
        !['production_multiplier', 'demand_multiplier', 'flow_disabled'].includes(event.kind) ||
        typeof event.targetId !== 'string' ||
        (event.kind === 'flow_disabled' ? !flowIds.has(event.targetId) : !nodeIds.has(event.targetId)) ||
        (event.kind === 'flow_disabled' ? typeof event.value !== 'boolean'
          : (!Number.isFinite(event.value) || event.value < 0 || event.value > 10))) {
      throw new Error('WORLDFORGE_SCENARIO_EVENT_INVALID');
    }
    const targetKey = event.tick + ':' + event.kind + ':' + event.targetId;
    if (targetEvents.has(targetKey)) throw new Error('WORLDFORGE_SCENARIO_TARGET_CONFLICT');
    ids.add(event.id);
    targetEvents.add(targetKey);
    return { id: event.id, tick: event.tick, kind: event.kind, targetId: event.targetId, value: event.value };
  }).sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
}

function seededUnit(seed, tick, nodeId, resourceId, channel) {
  const key = seed + ':' + tick + ':' + nodeId + ':' + resourceId + ':' + channel;
  let state = 2166136261;
  for (let index = 0; index < key.length; index++) {
    state ^= key.charCodeAt(index);
    state = Math.imul(state, 16777619);
  }
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) / 4294967296;
}

function variabilityFactor(seed, tick, nodeId, resourceId, channel, volatility) {
  if (!volatility) return 1;
  return 1 + ((seededUnit(seed, tick, nodeId, resourceId, channel) * 2) - 1) * volatility;
}

export function simulateWorld({ model, scenario = null, maxTicks = 10000 } = {}) {
  if (!verifyWorldModel(model)) throw new Error('WORLDFORGE_MODEL_UNVERIFIED');
  if (!Number.isInteger(maxTicks) || maxTicks < 1 || maxTicks > 10000) throw new Error('WORLDFORGE_TICK_BUDGET_INVALID');
  const horizon = Math.min(model.horizon, maxTicks);
  const nodeIds = new Set(model.nodes.map(node => node.id));
  const flowIds = new Set(model.flows.map(flow => flow.id));
  const events = validateScenario(scenario, model.horizon, nodeIds, flowIds);
  const resources = new Map(model.resources.map(item => [item.id, item]));
  const nodes = new Map([...model.nodes].sort((a, b) => a.id.localeCompare(b.id))
    .map(node => [node.id, structuredClone(node)]));
  const flows = model.flows.map(flow => ({ ...flow })).sort((a, b) => a.id.localeCompare(b.id));
  const ledger = [];
  let totalUnmetDemand = 0, totalSpill = 0, totalLoss = 0;
  for (let tick = 0; tick < horizon; tick++) {
    const before = Object.fromEntries([...resources.keys()].map(id => [id,
      [...nodes.values()].reduce((sum, node) => sum + (node.stocks[id] ?? 0), 0)]));
    const accounting = Object.fromEntries([...resources.keys()].map(id => [id,
      { before: before[id], produced: 0, consumed: 0, transferLoss: 0, storageLoss: 0, spilled: 0, after: 0 }]));
    const tickEvents = events.filter(event => event.tick === tick);
    const productionFactors = new Map(), demandFactors = new Map(), disabledFlows = new Set();
    for (const event of tickEvents) {
      if (event.kind === 'production_multiplier') productionFactors.set(event.targetId, event.value);
      if (event.kind === 'demand_multiplier') demandFactors.set(event.targetId, event.value);
      if (event.kind === 'flow_disabled' && event.value) disabledFlows.add(event.targetId);
    }
    for (const node of nodes.values()) for (const [resourceId, base] of Object.entries(node.production)) {
      const stochastic = variabilityFactor(model.seed, tick, node.id, resourceId, 'production',
        node.productionVolatility?.[resourceId] ?? 0);
      const amount = base * stochastic * (productionFactors.get(node.id) ?? 1);
      const capacity = node.capacity[resourceId] ?? Infinity;
      const room = Math.max(0, capacity - (node.stocks[resourceId] ?? 0));
      const accepted = Math.min(amount, room);
      node.stocks[resourceId] = (node.stocks[resourceId] ?? 0) + accepted;
      accounting[resourceId].produced += accepted;
      accounting[resourceId].spilled += amount - accepted;
    }
    for (const flow of flows) {
      if (disabledFlows.has(flow.id)) continue;
      const source = nodes.get(flow.from), target = nodes.get(flow.to), resourceId = flow.resource;
      const available = source.stocks[resourceId] ?? 0;
      const moved = Math.min(available, flow.rate);
      const delivered = moved * flow.efficiency;
      const capacity = target.capacity[resourceId] ?? Infinity;
      const accepted = Math.min(delivered, Math.max(0, capacity - (target.stocks[resourceId] ?? 0)));
      source.stocks[resourceId] = available - moved;
      target.stocks[resourceId] = (target.stocks[resourceId] ?? 0) + accepted;
      accounting[resourceId].transferLoss += moved - delivered;
      accounting[resourceId].spilled += delivered - accepted;
    }
    for (const node of nodes.values()) for (const [resourceId, base] of Object.entries(node.demand)) {
      const stochastic = variabilityFactor(model.seed, tick, node.id, resourceId, 'demand',
        node.demandVolatility?.[resourceId] ?? 0);
      const demand = base * stochastic * (demandFactors.get(node.id) ?? 1);
      const available = node.stocks[resourceId] ?? 0;
      const consumed = Math.min(available, demand);
      node.stocks[resourceId] = available - consumed;
      accounting[resourceId].consumed += consumed;
      totalUnmetDemand += demand - consumed;
    }
    for (const node of nodes.values()) for (const resource of resources.values()) {
      const id = resource.id, lossRate = resource.storageLossPerTick;
      const available = node.stocks[id] ?? 0;
      const loss = available * lossRate;
      node.stocks[id] = available - loss;
      accounting[id].storageLoss += loss;
    }
    for (const id of resources.keys()) {
      const row = accounting[id];
      row.after = [...nodes.values()].reduce((sum, node) => sum + (node.stocks[id] ?? 0), 0);
      const expected = row.before + row.produced - row.consumed - row.transferLoss - row.storageLoss - row.spilled;
      if (Math.abs(expected - row.after) > EPSILON * Math.max(1, expected, row.after)) {
        throw new Error('WORLDFORGE_CONSERVATION_VIOLATION:' + id);
      }
      totalSpill += row.spilled;
      totalLoss += row.transferLoss + row.storageLoss;
    }
    const stocks = [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)).map(node => ({
      nodeId: node.id, stocks: { ...node.stocks }
    }));
    ledger.push({ tick, accounting, stocks, eventIds: tickEvents.map(event => event.id) });
  }
  const payload = { schema: 'nyaninja/worldforge-run/v1', modelDigest: model.digest,
    scenarioDigest: sha(events), seed: model.seed, ticksCompleted: horizon, ledger,
    metrics: { unmetDemand: totalUnmetDemand, spill: totalSpill, losses: totalLoss,
      finalStocks: ledger.at(-1)?.stocks ?? [] },
    evidence: { deterministicTransition: true, perResourceConservationChecked: true,
      seededVariabilityConfigured: model.nodes.some(node =>
        Object.entries(node.productionVolatility ?? {}).some(([id, value]) => value > 0 && (node.production?.[id] ?? 0) > 0) ||
        Object.entries(node.demandVolatility ?? {}).some(([id, value]) => value > 0 && (node.demand?.[id] ?? 0) > 0)),
      simulationOnly: true, realWorldValidated: false },
    authority: { externalEffects: false, productionMutation: false, executionAuthority: 'none' } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}
