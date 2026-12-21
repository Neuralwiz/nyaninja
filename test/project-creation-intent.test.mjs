import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isGameContinuationRequest,
  isNewGameCreationRequest,
  resolveCreativeGameGoal,
  shouldForkNewProject
} from '../src/core/project-creation-intent.mjs';

test('creative game prompts are new-game creation even without the word nytt/new', () => {
  for (const prompt of [
    'Skapa ett Diablo-liknande spel',
    'Skapa ett snyggt roligt diablo liknande spel',
    'Bygg ett originellt plattformsspel med en röd panda',
    'Gör ett pusselspel i rymden',
    'Create a cozy farming game',
    'Make a racing game with neon tracks',
    'Utveckla ett diablo-liknande spel',
    'Jag vill skapa ett skräckspel i en ubåt',
    'Design a turn-based tactics game'
  ]) assert.equal(isNewGameCreationRequest(prompt), true, prompt);
});

test('asset and model requests that mention a genre stay out of new-game creation', () => {
  for (const prompt of [
    'Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.',
    'Create a cool 3D model of a final boss that would fit in a Diablo-like game.',
    'Gör en boss som passar i ett action-RPG'
  ]) assert.equal(isNewGameCreationRequest(prompt), false, prompt);
});

test('continuation and feature requests are not new-game creation', () => {
  for (const prompt of [
    'Fortsätt utveckla spelet',
    'Fortsätt med Askvakt',
    'Gör spelet bättre',
    'Bygg vidare på det befintliga spelet',
    'Förbättra grafiken och banorna',
    'Fixa det där rosa som syns i spelet',
    'Lägg till ett nytt spel-läge i det här spelet',
    'Skapa en ny fiende i spelet',
    'Create a new game mode in this project',
    'What makes a game interesting?'
  ]) assert.equal(isNewGameCreationRequest(prompt), false, prompt);
  for (const prompt of [
    'Fortsätt utveckla spelet',
    'Gör spelet bättre',
    'Bygg vidare på det befintliga spelet',
    'Fixa det där rosa som syns i spelet'
  ]) assert.equal(isGameContinuationRequest(prompt), true, prompt);
});

test('resolveCreativeGameGoal never lets a prior Askvakt goal override a new Diablo request', () => {
  assert.equal(
    resolveCreativeGameGoal({
      message: 'Skapa ett Diablo-liknande spel',
      ownerGoal: 'Fortsätt utveckla Askvakt.'
    }),
    'Skapa ett Diablo-liknande spel'
  );
  assert.equal(
    resolveCreativeGameGoal({
      message: 'Fortsätt utveckla spelet',
      ownerGoal: 'Fortsätt utveckla Askvakt.'
    }),
    'Fortsätt utveckla Askvakt.'
  );
  assert.equal(
    resolveCreativeGameGoal({
      message: 'Lägg till en boss',
      ownerGoal: 'Skapa ett Diablo-liknande spel',
      resumed: false
    }),
    'Skapa ett Diablo-liknande spel'
  );
});

test('shouldForkNewProject forks creative games even when a titled project and preview are open', () => {
  assert.equal(shouldForkNewProject({
    message: 'Skapa ett Diablo-liknande spel',
    currentTitle: 'Askvakt',
    startScreen: false,
    previewOpen: true
  }), true);
  assert.equal(shouldForkNewProject({
    message: 'Fortsätt med Askvakt',
    currentTitle: 'Askvakt',
    startScreen: false,
    previewOpen: true
  }), false);
  assert.equal(shouldForkNewProject({
    message: 'Bygg en enkel startsida',
    currentTitle: 'Askvakt',
    startScreen: true,
    previewOpen: false
  }), true);
});
