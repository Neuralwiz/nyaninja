import test from 'node:test';
import assert from 'node:assert/strict';
import { runBalanceTrial, verifyBalanceTrial } from '../src/reality/balance-fixture.mjs';
import { runAdaptiveDiscoveryCycle, verifyAdaptiveDiscoveryCycle } from '../src/core/adaptive-discovery-cycle.mjs';
import { createAdaptiveDiscoveryCycleTool } from '../src/core/adaptive-discovery-cycle-tool.mjs';

const baseline = { comOffset: 0.55, footSpan: 0.32, jointGain: 0.15 };
const cycle = {
  cycleId: 'balance-cycle-1',
  domain: 'balance_fixture',
  observation: { summary: 'The fixture falls early under the same seeded disturbances.' },
  baseline,
  hypotheses: [
    { id: 'center-mass', statement: 'The center of mass sits too far forward.', config: { comOffset: 0.02, footSpan: 0.32, jointGain: 0.15 } },
    { id: 'joint-gain', statement: 'Joint correction is too weak to recover tilt.', config: { comOffset: 0.55, footSpan: 0.32, jointGain: 1.6 } },
    { id: 'foot-span', statement: 'The feet are too close together for the disturbance.', config: { comOffset: 0.55, footSpan: 1.2, jointGain: 0.15 } }
  ],
  discoverySeeds: [1, 2, 3],
  holdoutSeeds: [101, 102],
  maxTicks: 40
};

test('balance trials are deterministic and digest-verified', () => {
  const first = runBalanceTrial({ config: baseline, seed: 7, maxTicks: 40 });
  const second = runBalanceTrial({ config: baseline, seed: 7, maxTicks: 40 });
  assert.deepEqual(first, second);
  assert.equal(verifyBalanceTrial(first), true);
  assert.equal(verifyBalanceTrial({ ...first, ticksUpright: first.ticksUpright + 1 }), false);
  const shifted = runBalanceTrial({ config: baseline, seed: 107, maxTicks: 40 });
  assert.notEqual(first.evidenceDigest, shifted.evidenceDigest);
});

test('discovery cycle retains only a holdout-confirmed hypothesis and names the rest', () => {
  const result = runAdaptiveDiscoveryCycle(cycle);
  assert.equal(verifyAdaptiveDiscoveryCycle(result), true);
  assert.equal(result.runtime, 'balance_fixture');
  assert.equal(result.admission, 'simulation_evidence_only');
  assert.equal(result.causalLesson, 'not_admitted');
  assert.equal(result.outcome, 'retained');
  assert.equal(typeof result.selectedHypothesisId, 'string');
  assert.ok(result.holdout.delta > 0);
  assert.equal(result.nextWeakness.includes(result.selectedHypothesisId), false);
  assert.equal(result.supervisor.status, 'continue');
  assert.equal(result.transfer.status, 'none');
});

test('a lesson from another domain stays unverified until this cycle retests it', () => {
  const result = runAdaptiveDiscoveryCycle({
    ...cycle,
    cycleId: 'balance-cycle-transfer',
    priorLesson: {
      domain: 'deterministic_world',
      claim: 'A wider support interval improved arena survival.',
      evidenceDigest: 'a'.repeat(64)
    }
  });
  assert.equal(result.transfer.status, 'requires_reverification');
  assert.equal(result.transfer.fromDomain, 'deterministic_world');
  assert.equal(result.outcome, 'retained');
});

test('the world domain reuses the existing arena experiment and its digest', () => {
  const result = runAdaptiveDiscoveryCycle({
    cycleId: 'world-cycle-1',
    domain: 'deterministic_world',
    observation: { summary: 'The arena baseline loses under repeated ignition.' },
    worldExperiment: {
      experimentId: 'mission-world-test',
      metric: 'boss_health_remaining',
      maxTicks: 24,
      baseline: { strategy: 'rush', ignitionRule: 'legacy' },
      candidates: [{ id: 'guard-single-use', config: { strategy: 'guard', ignitionRule: 'single-use' } }],
      scenarios: [{ id: 'rapid-ignite', actions: [{ type: 'ignite' }, { type: 'ignite' }, { type: 'wait' }] }],
      discoverySeeds: [1, 2, 3],
      holdoutSeeds: [101, 102]
    }
  });
  assert.equal(verifyAdaptiveDiscoveryCycle(result), true);
  assert.equal(result.runtime, 'deterministic_world');
  assert.match(result.experimentDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.causalLesson, 'not_admitted');
});

test('unknown domains fail closed and the tool journals a verified receipt', async () => {
  assert.throws(() => runAdaptiveDiscoveryCycle({ ...cycle, domain: 'robot_physics' }), /DISCOVERY_RUNTIME_UNAVAILABLE/);
  const events = [];
  const tool = createAdaptiveDiscoveryCycleTool({ emit: event => events.push(event) });
  const receipt = await tool.execute(cycle);
  assert.equal(receipt.cycleDigest, events[0].cycleDigest);
  assert.equal(events[0].type, 'mission.discovery_cycle_observed');
  assert.equal(tool.capabilities[0], 'mission.research');
});
