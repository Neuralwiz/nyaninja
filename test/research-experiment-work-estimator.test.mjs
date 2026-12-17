import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { estimateResearchExperimentWork, verifyResearchExperimentWorkEstimate } from '../src/core/research-experiment-work-estimator.mjs';

const world = {
  maxTicks: 100, candidates: [{}, {}],
  scenarios: [{ actions: [{}, {}, {}] }, { actions: [{}] }],
  discoverySeeds: [1, 2, 3], holdoutSeeds: [4, 5]
};
const ecosystem = {
  baseline: { species: [{}, {}, {}] }, candidates: [{ world: { species: [{}, {}] } }, { world: { species: [{}, {}, {}, {}] } }],
  discoverySeeds: [1, 2], holdoutSeeds: [3, 4], maxTicks: 50
};
const habitat = {
  candidates: [{}, {}], discoveryScenarios: [{ events: [{}, {}] }, { events: [] }],
  holdoutScenarios: [{ events: [{}] }, { events: [] }], days: 30
};
const cascade = {
  config: { components: Array.from({ length: 4 }, () => ({})), dependencies: [{}, {}] },
  scenarios: [{ faults: [{}, {}] }, { faults: [{}] }], days: 20
};
const rehash = estimate => {
  const { estimateDigest, ...body } = estimate;
  return { ...body, estimateDigest: createHash('sha256').update(canonicalJson(body)).digest('hex') };
};

test('estimates deterministic bounded work for all four registered experiment adapters', () => {
  const cases = [
    ['game_world_experiment', world],
    ['game_ecosystem_experiment', ecosystem],
    ['mission_habitat_experiment', habitat],
    ['mission_failure_cascade_experiment', cascade]
  ];
  for (const [adapterId, input] of cases) {
    const estimate = estimateResearchExperimentWork({ adapterId, input });
    assert.equal(estimate.adapterId, adapterId);
    assert.ok(Number.isSafeInteger(estimate.workUnits) && estimate.workUnits > 0);
    assert.equal(estimate.estimatorVersion, '1.0.0');
    assert.match(estimate.estimateDigest, /^[a-f0-9]{64}$/);
    assert.equal(estimate.semantics, 'bounded_dimension_estimate_not_cpu_time_or_usd');
    assert.equal(verifyResearchExperimentWorkEstimate(estimate), true);
    assert.equal(verifyResearchExperimentWorkEstimate({ ...estimate, workUnits: estimate.workUnits + 1 }), false);
  }
});

test('world work estimate increases with candidates, scenarios and tick bounds', () => {
  const base = estimateResearchExperimentWork({ adapterId: 'game_world_experiment', input: world });
  const larger = estimateResearchExperimentWork({ adapterId: 'game_world_experiment',
    input: { ...world, maxTicks: 200, candidates: [...world.candidates, {}] } });
  assert.ok(larger.workUnits > base.workUnits);
});

test('rejects unknown adapters and malformed or unbounded dimensions', () => {
  assert.throws(() => estimateResearchExperimentWork({ adapterId: 'arbitrary_tool', input: {} }),
    /RESEARCH_EXPERIMENT_WORK_ADAPTER_UNSUPPORTED/);
  assert.throws(() => estimateResearchExperimentWork({ adapterId: 'game_world_experiment',
    input: { ...world, maxTicks: 1001 } }), /RESEARCH_EXPERIMENT_WORK_INPUT_INVALID/);
  assert.throws(() => estimateResearchExperimentWork({ adapterId: 'mission_failure_cascade_experiment',
    input: { ...cascade, config: { ...cascade.config, components: Array(25).fill({}) } } }),
    /RESEARCH_EXPERIMENT_WORK_INPUT_INVALID/);
});

test('rejects work estimates above adapter ceiling', () => {
  assert.throws(() => estimateResearchExperimentWork({ adapterId: 'game_world_experiment',
    input: { ...world, maxTicks: 1000, candidates: Array(3).fill({}),
      scenarios: Array(4).fill({ actions: Array(100).fill({}) }) } }),
    /RESEARCH_EXPERIMENT_WORK_LIMIT_EXCEEDED/);
});

test('does not mutate caller-owned proposal input', () => {
  const before = structuredClone(world);
  estimateResearchExperimentWork({ adapterId: 'game_world_experiment', input: world });
  assert.deepEqual(world, before);
});

test('verifier rejects forged but re-hashed estimates outside adapter ceilings', () => {
  const estimate = estimateResearchExperimentWork({ adapterId: 'game_world_experiment', input: world });
  const forged = rehash({ ...estimate, workUnits: 10_000_001 });
  assert.equal(verifyResearchExperimentWorkEstimate(forged), false);
});

test('verifier rejects internally inconsistent dimensions even with a valid digest', () => {
  const estimate = estimateResearchExperimentWork({ adapterId: 'mission_failure_cascade_experiment', input: cascade });
  const forged = rehash({ ...estimate, dimensions: { ...estimate.dimensions, conservativeOperationsPerDay: 1 } });
  assert.equal(verifyResearchExperimentWorkEstimate(forged), false);
});

test('verifier rejects unknown schema metadata and malformed digests', () => {
  const estimate = estimateResearchExperimentWork({ adapterId: 'game_ecosystem_experiment', input: ecosystem });
  assert.equal(verifyResearchExperimentWorkEstimate({ ...estimate, estimatorVersion: '99.0.0' }), false);
  assert.equal(verifyResearchExperimentWorkEstimate({ ...estimate, estimateDigest: 'not-a-digest' }), false);
});
