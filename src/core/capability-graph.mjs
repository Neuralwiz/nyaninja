import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const CAPABILITY_GRAPH_SCHEMA = 'nyaninja/capability-graph/v1';
const ID = /^[a-z][a-z0-9._:-]{0,119}$/;
const IMPLEMENTATION = new Set(['present', 'partial', 'absent']);
const INTEGRATION = new Set(['connected', 'partial', 'not_connected']);
const VERIFICATION = new Set(['passed', 'failed', 'not_run', 'unknown']);
const DEPLOYMENT = new Set(['verified', 'unverified', 'not_deployed', 'not_applicable']);
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function validatePort(port, capabilityId, direction) {
  if (!isRecord(port) || typeof port.id !== 'string' || !ID.test(port.id) ||
      typeof port.type !== 'string' || !ID.test(port.type)) {
    fail('CAPABILITY_GRAPH_PORT_INVALID:' + capabilityId + ':' + direction);
  }
  return Object.freeze({ id: port.id, type: port.type, required: port.required !== false });
}

function validateCapability(row, index) {
  if (!isRecord(row) || typeof row.id !== 'string' || !ID.test(row.id) ||
      typeof row.version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(row.version) ||
      typeof row.domain !== 'string' || !ID.test(row.domain) ||
      typeof row.title !== 'string' || !row.title.trim() || row.title.length > 120 ||
      !isRecord(row.maturity) ||
      !IMPLEMENTATION.has(row.maturity.implementation) ||
      !INTEGRATION.has(row.maturity.integration) ||
      !VERIFICATION.has(row.maturity.verification) ||
      !DEPLOYMENT.has(row.maturity.deployment) ||
      !Array.isArray(row.inputs) || !Array.isArray(row.outputs) ||
      !Array.isArray(row.evidence) || row.evidence.length > 12) {
    fail('CAPABILITY_GRAPH_CAPABILITY_INVALID:' + index);
  }
  const inputs = row.inputs.map(port => validatePort(port, row.id, 'input'));
  const outputs = row.outputs.map(port => validatePort(port, row.id, 'output'));
  for (const list of [inputs, outputs]) {
    if (new Set(list.map(port => port.id)).size !== list.length) {
      fail('CAPABILITY_GRAPH_PORT_DUPLICATE:' + row.id);
    }
  }
  const evidence = row.evidence.map(item => {
    if (!isRecord(item) || !['source', 'test', 'ci', 'deployment'].includes(item.kind) ||
        typeof item.ref !== 'string' || !item.ref.trim() || item.ref.length > 240) {
      fail('CAPABILITY_GRAPH_EVIDENCE_INVALID:' + row.id);
    }
    return Object.freeze({ kind: item.kind, ref: item.ref });
  });
  return Object.freeze({
    id: row.id, version: row.version, domain: row.domain, title: row.title.trim(),
    description: typeof row.description === 'string' ? row.description.slice(0, 500) : '',
    maturity: Object.freeze({ ...row.maturity }),
    inputs: Object.freeze(inputs), outputs: Object.freeze(outputs),
    evidence: Object.freeze(evidence)
  });
}

function validateConnection(connection, capabilities) {
  if (!isRecord(connection) || !isRecord(connection.from) || !isRecord(connection.to)) {
    fail('CAPABILITY_GRAPH_CONNECTION_INVALID');
  }
  const from = capabilities.get(connection.from.capability);
  const to = capabilities.get(connection.to.capability);
  if (!from || !to || typeof connection.from.port !== 'string' || typeof connection.to.port !== 'string') {
    fail('CAPABILITY_GRAPH_CONNECTION_ENDPOINT_UNKNOWN');
  }
  const output = from.outputs.find(port => port.id === connection.from.port);
  const input = to.inputs.find(port => port.id === connection.to.port);
  if (!output || !input || output.type !== input.type) fail('CAPABILITY_GRAPH_PORT_TYPE_MISMATCH');
  return Object.freeze({
    from: Object.freeze({ capability: from.id, port: output.id }),
    to: Object.freeze({ capability: to.id, port: input.id }),
    type: output.type,
    evidence: typeof connection.evidence === 'string' ? connection.evidence.slice(0, 240) : null
  });
}

/**
 * A typed, evidence-labelled map of capabilities and their real data-flow links.
 * It describes composition; it never invokes capabilities, authorizes tools,
 * changes readiness or turns an unverified edge into a proof.
 */
