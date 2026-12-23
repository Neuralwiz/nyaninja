import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapabilityGraph, findCapabilityPaths, analyzeCapabilityPrerequisites } from '../src/core/capability-graph.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const maturity = {
  implementation: 'present', integration: 'connected',
  verification: 'passed', deployment: 'unverified'
};
const nodes = [
  { id: 'observe', version: '1.0.0', domain: 'perception', title: 'Observe',
    maturity, inputs: [], outputs: [{ id: 'events', type: 'event' }], evidence: [] },
  { id: 'reason', version: '1.0.0', domain: 'cognition', title: 'Reason',
    maturity, inputs: [{ id: 'events', type: 'event' }], outputs: [{ id: 'signals', type: 'signal' }], evidence: [] },
  { id: 'act', version: '1.0.0', domain: 'execution', title: 'Act',
    maturity, inputs: [{ id: 'signals', type: 'signal' }], outputs: [], evidence: [] }
];
const links = [
  { from: { capability: 'observe', port: 'events' }, to: { capability: 'reason', port: 'events' } },
  { from: { capability: 'reason', port: 'signals' }, to: { capability: 'act', port: 'signals' } }
];

test('capability graph validates typed ports and finds deterministic composable paths', () => {
  const graph = createCapabilityGraph({ capabilities: nodes, connections: links });
  assert.equal(graph.schema, 'nyaninja/capability-graph/v1');
  assert.equal(graph.summary.capabilityCount, 3);
  assert.equal(graph.summary.connectionCount, 2);
  assert.equal(graph.summary.isolatedCount, 0);
  assert.deepEqual(findCapabilityPaths(graph, { from: 'observe', to: 'act' }).paths, [['observe', 'reason', 'act']]);
  assert.equal(graph.authority, 'descriptive_only');
  assert.equal(graph.execution, 'not_performed');
  assert.equal(graph.permissionsChanged, false);
});

test('capability graph rejects incompatible ports, unknown endpoints and duplicate links', () => {
  assert.throws(() => createCapabilityGraph({
    capabilities: nodes,
    connections: [{ from: { capability: 'observe', port: 'events' }, to: { capability: 'act', port: 'missing' } }]
  }), /CAPABILITY_GRAPH_PORT_TYPE_MISMATCH|CAPABILITY_GRAPH_CONNECTION_ENDPOINT_UNKNOWN/);
  assert.throws(() => createCapabilityGraph({ capabilities: nodes, connections: [...links, ...links] }),
    /CAPABILITY_GRAPH_CONNECTION_DUPLICATE/);
  assert.throws(() => createCapabilityGraph({ capabilities: nodes, connections: [
    { from: { capability: 'unknown', port: 'events' }, to: { capability: 'reason', port: 'events' } }
  ] }), /CAPABILITY_GRAPH_CONNECTION_ENDPOINT_UNKNOWN/);
});

test('capability path queries are bounded and reject unknown nodes', () => {
  const graph = createCapabilityGraph({ capabilities: nodes, connections: links });
  assert.throws(() => findCapabilityPaths(graph, { from: 'observe', to: 'act', maxHops: 99 }),
    /CAPABILITY_GRAPH_PATH_QUERY_INVALID/);
  assert.throws(() => findCapabilityPaths(graph, { from: 'missing', to: 'act' }),
    /CAPABILITY_GRAPH_PATH_ENDPOINT_UNKNOWN/);
  const bounded = findCapabilityPaths(graph, { from: 'observe', to: 'act', maxExpansions: 1 });
  assert.equal(bounded.expansions, 1);
  assert.equal(bounded.truncated, true);
  assert.throws(() => findCapabilityPaths({ ...graph, digest: '0'.repeat(64) }, { from: 'observe', to: 'act' }),
    /CAPABILITY_GRAPH_DIGEST_INVALID/);
});

