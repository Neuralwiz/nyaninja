import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialAttackSuite, evolveAttackSuite, scanAttackGaps } from '../src/reality/adversarial-scenarios.mjs';

test('named attack suite is deterministic and includes rapid and cooldown re-ignition', () => {
  const a = createInitialAttackSuite({ seed: 17 });
  const b = createInitialAttackSuite({ seed: 17 });
  assert.deepEqual(a, b);
  assert.equal(a[0].id, 'rapid-reignite');
  assert.equal(a[1].waitTicks, 3);
  assert.equal(a[1].actions.length, 12);
});

test('gap-driven evolution preserves parent lineage and avoids duplicate children', () => {
  const [parent] = createInitialAttackSuite({ seed: 17 });
  const gaps = [{ scenario: parent }];
  const first = evolveAttackSuite({ gaps, round: 1, existingIds: [parent.id] });
  assert.equal(first.length, 1);
  assert.equal(first[0].parentId, parent.id);
  assert.equal(first[0].cycles, parent.cycles + 1);
  assert.deepEqual(evolveAttackSuite({ gaps, round: 1, existingIds: [parent.id, first[0].id] }), []);
});

test('gap scanner only reports scenarios that actually defeated a candidate', () => {
  const [attack] = createInitialAttackSuite();
  const gaps = scanAttackGaps([
    { candidateId: 'candidate-a', scenario: attack, bossHealthAfter: 0 },
    { candidateId: 'candidate-b', scenario: attack, bossHealthAfter: 3 }
  ]);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].candidateId, 'candidate-a');
});
