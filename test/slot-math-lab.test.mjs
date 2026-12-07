import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRepairEvidenceGraph } from '../src/repair/evidence-graph.mjs';
import {
  SLOT_MATH_ADAPTER_SCHEMA,
  validateSlotMathAdapter,
  createSlotSimulationPlan,
  summarizeSlotSimulation,
  createRepairEvidenceFromSimulationReport
} from '../src/verification/slot-math-lab.mjs';

const adapter = () => ({
  schema: SLOT_MATH_ADAPTER_SCHEMA,
  id: 'fixture.slot',
  version: '1.0.0',
  architecture: 'typescript-round-rng',
  source: { commit: 'a'.repeat(40), digest: 'b'.repeat(64) },
  round: { entrypoint: 'math.round', rng: 'math.rng', seedable: true },
  money: { currency: 'EUR', minorUnitsPerMajor: 100, stakeUnit: 'minor', payoutUnit: 'minor' },
  game: { modes: ['base', 'free-spins'], theoreticalRtp: 0.96, maxPayoutMultiple: 5000 }
});

test('slot math adapter validates an explicit architecture and immutable source identity', () => {
  const value = validateSlotMathAdapter(adapter());
  assert.equal(value.id, 'fixture.slot');
  assert.equal(value.source.digest, 'b'.repeat(64));
  assert.ok(Object.isFrozen(value));
});

test('slot math adapter rejects missing deterministic RNG and weak source identity', () => {
  const noSeed = adapter();
  noSeed.round.seedable = false;
  assert.throws(() => validateSlotMathAdapter(noSeed), { message: 'SLOT_MATH_ADAPTER_DETERMINISTIC_SEED_REQUIRED' });
  const noDigest = adapter();
  noDigest.source.digest = 'short';
  assert.throws(() => validateSlotMathAdapter(noDigest), { message: 'SLOT_MATH_ADAPTER_SOURCE_IDENTITY_INVALID' });
});

test('simulation plan requires declared mode, unique explicit seeds and exact source digest', () => {
  const a = adapter();
  const plan = createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed-1', 'seed-2'], roundsPerSeed: 100, sourceDigest: 'b'.repeat(64) });
  assert.equal(plan.totalRoundBudget, 200);
  assert.match(plan.planDigest, /^[a-f0-9]{64}$/);
  assert.equal(plan.execution, 'sandbox_required');
  assert.equal(plan.network, 'disabled');
  assert.throws(() => createSlotSimulationPlan({ adapter: a, mode: 'unknown', seeds: ['seed-1'], roundsPerSeed: 1, sourceDigest: 'b'.repeat(64) }), { message: 'SLOT_MATH_MODE_UNSUPPORTED' });
  assert.throws(() => createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['same', 'same'], roundsPerSeed: 1, sourceDigest: 'b'.repeat(64) }), { message: 'SLOT_MATH_SEEDS_MUST_BE_UNIQUE' });
  assert.throws(() => createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed'], roundsPerSeed: 1, sourceDigest: 'c'.repeat(64) }), { message: 'SLOT_MATH_SOURCE_DIGEST_MISMATCH' });
});

test('simulation refuses a tampered plan even when adapter identity matches', () => {
  const a = adapter();
  const plan = createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed-1'], roundsPerSeed: 2, sourceDigest: 'b'.repeat(64) });
  const tampered = { ...plan, totalRoundBudget: 1000000, network: 'enabled' };
  assert.throws(() => summarizeSlotSimulation({ adapter: a, plan: tampered, rounds: [
    { id: 'r1', wagerMinor: 100, payoutMinor: 0, featureTriggered: false }
  ] }), { message: 'SLOT_MATH_PLAN_INVALID' });
});

test('simulation report summarizes payout, hit and feature rates with fixed-stake interval', () => {
  const a = adapter();
  const plan = createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed-1'], roundsPerSeed: 4, sourceDigest: 'b'.repeat(64) });
  const report = summarizeSlotSimulation({ adapter: a, plan, rounds: [
    { id: 'r1', wagerMinor: 100, payoutMinor: 0, featureTriggered: false },
    { id: 'r2', wagerMinor: 100, payoutMinor: 50, featureTriggered: true },
    { id: 'r3', wagerMinor: 100, payoutMinor: 200, featureTriggered: false },
    { id: 'r4', wagerMinor: 100, payoutMinor: 0, featureTriggered: false }
  ] });
  assert.equal(report.sampleCount, 4);
  assert.equal(report.totalWagerMinor, 400);
  assert.equal(report.totalPayoutMinor, 250);
  assert.equal(report.observedRtp, 0.625);
  assert.equal(report.hitFrequency, 0.5);
  assert.equal(report.featureTriggerFrequency, 0.25);
  assert.equal(report.confidence95.method, 'normal_approximation_fixed_stake');
  assert.equal(report.certification, 'none');
});

