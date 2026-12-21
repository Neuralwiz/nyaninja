import test from 'node:test';
import assert from 'node:assert/strict';
import { gameVisualContract } from '../src/core/game-visual-contract.mjs';

test('Diablo-like briefs select the action-RPG visual contract and stay unassessed', () => {
  const contract = gameVisualContract({ goal: 'Skapa ett Diablo-liknande action-RPG med loot och en boss' });
  assert.equal(contract.profile, 'action-rpg');
  assert.equal(contract.assessment, 'not_run');
  assert.equal(contract.referenceImageStatus, 'not_available');
  assert.ok(contract.criteria.some(row => row.id === 'hero-silhouette'));
});