test('runtime exposes the real readiness-to-reality-to-scheduler capability chain without granting authority', () => {
  const runtime = createNyaNinjaRuntime({ runId: 'capability-graph-runtime' });
  const graph = runtime.getCapabilityGraph();
  assert.equal(graph.capabilities.length, 11);
  assert.equal(graph.connections.length, 14);
  assert.deepEqual(findCapabilityPaths(graph, { from: 'cognitive-skill-engine', to: 'agent-loop' }).paths,
    [['cognitive-skill-engine', 'agent-loop'], ['cognitive-skill-engine', 'cognitive-skill-composition', 'agent-loop']]);
  assert.deepEqual(findCapabilityPaths(graph, { from: 'predictive-reality', to: 'agent-loop' }).paths,
    [['predictive-reality', 'agent-loop']]);
  assert.deepEqual(findCapabilityPaths(graph, { from: 'run-journal', to: 'predictive-reality' }).paths[0],
    ['run-journal', 'predictive-reality']);
  assert.deepEqual(findCapabilityPaths(graph, { from: 'mission-posture', to: 'mission-task-scheduler' }).paths,
    [['mission-posture', 'mission-task-scheduler']]);
  assert.deepEqual(findCapabilityPaths(graph, { from: 'agent-loop', to: 'mission-inertia' }).paths,
    [['agent-loop', 'progress-ledger', 'mission-inertia']]);
  const gameFeedback = graph.capabilities.find(node => node.id === 'gameplay-reality-feedback');
  assert.equal(gameFeedback.maturity.integration, 'not_connected');
  assert.equal(graph.summary.isolatedCount, 1);
  assert.equal(graph.summary.unconnectedRequiredInputCount, 3);
  assert.deepEqual(graph.missingRequiredInputs.map(item => item.capability),
    ['gameplay-reality-feedback', 'gameplay-reality-feedback', 'gameplay-reality-feedback']);
  assert.equal(graph.capabilities.find(node => node.id === 'predictive-reality').maturity.integration, 'connected');
  assert.equal(graph.capabilities.every(node => node.maturity.deployment === 'unverified'), true);
  assert.equal(graph.authority, 'descriptive_only');
  assert.equal(graph.execution, 'not_performed');
  assert.equal(graph.permissionsChanged, false);
  assert.match(graph.digest, /^[a-f0-9]{64}$/);
});

test('prerequisite analysis requires all inputs and excludes unverified producers', () => {
  const verified = nodes.map(node => ({ ...node, maturity: { ...node.maturity, deployment: 'verified' } }));
  verified[2].inputs = [...verified[2].inputs, { id: 'approval', type: 'approval' }];
  const graph = createCapabilityGraph({ capabilities: verified, connections: links });
  const blocked = analyzeCapabilityPrerequisites(graph, { target: 'act' });
  assert.equal(blocked.potentiallyReachable, false);
  assert.deepEqual(blocked.unresolvedInputs, ['approval']);
  const ready = analyzeCapabilityPrerequisites(graph, { target: 'act', supplied: [{ capability: 'act', port: 'approval' }] });
  assert.equal(ready.potentiallyReachable, true);
  assert.deepEqual(ready.stages, [['observe'], ['reason'], ['act']]);
  assert.equal(ready.execution, 'not_performed');
  assert.equal(ready.permissionsChanged, false);
  const unverified = createCapabilityGraph({ capabilities: nodes, connections: links });
  assert.equal(analyzeCapabilityPrerequisites(unverified, { target: 'act' }).potentiallyReachable, false);
  assert.throws(() => analyzeCapabilityPrerequisites(graph, { target: 'act', supplied: [{ capability: 'act', port: 'unknown' }] }), /CAPABILITY_GRAPH_SUPPLIED_PORT_UNKNOWN/);
});
test('cyclic prerequisites cannot manufacture their own inputs', () => {
  const a = { ...nodes[1], maturity: { ...maturity, deployment: 'verified' }, inputs: [{id:'in',type:'signal'}], outputs:[{id:'out',type:'signal'}] };
  const b = { ...a, id:'other' };
  const graph = createCapabilityGraph({capabilities:[a,b],connections:[
    {from:{capability:a.id,port:'out'},to:{capability:b.id,port:'in'}},
    {from:{capability:b.id,port:'out'},to:{capability:a.id,port:'in'}}
  ]});
  assert.equal(analyzeCapabilityPrerequisites(graph,{target:a.id}).potentiallyReachable,false);
  assert.equal(analyzeCapabilityPrerequisites(graph,{target:b.id,supplied:[{capability:a.id,port:'in'}]}).potentiallyReachable,true);
});

test('target planning excludes unrelated branches and already supplied dependencies', () => {
  const verified = nodes.map(node => ({...node,maturity:{...node.maturity,deployment:'verified'}}));
  const graph = createCapabilityGraph({capabilities:[...verified,{...verified[0],id:'unrelated'}],connections:links});
  const full = analyzeCapabilityPrerequisites(graph,{target:'act'});
  assert.deepEqual(full.relevantCapabilities,['act','observe','reason']);
  assert.deepEqual(full.stages,[['observe'],['reason'],['act']]);
  const supplied = analyzeCapabilityPrerequisites(graph,{target:'act',supplied:[{capability:'act',port:'signals'}]});
  assert.deepEqual(supplied.relevantCapabilities,['act']);
  assert.deepEqual(supplied.stages,[['act']]);
  assert.equal(supplied.potentiallyReachable,true);
});
test('runtime prerequisite projection does not promote unverified deployment into execution evidence', () => {
  const runtime = createNyaNinjaRuntime({runId:'runtime-prerequisite-projection'});
  const result = runtime.analyzeCapabilityPrerequisites({target:'agent-loop'});
  assert.equal(result.graphDigest,runtime.getCapabilityGraph().digest);
  assert.equal(result.potentiallyReachable,false);
  assert.equal(result.execution,'not_performed');
  assert.equal(result.permissionsChanged,false);
});
