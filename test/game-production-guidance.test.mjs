import test from 'node:test';
import assert from 'node:assert/strict';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';

test('game production guidance preserves genre-defining interactions instead of genericizing games', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'Preserve the requested genre',
    'generic arena/wave shooter',
    'steering and track progression',
    'tactical decisions and turns',
    'gathering/crafting/survival pressure',
    'real-time combat/build/loot progression'
  ]) assert.ok(guidance.includes(phrase), 'missing guidance: ' + phrase);
});

test('game production guidance defines a playable slice and honest verification boundary', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'responsive player input',
    'success/failure condition',
    'reliable restart',
    'deterministic timing',
    'real browser input',
    'gameplay_probe_artifact',
    'a screenshot or clean render is not gameplay proof',
    'do not label the game gameplay-verified',
    'Do not claim production-scale content'
  ]) assert.ok(guidance.includes(phrase), 'missing guidance: ' + phrase);
});

test('game workflow explicitly uses project mapping and targeted source search before edits', () => {
 const guidance = gameProductionGuidance();
 assert.ok(guidance.includes('call game_inspect_project'));
 assert.ok(guidance.includes('Use workspace_search'));
 assert.ok(guidance.includes('player update loop'));
 assert.ok(guidance.includes('smallest coherent set of files'));
});
