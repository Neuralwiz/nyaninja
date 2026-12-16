import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runEcosystem, runEcosystemExperiment, stepEcosystem, verifyEcosystemExperiment } from '../src/reality/ecosystem-world.mjs';
import { createEcosystemExperimentTool } from '../src/core/ecosystem-experiment-tool.mjs';

const baseline = {
  resourceCapacity: 1000, regeneration: 18,
  species: [
    { id: 'grazer', population: 30, consumption: 0.8, reproduction: 0.08, resilience: 0.7 },
    { id: 'predator', population: 8, consumption: 1.4, reproduction: 0.035, resilience: 0.55 }
  ]
};
const candidate = {
  resourceCapacity: 1000, regeneration: 22,
  species: [
    { id: 'grazer', population: 30, consumption: 0.8, reproduction: 0.075, resilience: 0.82 },
    { id: 'predator', population: 8, consumption: 1.25, reproduction: 0.035, resilience: 0.62 }
  ]
};

test('ecosystem runs are deterministic and bounded', () => {
  const a = runEcosystem({ world: baseline, seed: 7, maxTicks: 40 });
  const b = runEcosystem({ world: baseline, seed: 7, maxTicks: 40 });
  assert.deepEqual(a, b);
  assert.equal(a.summary.ticks, 40);
  assert.match(a.evidenceSha256, /^[a-f0-9]{64}$/);
});

test('matched discovery and holdout experiment verifies and separates seeds', () => {
  const fragile = { resourceCapacity: 1000, regeneration: 8, species: [
    { id: 'grazer', population: 30, consumption: 1.8, reproduction: 0.015, resilience: 0.1 },
    { id: 'predator', population: 8, consumption: 2.4, reproduction: 0.01, resilience: 0.1 }
  ] };
  const result = runEcosystemExperiment({
    baseline, candidates: [{ id: 'resilient', world: candidate }, { id: 'fragile', world: fragile }],
    discoverySeeds: [1, 2], holdoutSeeds: [101, 102], maxTicks: 30,
    pressureSchedule: [{ tick: 12, pressure: 0.7 }, { tick: 20, pressure: 0.25 }]
  });
  assert.equal(verifyEcosystemExperiment(result), true);
  assert.equal(result.discovery.length, 3);
  assert.equal(result.holdout.length, 2);
  assert.deepEqual(result.holdout.map(row => row.id), ['baseline', result.selection.selectedCandidateId]);
  assert.equal(result.protocol, 'discovery-selection-sealed-holdout/v2');
  assert.equal(result.selection.selectedCandidateId, result.selection.rankedCandidates[0].id);
  assert.equal(result.admission, 'simulation_evidence_only');
  assert.equal(result.causalLesson, 'not_admitted');
  assert.equal(verifyEcosystemExperiment({ ...result, holdout: [] }), false);
  const tampered = structuredClone(result);
  tampered.discovery[0].runs[0].summary.totalPopulation += 1;
  const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
    : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
  const { experimentSha256, ...unsigned } = tampered;
  tampered.experimentSha256 = createHash('sha256').update(canonical(unsigned)).digest('hex');
  assert.equal(verifyEcosystemExperiment(tampered), false, 'nested run evidence must be verified independently');
});

test('rejects seed leakage, duplicate pressure ticks and unbounded worlds', () => {
  assert.throws(() => runEcosystemExperiment({
    baseline, candidates: [{ id: 'resilient', world: candidate }],
    discoverySeeds: [1, 2], holdoutSeeds: [2, 3]
  }), /ECOSYSTEM_SEED_LEAKAGE/);
  assert.throws(() => runEcosystem({ world: baseline, pressureSchedule: [
    { tick: 2, pressure: 0.2 }, { tick: 2, pressure: 0.3 }
  ] }), /ECOSYSTEM_PRESSURE_TICK_DUPLICATE/);
  assert.throws(() => runEcosystem({ world: baseline, maxTicks: 501 }), /ECOSYSTEM_MAX_TICKS_INVALID/);
  const corrupted = runEcosystem({ world: baseline, seed: 9, maxTicks: 5 });
  assert.throws(() => stepEcosystem({
    ...corrupted, populations: { grazer: -1, predator: 4 }, outcome: 'running',
    config: baseline, history: [], tick: 0, rngState: 1, resources: 20, seed: 9, maxTicks: 5,
    schema: 'nyaninja/reality-ecosystem/v1'
  }), /ECOSYSTEM_STATE_INVALID/);
  assert.throws(() => runEcosystemExperiment({ baseline, candidates: [
    { id: 'same', world: candidate }, { id: 'same', world: { ...candidate, regeneration: 24 } }
  ], discoverySeeds: [1, 2], holdoutSeeds: [3, 4] }), /ECOSYSTEM_CANDIDATE_ID_INVALID/);
  assert.throws(() => runEcosystemExperiment({ baseline, candidates: [
    { id: 'baseline', world: candidate }
  ], discoverySeeds: [1, 2], holdoutSeeds: [3, 4] }), /ECOSYSTEM_CANDIDATE_ID_INVALID/);
});

test('Mission adapter refuses to run without an append-only journal emitter', () => {
  assert.throws(() => createEcosystemExperimentTool(), /ECOSYSTEM_EXPERIMENT_EMITTER_REQUIRED/);
});

test('Mission adapter verifies and journals compact evidence', async () => {
  const events = [];
  const tool = createEcosystemExperimentTool({ emit: event => events.push(event) });
  const receipt = await tool.execute({
    baseline, candidates: [{ id: 'resilient', world: candidate }],
    discoverySeeds: [3, 4], holdoutSeeds: [103, 104], maxTicks: 20
  });
  assert.match(receipt.experimentSha256, /^[a-f0-9]{64}$/);
  assert.equal(events[0].type, 'gameplay.ecosystem_experiment_observed');
  assert.equal(events[0].experimentSha256, receipt.experimentSha256);
  assert.equal(receipt.selection.selectedCandidateId, 'resilient');
  const brokenJournal = createEcosystemExperimentTool({ emit: () => { throw new Error('journal unavailable'); } });
  await assert.rejects(() => brokenJournal.execute({
    baseline, candidates: [{ id: 'resilient', world: candidate }],
    discoverySeeds: [3, 4], holdoutSeeds: [103, 104], maxTicks: 20
  }), /journal unavailable/);
});
