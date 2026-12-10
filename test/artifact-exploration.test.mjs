import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArtifactGameplayProbeCode } from '../src/adapters/game/artifact-gameplay-probe.mjs';
import {
  chooseExplorationAction, deriveExplorationIntent, explorationActions, isExplorationOnlyEvidence,
  planExplorationProbeSteps, sealExplorationObservation, validExplorationAction
} from '../src/adapters/game/artifact-exploration.mjs';

const SECRET = 'UNIQUE_OWNER_SENTENCE_9f3a';
const digest = 'ab'.repeat(32);

test('exploration intent keeps a fixed profile and drops the raw owner goal', () => {
  const platformer = deriveExplorationIntent(`gör ett platformer där man hoppar. ${SECRET}`);
  const shooter = deriveExplorationIntent('ett shooter där man skjuter fiender');
  const puzzle = deriveExplorationIntent('ett pussel med en nyckel');
  assert.equal(platformer.profile, 'platformer');
  assert.equal(platformer.objective, 'traverse');
  assert.equal(shooter.profile, 'shooter');
  assert.equal(shooter.objective, 'combat');
  assert.equal(puzzle.profile, 'puzzle');
  assert.equal(puzzle.objective, 'interact');
  assert.equal(JSON.stringify(platformer).includes(SECRET), false);
});

test('an unchanged page rotates away from the last allowlisted key', () => {
  const intent = deriveExplorationIntent('platformer hoppa');
  const observation = { text: 'still', canvas: true, controls: [] };
  const offered = explorationActions(observation);
  const first = chooseExplorationAction(observation, [], offered, intent);
  assert.equal(first.key, 'ArrowRight');
  const fingerprint = JSON.stringify({ text: 'still', canvas: true, controls: [] });
  const second = chooseExplorationAction(observation, [{
    action: first, beforeFingerprint: fingerprint, afterFingerprint: fingerprint, changed: false
  }], offered, intent);
  assert.notEqual(second.key, 'ArrowRight');
  assert.equal(validExplorationAction(second, offered), true);
  assert.equal(validExplorationAction({ kind: 'key', key: 'KeyP' }, offered), false);
  assert.equal(validExplorationAction({ kind: 'key', key: 'ArrowRight', code: 'eval' }, offered), false);
  assert.equal(validExplorationAction({ kind: 'navigate', url: 'https://evil.example' }, offered), false);
});

test('a visible start control is chosen before movement keys', () => {
  const observation = { text: '', canvas: true, controls: [{ id: 'c0', label: 'Start game', visible: true, disabled: false }] };
  const offered = explorationActions(observation);
  const action = chooseExplorationAction(observation, [], offered, deriveExplorationIntent('ett spel'));
  assert.deepEqual(action, { kind: 'control', id: 'c0' });
});

test('the executable plan is a short allowlisted press sequence and never a pass', () => {
  const plan = planExplorationProbeSteps({ goal: `bygg ett shooter. ${SECRET}`, maxActions: 6 });
  assert.equal(plan.verdict, 'exploration_only');
  assert.equal(plan.intent.profile, 'shooter');
  assert.equal(plan.steps.length, 6);
  assert.equal(plan.steps[0].key, 'KeyW');
  assert.equal(new Set(plan.steps.map(step => step.key)).size > 1, true);
  assert.equal(JSON.stringify(plan).includes(SECRET), false);
  assert.doesNotThrow(() => buildArtifactGameplayProbeCode('https://preview.example/game/index.html', plan.steps));
});

test('a contract-green probe is sealed as measured exploration and cannot authorize a pass', () => {
  const plan = planExplorationProbeSteps({ goal: 'ett äventyr att utforska', maxActions: 4 });
  const sealed = sealExplorationObservation({
    schema: 'nyaninja/artifact-gameplay-observation/v1',
    status: 'passed',
    verification: 'passed',
    artifactDigest: digest,
    inputsExecuted: 4,
    visualFrameChanged: true,
    gameplayContract: { status: 'passed', passed: 4 }
  }, { artifactDigest: digest, intent: plan.intent, steps: plan.steps });
  assert.equal(sealed.status, 'measured');
  assert.equal(sealed.verification, 'not_run');
  assert.equal(sealed.verdict, 'exploration_only');
  assert.equal(sealed.scope, 'bounded-exploration-not-gameplay-proof');
  assert.equal(Object.hasOwn(sealed, 'gameplayContract'), false);
  assert.equal(isExplorationOnlyEvidence(sealed), true);
  assert.equal(JSON.stringify(sealed).includes('passed'), false);
});

test('exploration evidence bound to another artifact or a foreign key fails closed', () => {
  const plan = planExplorationProbeSteps({ goal: 'ett spel', maxActions: 2 });
  const mismatched = sealExplorationObservation({
    status: 'passed', verification: 'passed', artifactDigest: 'c'.repeat(64), inputsExecuted: 2
  }, { artifactDigest: digest, intent: plan.intent, steps: plan.steps });
  assert.equal(mismatched.status, 'not_run');
  assert.equal(mismatched.reason, 'EXPLORATION_ARTIFACT_MISMATCH');
  assert.equal(mismatched.verdict, 'exploration_only');
  const foreign = sealExplorationObservation({
    status: 'observed', artifactDigest: digest, inputsExecuted: 1
  }, { artifactDigest: digest, intent: plan.intent, steps: [{ type: 'press', key: 'KeyP', durationMs: 180 }] });
  assert.equal(foreign.status, 'not_run');
  assert.equal(foreign.reason, 'EXPLORATION_STEPS_INVALID');
});
