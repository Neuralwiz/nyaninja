import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { createCapabilityGraph } from './capability-graph.mjs';

export const SYSTEM_CONTEXT_PACKET_SCHEMA = 'nyaninja/system-context-packet/v1';
const MAX_CAPABILITIES = 24;
const MAX_CONNECTIONS = 48;
const sha256 = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

/**
 * Project one immutable Capability Graph into four synchronized views.
 * This is context, not a second registry: every view is derived from the same
 * validated graph digest and retains the graph's evidence/maturity labels.
 */
export function buildSystemContextPacket({
  capabilityGraph,
  focusCapabilityIds = [],
  maxCapabilities = MAX_CAPABILITIES,
  maxConnections = MAX_CONNECTIONS
} = {}) {
  if (!capabilityGraph || !Array.isArray(focusCapabilityIds) ||
      !Number.isSafeInteger(maxCapabilities) || maxCapabilities < 1 || maxCapabilities > MAX_CAPABILITIES ||
      !Number.isSafeInteger(maxConnections) || maxConnections < 1 || maxConnections > MAX_CONNECTIONS) {
    throw new Error('SYSTEM_CONTEXT_PACKET_INPUT_INVALID');
  }
  const graph = createCapabilityGraph({
    capabilities: capabilityGraph.capabilities,
    connections: capabilityGraph.connections
  });
  if (capabilityGraph.digest !== graph.digest) throw new Error('SYSTEM_CONTEXT_PACKET_GRAPH_DIGEST_INVALID');

  const known = new Set(graph.capabilities.map(item => item.id));
  const focus = [...new Set(focusCapabilityIds.filter(id => typeof id === 'string'))].sort();
  const unknownFocus = focus.filter(id => !known.has(id));
  const selectedIds = focus.length
    ? new Set(focus.filter(id => known.has(id)))
    : new Set(graph.capabilities.slice(0, maxCapabilities).map(item => item.id));
  // Include immediate neighbors of explicitly focused capabilities so agents can see
  // the bridge into and out of their assigned subsystem.
  if (focus.length) {
    const anchors = new Set(selectedIds);
    for (const edge of graph.connections) {
      if (anchors.has(edge.from.capability)) selectedIds.add(edge.to.capability);
      if (anchors.has(edge.to.capability)) selectedIds.add(edge.from.capability);
    }
  }
  const focusSet = new Set(focus);
  const candidates = graph.capabilities.filter(item => selectedIds.has(item.id));
  // Preserve explicit focus before optional neighbors when the context is bounded.
  const selected = [...candidates.filter(item => focusSet.has(item.id)),
    ...candidates.filter(item => !focusSet.has(item.id))].slice(0, maxCapabilities);
  const includedIds = new Set(selected.map(item => item.id));
  const connections = graph.connections.filter(edge =>
    includedIds.has(edge.from.capability) && includedIds.has(edge.to.capability));
  const includedConnections = connections.slice(0, maxConnections);
  const missingRequiredInputs = graph.missingRequiredInputs.filter(item => includedIds.has(item.capability));
  // Rank observed structural gaps, not hypothetical failures. Downstream reach
  // is a topology hint, not proof of runtime impact or permission to repair.
  const adjacency = new Map(graph.capabilities.map(item => [item.id, new Set()]));
  for (const edge of graph.connections) adjacency.get(edge.from.capability).add(edge.to.capability);
  const downstreamCount = id => {
    const seen = new Set([id]), queue = [id];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      for (const next of adjacency.get(queue[cursor])) {
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    return seen.size - 1;
  };
  const observations = graph.capabilities.flatMap(item => {
    const missingInputs = graph.missingRequiredInputs.filter(input => input.capability === item.id);
    const reasons = [];
    if (missingInputs.length) reasons.push('required_input_unconnected');
    if (item.maturity.implementation !== 'present') reasons.push('implementation_incomplete');
    if (item.maturity.integration !== 'connected') reasons.push('integration_incomplete');
    if (item.maturity.verification === 'failed') reasons.push('verification_failed');
    if (!reasons.length) return [];
    return [{ capabilityId: item.id, reasons, missingInputs,
      downstreamCapabilityCount: downstreamCount(item.id),
      sourceRefs: item.evidence.filter(e => e.kind === 'source').map(e => e.ref) }];
  }).sort((a, b) =>
    Number(b.reasons.includes('verification_failed')) - Number(a.reasons.includes('verification_failed')) ||
    b.downstreamCapabilityCount - a.downstreamCapabilityCount ||
    b.missingInputs.length - a.missingInputs.length ||
    a.capabilityId.localeCompare(b.capabilityId));
  const payload = {
    schema: SYSTEM_CONTEXT_PACKET_SCHEMA,
    source: { schema: graph.schema, digest: graph.digest },
    scope: {
      mode: focus.length ? 'focused_with_neighbors' : 'runtime_overview',
      focusCapabilityIds: focus.filter(id => known.has(id)),
      unknownFocusCapabilityIds: unknownFocus,
      capabilityCount: selected.length,
      omittedCapabilityCount: graph.capabilities.length - selected.length,
      connectionCount: includedConnections.length,
      omittedConnectionCount: graph.connections.length - includedConnections.length
    },
    structureMap: selected.map(item => ({
      id: item.id, version: item.version, domain: item.domain, title: item.title,
      implementation: item.maturity.implementation,
      sourceRefs: item.evidence.filter(e => e.kind === 'source').map(e => e.ref)
    })),
    flowMap: includedConnections.map(edge => ({
      from: edge.from, to: edge.to, type: edge.type, evidence: edge.evidence
    })),
    capabilityMap: selected.map(item => ({
      id: item.id, version: item.version, domain: item.domain, title: item.title,
      description: item.description, inputs: item.inputs, outputs: item.outputs,
      maturity: item.maturity, evidence: item.evidence
    })),
    observationPriorities: {
      basis: 'declared_graph_maturity_and_downstream_reach',
      totalCount: observations.length,
      omittedCount: Math.max(0, observations.length - maxCapabilities),
      entries: observations.slice(0, maxCapabilities),
      authority: 'descriptive_only',
      runtimeImpact: 'not_verified'
    },
    integrityMap: {
      missingRequiredInputs,
      missingRequiredInputCount: missingRequiredInputs.length,
      totalMissingRequiredInputCount: graph.summary.unconnectedRequiredInputCount,
      isolatedCapabilityIds: selected
        .filter(item => !graph.connections.some(edge =>
          edge.from.capability === item.id || edge.to.capability === item.id))
        .map(item => item.id),
      unverifiedCapabilityIds: selected
        .filter(item => item.maturity.verification !== 'passed').map(item => item.id),
      deploymentUnverifiedCapabilityIds: selected
        .filter(item => ['unverified', 'not_deployed'].includes(item.maturity.deployment))
        .map(item => item.id),
      graphIntegrity: 'validated_digest_and_typed_edges',
      runtimeExecution: 'not_performed'
    },
    authority: 'descriptive_only',
    permissionsChanged: false,
    execution: 'not_performed'
  };
  return Object.freeze({ ...payload, digest: sha256(payload) });
}
