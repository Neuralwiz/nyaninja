import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldExperimentTool } from '../src/core/world-experiment-tool.mjs';

const input = {
  experimentId: 'mission-world-test',
  metric: 'boss_health_remaining',
  maxTicks: 24,
  baseline: { strategy: 'rush', ignitionRule: 'legacy' },
  candidates: [{ id: 'guard-single-use', config: { strategy: 'guard', ignitionRule: 'single-use' } }],
  scenarios: [{ id: 'rapid-ignite', actions: [{ type: 'ignite' }, { type: 'ignite' }, { type: 'wait' }] }],
  discoverySeeds: [1, 2, 3],
  holdoutSeeds: [101, 102]
};

test('Mission world experiment tool returns a verified compact receipt and journals its digest', async () => {
  const events = [];
  const tool = createWorldExperimentTool({ emit: event => events.push(event) });
  assert.equal(tool.name, 'game_world_experiment');
  assert.equal(tool.risk, 'read');
  const result = await tool.execute(input);
  assert.equal(result.status, 'observed');
  assert.equal(result.admission, 'simulation_evidence_only');
  assert.equal(result.causalLesson, 'not_admitted');
  assert.equal(result.armCount, 5);
  assert.equal(result.arms.length, 5);
  assert.match(result.experimentDigest, /^[a-f0-9]{64}$/);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'gameplay.world_experiment_observed');
  assert.equal(events[0].experimentDigest, result.experimentDigest);
});

test('Mission world experiment tool requires the Mission journal emitter', () => {
  assert.throws(() => createWorldExperimentTool(), /WORLD_EXPERIMENT_EMITTER_REQUIRED/);
});
