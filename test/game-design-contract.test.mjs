import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGameRequirementContract, validateGameDesignContract, assertGameDesignReady, isGameWorkIntent } from '../src/core/game-requirement-contract.mjs';

const goal = 'Build a platformer where the player wall-jumps between moving towers, with no casino imagery.';
const design = {
  genre: 'precision movement platformer',
  genreEvidence: 'platformer',
  certainty: 'explicit',
  coreLoop: 'Chain wall-jumps between moving towers while avoiding hazards.',
  coreLoopEvidence: 'wall-jumps between moving towers',
  visualDirection: 'Ancient vertical city, hand-painted stone and warm dusk light.',
  constraints: ['No casino imagery'],
  forbiddenPatterns: ['Slot symbols or payout overlays'],
  readiness: 'ready',
  blockingQuestion: null
};
const objectives = [{ id:'wall-jump', sourceText:'wall-jumps between moving towers', outcome:'The player can chain wall jumps between moving towers.', importance:1 }];

test('game design contract preserves arbitrary owner genre language without a genre enum', () => {
  const contract = validateGameRequirementContract({ objectives, gameDesign: design }, goal);
  assert.equal(contract.gameDesign.genre, 'precision movement platformer');
  assert.equal(contract.gameDesign.certainty, 'explicit');
  assert.match(contract.digest, /^[a-f0-9]{64}$/);
});

test('open design can remain emergent without forcing a known genre', () => {
  const contract = validateGameDesignContract({
    ...design, genre: 'emergent', genreEvidence: null, certainty: 'open',
    coreLoopEvidence: 'wall-jumps between moving towers'
  }, goal);
  assert.equal(contract.genre, 'emergent');
  assert.equal(contract.certainty, 'open');
});

test('genre and loop evidence must be exact excerpts from the owner request', () => {
  assert.throws(() => validateGameDesignContract({ ...design, genreEvidence:'racing' }, goal), /OWNER_GROUNDED/);
  assert.throws(() => validateGameDesignContract({ ...design, coreLoopEvidence:'collect coins' }, goal), /OWNER_GROUNDED/);
});

test('explicit genres require evidence and unresolved design requires one blocking question', () => {
  assert.throws(() => validateGameDesignContract({ ...design, genreEvidence:null }, goal), /EXPLICIT_GENRE_EVIDENCE/);
  assert.throws(() => validateGameDesignContract({ ...design, readiness:'needs_clarification', blockingQuestion:null }, goal), /BLOCKING_QUESTION_REQUIRED/);
});

test('build gate blocks missing or unresolved design and reports ready design as not yet proven', () => {
  assert.equal(assertGameDesignReady(null).reason, 'GAME_DESIGN_CONTRACT_REQUIRED');
  const blocked = validateGameRequirementContract({ objectives, gameDesign:{ ...design, readiness:'needs_clarification', blockingQuestion:'Should movement be grid-based?' } }, goal);
  assert.equal(assertGameDesignReady(blocked).reason, 'GAME_DESIGN_REQUIRES_CLARIFICATION');
  const ready = validateGameRequirementContract({ objectives, gameDesign:design }, goal);
  assert.equal(assertGameDesignReady(ready).status, 'ready');
  assert.equal(assertGameDesignReady(ready).semanticConformance, 'not_run');
});

test('game work intent is detected without classifying a genre', () => {
  assert.equal(isGameWorkIntent('Build a game about deep sea exploration'), true);
  assert.equal(isGameWorkIntent('Skapa ett spel med en flygande robot'), true);
  assert.equal(isGameWorkIntent('Build a marketing website'), false);
});
