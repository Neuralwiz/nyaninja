import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerceptionExperimentTool } from '../src/core/perception-experiment-tool.mjs';

const input = {
  experimentId: 'perception-smoke',
  trials: [
    { id: 'ambiguous', hypotheses: ['cat','dog'], truth: 'cat', prior: { cat: 0.5, dog: 0.5 }, likelihood: { cat: 0.6, dog: 0.4 } },
    { id: 'prior-conflict', hypotheses: ['left','right'], truth: 'right', prior: { left: 0.9, right: 0.1 }, likelihood: { left: 0.2, right: 0.8 } }
  ]
};

test('Perception Lab adapter emits a verified digest-bound Mission observation', async () => {
  const events = [];
  const tool = createPerceptionExperimentTool({ emit: event => events.push(event) });
  assert.equal(tool.name, 'mission_perception_experiment');
  assert.equal(tool.risk, 'read');
  const receipt = await tool.execute(input);
  assert.equal(receipt.verification, 'verified');
  assert.match(receipt.experimentDigest, /^[a-f0-9]{64}$/);
  assert.equal(receipt.metrics.trialCount, 2);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'mission.perception_experiment_observed');
  assert.equal(events[0].experimentDigest, receipt.experimentDigest);
  assert.equal(events[0].evidenceScope, 'deterministic_computational_simulation');
});

test('Perception Lab adapter requires the existing Mission journal emitter', () => {
  assert.throws(() => createPerceptionExperimentTool(), /PERCEPTION_LAB_EMITTER_REQUIRED/);
});
