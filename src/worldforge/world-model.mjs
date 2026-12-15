import { createHash } from 'node:crypto';

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const finite = value => Number.isFinite(value) && value >= 0;

export function createWorldModel(input = {}) {
  if (!input || typeof input !== 'object' || typeof input.id !== 'string' || !ID.test(input.id) ||
      !Number.isInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff ||
      !Number.isInteger(input.horizon) || input.horizon < 1 || input.horizon > 10000 ||
      !Array.isArray(input.resources) || input.resources.length < 1 || input.resources.length > 32 ||
      !Array.isArray(input.nodes) || input.nodes.length < 1 || input.nodes.length > 500 ||
      !Array.isArray(input.flows) || input.flows.length > 2000) {
    throw new Error('WORLDFORGE_MODEL_INPUT_INVALID');
  }
  const resourceIds = new Set();
  const resources = input.resources.map(resource => {
    if (!resource || !ID.test(resource.id ?? '') || resourceIds.has(resource.id) ||
        typeof resource.unit !== 'string' || !resource.unit.trim() || resource.unit.length > 24 ||
        !finite(resource.storageLossPerTick ?? 0) || (resource.storageLossPerTick ?? 0) > 1) {
      throw new Error('WORLDFORGE_RESOURCE_INVALID');
    }
    resourceIds.add(resource.id);
    return { id: resource.id, unit: resource.unit, storageLossPerTick: resource.storageLossPerTick ?? 0 };
  });
  const nodeIds = new Set();
  const normalizeMap = (map, label) => {
    if (map == null) return {};
    if (typeof map !== 'object' || Array.isArray(map)) throw new Error('WORLDFORGE_' + label + '_INVALID');
    const result = {};
    for (const [key, value] of Object.entries(map)) {
      if (!resourceIds.has(key) || !finite(value)) throw new Error('WORLDFORGE_' + label + '_INVALID');
      result[key] = value;
    }
    return result;
  };
  const normalizeVolatilityMap = (map, label, baseMap) => {
    const result = normalizeMap(map, label);
    for (const [key, value] of Object.entries(result)) {
      if (value > 1 || baseMap[key] == null) throw new Error('WORLDFORGE_' + label + '_INVALID');
    }
    return result;
  };
  const nodes = input.nodes.map(node => {
    if (!node || !ID.test(node.id ?? '') || nodeIds.has(node.id)) throw new Error('WORLDFORGE_NODE_INVALID');
    nodeIds.add(node.id);
    return { id: node.id, stocks: normalizeMap(node.stocks, 'STOCKS'),
      production: normalizeMap(node.production, 'PRODUCTION'),
      demand: normalizeMap(node.demand, 'DEMAND'),
      productionVolatility: normalizeVolatilityMap(node.productionVolatility, 'PRODUCTION_VOLATILITY', node.production ?? {}),
      demandVolatility: normalizeVolatilityMap(node.demandVolatility, 'DEMAND_VOLATILITY', node.demand ?? {}),
      capacity: normalizeMap(node.capacity, 'CAPACITY') };
  });
  const flowIds = new Set();
  const flows = input.flows.map(flow => {
    if (!flow || !ID.test(flow.id ?? '') || flowIds.has(flow.id) ||
        !nodeIds.has(flow.from) || !nodeIds.has(flow.to) || flow.from === flow.to ||
        !resourceIds.has(flow.resource) || !finite(flow.rate) ||
        !Number.isFinite(flow.efficiency) || flow.efficiency <= 0 || flow.efficiency > 1) {
      throw new Error('WORLDFORGE_FLOW_INVALID');
    }
    flowIds.add(flow.id);
    return { id: flow.id, from: flow.from, to: flow.to, resource: flow.resource,
      rate: flow.rate, efficiency: flow.efficiency };
  });
  for (const node of nodes) for (const resource of resources) {
    if (node.capacity[resource.id] != null && (node.stocks[resource.id] ?? 0) > node.capacity[resource.id]) {
      throw new Error('WORLDFORGE_INITIAL_CAPACITY_EXCEEDED');
    }
  }
  const payload = { schema: 'nyaninja/worldforge-model/v2', id: input.id, seed: input.seed,
    horizon: input.horizon, resources, nodes, flows,
    constraints: { noArbitraryCode: true, explicitUnits: true, conservationAudited: true,
      boundedSeededVariability: true } };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldModel(model) {
  if (!model || model.schema !== 'nyaninja/worldforge-model/v2' || !HASH.test(model.digest ?? '') ||
      model.constraints?.noArbitraryCode !== true || model.constraints?.explicitUnits !== true ||
      model.constraints?.conservationAudited !== true ||
      model.constraints?.boundedSeededVariability !== true) return false;
  try {
    const rebuilt = createWorldModel({ id: model.id, seed: model.seed, horizon: model.horizon,
      resources: model.resources, nodes: model.nodes, flows: model.flows });
    return rebuilt.digest === model.digest;
  } catch {
    return false;
  }
}