test('variable stake observations do not receive a misleading fixed-stake confidence interval', () => {
  const a = adapter();
  const plan = createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed-1'], roundsPerSeed: 2, sourceDigest: 'b'.repeat(64) });
  const report = summarizeSlotSimulation({ adapter: a, plan, rounds: [
    { id: 'r1', wagerMinor: 100, payoutMinor: 25, featureTriggered: false },
    { id: 'r2', wagerMinor: 200, payoutMinor: 100, featureTriggered: true }
  ] });
  assert.equal(report.confidence95, null);
  assert.match(report.confidenceNote, /variable stake sizes/);
});

test('simulation rejects duplicate ids, malformed money and sample overflow', () => {
  const a = adapter();
  const plan = createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed-1'], roundsPerSeed: 2, sourceDigest: 'b'.repeat(64) });
  const duplicate = [
    { id: 'r1', wagerMinor: 100, payoutMinor: 0, featureTriggered: false },
    { id: 'r1', wagerMinor: 100, payoutMinor: 0, featureTriggered: false }
  ];
  assert.throws(() => summarizeSlotSimulation({ adapter: a, plan, rounds: duplicate }), { message: 'SLOT_MATH_ROUND_ID_INVALID_OR_DUPLICATE' });
  assert.throws(() => summarizeSlotSimulation({ adapter: a, plan, rounds: [{ id: 'r', wagerMinor: 0, payoutMinor: 0, featureTriggered: false }] }), { message: 'SLOT_MATH_ROUND_OBSERVATION_INVALID' });
  assert.throws(() => summarizeSlotSimulation({ adapter: a, plan, rounds: [
    { id: 'r1', wagerMinor: 100, payoutMinor: 0, featureTriggered: false },
    { id: 'r2', wagerMinor: 100, payoutMinor: 0, featureTriggered: false },
    { id: 'r3', wagerMinor: 100, payoutMinor: 0, featureTriggered: false }
  ] }), { message: 'SLOT_MATH_ROUND_BUDGET_EXCEEDED' });
});


test('simulation reports produce source and plan-bound repair observations without inventing artifact identity', () => {
  const a = adapter();
  const plan = createSlotSimulationPlan({ adapter: a, mode: 'base', seeds: ['seed-1'], roundsPerSeed: 2, sourceDigest: 'b'.repeat(64) });
  const report = summarizeSlotSimulation({ adapter: a, plan, rounds: [
    { id: 'r1', wagerMinor: 100, payoutMinor: 0, featureTriggered: false },
    { id: 'r2', wagerMinor: 100, payoutMinor: 200, featureTriggered: true }
  ] });
  const findings = [{ code: 'RETURN_DISTRIBUTION_OUTLIER', detail: 'Observed return exceeds declared envelope.' }];
  const evidence = createRepairEvidenceFromSimulationReport({
    report, findings, artifactDigest: 'c'.repeat(64), evaluatorDigest: 'd'.repeat(64), workspaceRevision: 42
  });
  assert.equal(evidence.identity.sourceDigest, 'b'.repeat(64));
  assert.equal(evidence.identity.planDigest, plan.planDigest);
  assert.equal(evidence.identity.artifactDigest, 'c'.repeat(64));
  assert.equal(evidence.observations[0].source, 'math_lab');
  assert.equal(evidence.observations[0].status, 'failed');
  assert.equal(evidence.observations[0].code, 'return_distribution_outlier');
  const graph = buildRepairEvidenceGraph({
    identity: evidence.identity,
    observations: evidence.observations
  });
  assert.equal(graph.counts.failed, 1);
  assert.equal(graph.counts.current, 1);
  assert.equal(graph.counts.stale, 0);
  assert.equal(graph.status, 'failures_observed');
  const unboundArtifact = createRepairEvidenceFromSimulationReport({ report, findings });
  assert.equal(unboundArtifact.identity.artifactDigest, null);
  assert.throws(() => createRepairEvidenceFromSimulationReport({ report, findings, artifactDigest: 'bad' }), { message: 'SLOT_MATH_ARTIFACT_DIGEST_INVALID' });
});
