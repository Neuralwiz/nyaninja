/** Candidate-only frozen regression: intentionally fails on the vulnerable baseline. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, runScenario } from '../../src/reality/deterministic-world.mjs';

const capsuleAttack = [
  { type: 'ignite' },
  { type: 'wait' },
  { type: 'wait' },
  { type: 'ignite' },
  { type: 'wait' },
  { type: 'wait' }
];

test('the frozen cooldown-reignition attack from Exploit Capsule cannot defeat the boss', () => {
  const result = runScenario({
    initialState: createWorld({ seed: 17, strategy: 'rush', ignitionRule: 'edge-triggered', maxTicks: 40 }),
    actions: capsuleAttack
  });
  assert.ok(result.finalState.boss.health > 0, 'the exact capsule attack must no longer defeat the boss');
  assert.notEqual(result.finalState.outcome, 'boss_defeated');
});

test('the first valid ignition still works after the repair', () => {
  const result = runScenario({
    initialState: createWorld({ seed: 17, strategy: 'rush', ignitionRule: 'edge-triggered', maxTicks: 40 }),
    actions: [{ type: 'ignite' }]
  });
  assert.ok(result.finalState.boss.health < 12);
  assert.equal(result.finalState.events.filter(event => event.type === 'oil_ignited').length, 1);
});
