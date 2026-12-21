import test from 'node:test';
import assert from 'node:assert/strict';
import { createDungeonGraph, inspectDungeonTopology, validateDungeonGraph } from '../src/core/game-dungeon-graph.mjs';

test('created dungeon graphs stay connected and keep locked gates keyed', () => {
  const graph = createDungeonGraph({ seed: 7, landmarks: ['Askaltaret', 'Benhålan', 'Skattkammaren'], boss: 'Gravväktaren' });
  const result = validateDungeonGraph(graph);
  assert.equal(result.valid, true);
  assert.equal(graph.startRoomId, 'entrance');
  assert.equal(graph.bossRoomId, 'boss');
  assert.ok(graph.edges.some(edge => edge.kind === 'locked_gate' && edge.requiresKey === 'ash_seal'));
});

test('missing dungeon graphs stay not_run and invalid graphs fail closed', () => {
  assert.equal(inspectDungeonTopology(null).status, 'not_run');
  assert.equal(inspectDungeonTopology('{').status, 'failed');
  const broken = createDungeonGraph();
  broken.edges = broken.edges.filter(edge => edge.to !== 'boss' && edge.from !== 'boss');
  assert.equal(inspectDungeonTopology(broken).status, 'failed');
  assert.equal(inspectDungeonTopology(createDungeonGraph()).status, 'topology_valid');
});