export function createCapabilityGraph({ capabilities = [], connections = [] } = {}) {
  if (!Array.isArray(capabilities) || capabilities.length > 128 ||
      !Array.isArray(connections) || connections.length > 512) {
    fail('CAPABILITY_GRAPH_INPUT_INVALID');
  }
  const nodes = capabilities.map(validateCapability);
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size !== nodes.length) fail('CAPABILITY_GRAPH_CAPABILITY_DUPLICATE');
  const edges = connections.map(connection => validateConnection(connection, byId));
  const edgeKeys = edges.map(edge => edge.from.capability + ':' + edge.from.port + '>' + edge.to.capability + ':' + edge.to.port);
  if (new Set(edgeKeys).size !== edgeKeys.length) fail('CAPABILITY_GRAPH_CONNECTION_DUPLICATE');
  const orderedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const orderedEdges = [...edges].sort((a, b) =>
    edgeKeysForSort(a).localeCompare(edgeKeysForSort(b)));
  const payload = { schema: CAPABILITY_GRAPH_SCHEMA, capabilities: orderedNodes, connections: orderedEdges };
  const incoming = new Set(orderedEdges.map(edge => edge.to.capability));
  const outgoing = new Set(orderedEdges.map(edge => edge.from.capability));
  const connectedInputs = new Set(orderedEdges.map(edge => edge.to.capability + ':' + edge.to.port));
  const missingRequiredInputs = orderedNodes.flatMap(node => node.inputs
    .filter(port => port.required && !connectedInputs.has(node.id + ':' + port.id))
    .map(port => Object.freeze({ capability: node.id, port: port.id, type: port.type })));
  return Object.freeze({
    ...payload,
    digest: digest(payload),
    missingRequiredInputs: Object.freeze(missingRequiredInputs),
    summary: Object.freeze({
      capabilityCount: orderedNodes.length,
      connectionCount: orderedEdges.length,
      connectedCount: orderedNodes.filter(node => incoming.has(node.id) || outgoing.has(node.id)).length,
      isolatedCount: orderedNodes.filter(node => !incoming.has(node.id) && !outgoing.has(node.id)).length,
      unconnectedRequiredInputCount: missingRequiredInputs.length,
      unverifiedCount: orderedNodes.filter(node => node.maturity.verification !== 'passed').length,
      deploymentUnverifiedCount: orderedNodes.filter(node =>
        node.maturity.deployment === 'unverified' || node.maturity.deployment === 'not_deployed').length
    }),
    authority: 'descriptive_only',
    execution: 'not_performed',
    permissionsChanged: false
  });
}

function edgeKeysForSort(edge) {
  return edge.from.capability + ':' + edge.from.port + '>' + edge.to.capability + ':' + edge.to.port;
}

/** Find bounded, deterministic data-flow paths between capability IDs. */
export function findCapabilityPaths(graph, {
  from, to, maxHops = 8, maxPaths = 5, maxExpansions = 4096
} = {}) {
  if (!isRecord(graph) || graph.schema !== CAPABILITY_GRAPH_SCHEMA ||
      !Array.isArray(graph.capabilities) || !Array.isArray(graph.connections) ||
      typeof from !== 'string' || typeof to !== 'string' ||
      !Number.isSafeInteger(maxHops) || maxHops < 1 || maxHops > 16 ||
      !Number.isSafeInteger(maxPaths) || maxPaths < 1 || maxPaths > 20 ||
      !Number.isSafeInteger(maxExpansions) || maxExpansions < 1 || maxExpansions > 20_000) {
    fail('CAPABILITY_GRAPH_PATH_QUERY_INVALID');
  }
  const validated = createCapabilityGraph({
    capabilities: graph.capabilities, connections: graph.connections
  });
  if (graph.digest !== validated.digest) fail('CAPABILITY_GRAPH_DIGEST_INVALID');
  const ids = new Set(validated.capabilities.map(node => node.id));
  if (!ids.has(from) || !ids.has(to)) fail('CAPABILITY_GRAPH_PATH_ENDPOINT_UNKNOWN');
  if (from === to) return Object.freeze({ paths: Object.freeze([[from]]), truncated: false, expansions: 0 });
  const adjacency = new Map();
  for (const edge of validated.connections) {
    const list = adjacency.get(edge.from.capability) ?? [];
    list.push(edge.to.capability);
    adjacency.set(edge.from.capability, list);
  }
  for (const list of adjacency.values()) list.sort();
  const paths = [];
  const queue = [[from]];
  let cursor = 0;
  let expansions = 0;
  while (cursor < queue.length && paths.length < maxPaths && expansions < maxExpansions) {
    const path = queue[cursor++];
    if (path.length - 1 >= maxHops) continue;
    for (const next of adjacency.get(path.at(-1)) ?? []) {
      if (expansions >= maxExpansions) break;
      expansions++;
      if (path.includes(next)) continue;
      const candidate = [...path, next];
      if (next === to) paths.push(Object.freeze(candidate));
      else queue.push(candidate);
      if (paths.length >= maxPaths) break;
    }
  }
  return Object.freeze({
    paths: Object.freeze(paths),
    truncated: cursor < queue.length || paths.length >= maxPaths && cursor < queue.length,
    expansions
  });
}

