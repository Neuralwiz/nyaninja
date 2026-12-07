import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGameRequirementContract } from '../src/core/game-requirement-contract.mjs';

test('accepts distinct objectives grounded in exact owner-request excerpts', () => {
  const goal = 'Create a puzzle game. The player can open the ancient door and collect a relic.';
  const result = validateGameRequirementContract({ objectives: [
    { id: 'open-door', sourceText: 'open the ancient door', outcome: 'The door transitions from closed to open', importance: 0.9 },
    { id: 'collect-relic', sourceText: 'collect a relic', outcome: 'The relic is added to inventory', importance: 0.8 }
  ] }, goal);
  assert.equal(result.objectives.length, 2);
  assert.match(result.digest, /^[a-f0-9]{64}$/);
  assert.equal(result.sourceDigest.length, 64);
});

test('rejects invented, duplicated, oversized and malformed requirements', () => {
  const goal = 'Create a puzzle game. Open the door.';
  assert.throws(() => validateGameRequirementContract({ objectives: [
    { id: 'teleport', sourceText: 'teleport to mars', outcome: 'Teleport works', importance: 1 }
  ] }, goal), /GAME_REQUIREMENT_OBJECTIVE_INVALID/);
  assert.throws(() => validateGameRequirementContract({ objectives: [
    { id: 'door-open', sourceText: 'Open the door', outcome: 'It opens', importance: 1 },
    { id: 'door-open', sourceText: 'Open the door.', outcome: 'It opens', importance: 1 }
  ] }, goal), /GAME_REQUIREMENT_OBJECTIVE_DUPLICATE/);
  assert.throws(() => validateGameRequirementContract({ objectives: [] }, goal), /GAME_REQUIREMENT_OBJECTIVES_INVALID/);
});
