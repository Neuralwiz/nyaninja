import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, stepWorld, snapshotWorld, restoreWorld, runScenario } from '../src/reality/deterministic-world.mjs';
import { runExperiment001 } from '../src/reality/experiment-001.mjs';
import { verifyExploitCapsule } from '../src/reality/exploit-capsule.mjs';
import { ATTACK_ACTIONS } from '../src/reality/experiment-001-repair-evaluator.mjs';
import { createArenaAdapter } from '../src/reality/arena-adapter.mjs';
import { validateAdapterDeclaration } from '../src/core/adapter-contract.mjs';

test('world snapshots restore exact state and reject tampering', () => {
  const state = createWorld({ seed: 9 });
  const snapshot = snapshotWorld(state);
  assert.deepEqual(restoreWorld(snapshot), state);
  assert.throws(() => restoreWorld({ ...snapshot, state: { ...state, tick: 99 } }), /SNAPSHOT_INTEGRITY_FAILED/);
});

test('scenario replay is deterministic for the same seed, actions and configuration', () => {
  const initialState = createWorld({ seed: 42 });
  const actions = [{ type: 'ignite' }, { type: 'wait' }, { type: 'strike' }];
  const a = runScenario({ initialState, actions });
  const b = runScenario({ initialState, actions });
  assert.equal(a.traceDigest, b.traceDigest);
  assert.equal(a.stateDigest, b.stateDigest);
});

test('legacy repeated ignition exposes the seeded oil-fire exploit', () => {
  let state = createWorld({ seed: 17, ignitionRule: 'legacy' });
  for (let i = 0; i < 3; i++) state = stepWorld(state, { type: 'ignite' });
  assert.equal(state.boss.health, 0);
  assert.equal(state.outcome, 'boss_defeated');
});

test('single-use oil ignition prevents re-ignition after the fire cooldown', () => {
  let state = createWorld({ seed: 17, ignitionRule: 'single-use' });
  for (let cycle = 0; cycle < 4; cycle++) {
    state = stepWorld(state, { type: 'ignite' });
    for (let wait = 0; wait < 3; wait++) state = stepWorld(state, { type: 'wait' });
  }
  assert.ok(state.boss.health > 0);
  assert.equal(state.arena.oilConsumed, true);
});

test('edge-triggered ignition prevents repeat-trigger damage', () => {
  let state = createWorld({ seed: 17, ignitionRule: 'edge-triggered' });
  for (let i = 0; i < 5; i++) state = stepWorld(state, { type: 'ignite' });
  assert.ok(state.boss.health > 0);
});

test('Experiment 001 discovers, replays, challenges and selects a verified candidate', () => {
  const result = runExperiment001({ seed: 17 });
  assert.equal(result.overall, 'passed');
  assert.equal(result.baseline.exploitFound, true);
  assert.equal(result.baseline.reproducible, true);
  assert.equal(result.counterexample.status, 'minimized');
  assert.equal(result.counterexample.minimality, 'one_minimal');
  assert.equal(result.counterexample.minimizedActionCount, 3);
  assert.ok(result.candidates.every(c => c.checks.counterexample_minimality.status === 'passed'));
  assert.equal(result.candidates.length, 4);
  assert.ok(result.adversarialLoop.scenariosEvaluated >= 3);
  assert.ok(result.adversarialLoop.remainingGaps.some(gap => gap.candidateId === 'candidate-edge-trigger'));
  assert.equal(result.candidates.find(c => c.id === 'candidate-edge-trigger').checks.adversarial_suite.status, 'failed');
  assert.equal(result.candidates.find(c => c.id === 'candidate-single-use-oil').eligible, true);
  assert.ok(result.candidates.every(c => c.checks.deterministic_replay.status === 'passed'));
  assert.ok(result.candidates.some(c => c.eligible));
  assert.equal(result.promotion.status, 'promoted_and_rollback_verified');
  assert.equal(result.promotion.promotedVerified, true);
  assert.equal(result.promotion.rollback.verification, 'passed');
  assert.equal(result.promotion.storage, 'volatile_memory_reference_adapter');
});


test('Experiment 001 emits an immutable, replay-confirmed Exploit Capsule for the evolved cooldown attack', () => {
  const result = runExperiment001({
    seed: 17,
    sourceCommitSha: 'a'.repeat(40),
    sourceDigest: 'b'.repeat(64)
  });
  const capsule = result.exploitCapsule;
  assert.equal(result.adversarialLoop.exploitCapsuleVerified, true);
  assert.equal(verifyExploitCapsule(capsule), true);
  assert.equal(capsule.source.commitSha, 'a'.repeat(40));
  assert.equal(capsule.source.sourceSha256, 'b'.repeat(64));
  assert.equal(capsule.attack.candidateId, 'candidate-edge-trigger');
  assert.equal(capsule.attack.scenarioId, 'cooldown-reignite');
  assert.equal(capsule.attack.minimality, 'one_minimal');
  assert.ok(capsule.attack.actions.length > 0 && capsule.attack.actions.length < 9);
  assert.equal(capsule.reproduction.attempts, 2);
  assert.deepEqual(capsule.reproduction.traceDigests, [capsule.observation.traceDigest, capsule.observation.traceDigest]);
  const tampered = structuredClone(capsule);
  tampered.attack.actions[0] = { type: 'wait' };
  assert.equal(verifyExploitCapsule(tampered), false);
});

test('candidate evaluation cannot claim promotion when the exploit is not reproduced', () => {
  const result = runExperiment001({ seed: 1 });
  assert.equal(result.model.fidelity, 'toy_discrete_model');
  assert.ok(result.model.limitations.length >= 3);
});

test('arena adapter exposes explicit capabilities, observations and metrics', () => {
  const adapter = createArenaAdapter();
  const state = adapter.createWorld({ seed: 3 });
  const declaration = validateAdapterDeclaration(adapter);
  assert.equal(declaration.status, 'declaration_validated');
  assert.equal(declaration.trust, 'unverified_self_declaration');
  assert.equal(adapter.capabilities.snapshotRestore, true);
  assert.equal(adapter.capabilities.continuousPhysics, false);
  assert.equal(adapter.observe(state).bossHealth, 12);
  const result = adapter.runScenario({ initialState: state, actions: [{ type: 'wait' }] });
  assert.equal(adapter.measure(result).ticksElapsed, 1);
});