/** Describe unresolved required ports for a target using only explicitly supplied
 * input ports and upstream outputs of verified, connected capabilities.
 * This is a planning projection, not evidence that any operation has executed. */
export function analyzeCapabilityPrerequisites(graph, { target, supplied = [] } = {}) {
  const validated = createCapabilityGraph({ capabilities: graph?.capabilities, connections: graph?.connections });
  if (graph?.digest !== validated.digest) fail('CAPABILITY_GRAPH_DIGEST_INVALID');
  const nodes = new Map(validated.capabilities.map(node => [node.id, node]));
  if (!nodes.has(target) || !Array.isArray(supplied) || supplied.length > 512) fail('CAPABILITY_GRAPH_PREREQUISITE_QUERY_INVALID');
  const key = (capability, port) => JSON.stringify([capability, port]);
  const available = new Set();
  for (const item of supplied) {
    if (!nodes.get(item?.capability)?.inputs.some(port => port.id === item.port)) fail('CAPABILITY_GRAPH_SUPPLIED_PORT_UNKNOWN');
    available.add(key(item.capability, item.port));
  }
  // Walk backwards only through required, unsupplied ports. Unrelated
  // capabilities must not inflate a target's hypothetical execution plan.
  const relevant = new Set([target]);
  const pending = [target];
  const incoming = new Map();
  for (const edge of validated.connections) {
    const list = incoming.get(edge.to.capability) ?? [];
    list.push(edge);
    incoming.set(edge.to.capability, list);
  }
  for (let cursor = 0; cursor < pending.length; cursor++) {
    const id = pending[cursor];
    const requiredPorts = new Set(nodes.get(id).inputs.filter(port => port.required && !available.has(key(id, port.id))).map(port => port.id));
    for (const edge of incoming.get(id) ?? []) {
      if (!requiredPorts.has(edge.to.port) || relevant.has(edge.from.capability)) continue;
      relevant.add(edge.from.capability);
      pending.push(edge.from.capability);
    }
  }
  const reachable = new Set();
  const stages = [];
  for (let round = 0; round < nodes.size; round++) {
    const stage = validated.capabilities.filter(node => relevant.has(node.id) && !reachable.has(node.id) &&
      node.maturity.implementation === 'present' && node.maturity.integration === 'connected' &&
      node.maturity.verification === 'passed' &&
      ['verified', 'not_applicable'].includes(node.maturity.deployment) &&
      node.inputs.every(port => !port.required || available.has(key(node.id, port.id))));
    if (!stage.length) break;
    stages.push(Object.freeze(stage.map(node => node.id)));
    for (const node of stage) reachable.add(node.id);
    for (const edge of validated.connections) {
      if (reachable.has(edge.from.capability)) available.add(key(edge.to.capability, edge.to.port));
    }
  }
  const node = nodes.get(target);
  const blockers = [...relevant].sort().filter(id => !reachable.has(id)).map(id => {
    const candidate = nodes.get(id);
    const maturity = candidate.maturity;
    const reasons = [];
    if (maturity.implementation !== 'present') reasons.push('implementation_incomplete');
    if (maturity.integration !== 'connected') reasons.push('integration_incomplete');
    if (maturity.verification !== 'passed') reasons.push('verification_missing_or_failed');
    if (!['verified', 'not_applicable'].includes(maturity.deployment)) reasons.push('deployment_unverified');
    const missing = candidate.inputs.filter(port => port.required && !available.has(key(id, port.id))).map(port => port.id);
    if (missing.length) reasons.push('required_inputs_unresolved');
    const inputDependencies = missing.map(port => {
      const producers = [...new Set((incoming.get(id) ?? []).filter(edge => edge.to.port === port).map(edge => edge.from.capability))].sort();
      return Object.freeze({ port, producers: Object.freeze(producers),
        status: producers.length ? 'upstream_unresolved' : 'external_input_required' });
    });
    return Object.freeze({ capability: id, reasons: Object.freeze(reasons), unresolvedInputs: Object.freeze(missing),
      inputDependencies: Object.freeze(inputDependencies),
      hasLocalBlocker: reasons.some(reason => reason !== 'required_inputs_unresolved') ||
        inputDependencies.some(input => input.status === 'external_input_required') });
  });
  return Object.freeze({ target, graphDigest: validated.digest,
    blockers: Object.freeze(blockers),
    potentiallyReachable: reachable.has(target),
    unresolvedInputs: Object.freeze(node.inputs.filter(port => port.required && !available.has(key(target, port.id))).map(port => port.id)),
    relevantCapabilities: Object.freeze([...relevant].sort()),
    stages: Object.freeze(stages), authority: 'descriptive_only', execution: 'not_performed', permissionsChanged: false });
}
