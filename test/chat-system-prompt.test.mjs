import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeChatOperatorSystemPrompt,
  shouldIncludeEngineeringProductionGuidance,
  shouldIncludeGameProductionGuidance,
  shouldIncludeWebProductionGuidance
} from '../src/runner/chat-system-prompt.mjs';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';
import { webProductionGuidance } from '../src/core/web-production-guidance.mjs';

const GAME_BIBLE = 'OPEN-VOCABULARY GAME DESIGN CONTRACT';
const WEB_BIBLE = 'WEBSITES AND WEB APPS AT PREMIUM-STUDIO LEVEL';

test('news and repository turns omit the large game and website production bibles', () => {
  assert.equal(shouldIncludeGameProductionGuidance({
    message: 'What is the latest game engine news?'
  }), false);
  assert.equal(shouldIncludeWebProductionGuidance({
    message: 'What is the latest game engine news?'
  }), false);
  assert.equal(shouldIncludeGameProductionGuidance({
    message: 'Refactor the NyaNinja agent-model gateway and verify the full chain'
  }), false);
  assert.equal(shouldIncludeEngineeringProductionGuidance({
    policyMessage: 'Refactor the NyaNinja agent-model gateway and verify the full chain',
    executionReady: true
  }), true);

  const news = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'What is the latest game engine news?',
    policyMessage: 'What is the latest game engine news?',
    webSearch: true
  });
  assert.match(news, /SLOT_GAME_MODE_NOT_REQUESTED/);
  assert.doesNotMatch(news, new RegExp(GAME_BIBLE));
  assert.doesNotMatch(news, new RegExp(WEB_BIBLE));
  assert.ok(news.length < gameProductionGuidance().length + webProductionGuidance().length);
});

test('game and website turns keep their specialist production contracts', () => {
  assert.equal(shouldIncludeGameProductionGuidance({
    message: 'Build a multiplayer open-world game',
    newGameCreation: true
  }), true);
  assert.equal(shouldIncludeGameProductionGuidance({
    message: 'fix the jump',
    projectTaskKind: 'game'
  }), true);
  assert.equal(shouldIncludeGameProductionGuidance({
    message: 'Continue the mission. Finish a rendered preview of the current revised creature.',
    ownerGoal: 'Create an original animated non-humanoid creature and a rendered preview.'
  }), false);
  assert.equal(shouldIncludeWebProductionGuidance({
    message: 'Build a landing page for the studio',
    productTurn: true
  }), true);

  const game = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'Build a multiplayer open-world game',
    policyMessage: 'Build a multiplayer open-world game',
    newGameCreation: true,
    workspaceAvailable: true
  });
  assert.match(game, new RegExp(GAME_BIBLE));
  assert.match(game, /NEW-GAME IDENTITY PROTOCOL/);
  assert.doesNotMatch(game, new RegExp(WEB_BIBLE));

  const web = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'Build a landing page for the studio',
    policyMessage: 'Build a landing page for the studio',
    productTurn: true,
    workspaceAvailable: true
  });
  assert.match(web, new RegExp(WEB_BIBLE));
  assert.doesNotMatch(web, new RegExp(GAME_BIBLE));
});

test('a full operational turn compiles a decision-local prompt instead of the specialist encyclopedia', () => {
  const prompt = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'Continue the mission. Finish a rendered preview of the current revised creature.',
    ownerGoal: 'Create an original animated non-humanoid creature and a rendered preview.',
    policyMessage: 'Create an original animated non-humanoid creature and a rendered preview.',
    workspaceAvailable: true,
    executionReady: true
  });
  assert.match(prompt, /observe → decide → act → inspect → adapt/);
  assert.match(prompt, /capability_acquire/);
  assert.match(prompt, /Stop for owner approval/);
  assert.match(prompt, /\/workspace\/\.artifacts/);
  assert.match(prompt, /preview\.internal/);
  assert.doesNotMatch(prompt, new RegExp(GAME_BIBLE));
  assert.doesNotMatch(prompt, new RegExp(WEB_BIBLE));
  assert.doesNotMatch(prompt, /browser_site_audit/);
  assert.ok(prompt.length < 8_000, 'decision prompt bytes ' + prompt.length);

  const engineering = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja.',
    policyMessage: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja.',
    repositoryEngineering: true,
    executionReady: true,
    workspaceAvailable: true
  });
  assert.match(engineering, /mission_commit_plan/);
  assert.match(engineering, /mission_laboratory_/);
  assert.match(engineering, /\/opt\/nyaninja-source/);
  assert.match(engineering, /update_plan is display-only/);
});

test('simple and inspect prompt scopes stay short and tool-bounded', () => {
  const simple = composeChatOperatorSystemPrompt({
    promptScope: 'simple',
    policyMessage: 'Explain DNS',
    directKnowledgeQuestion: true
  });
  assert.match(simple, /knowledge question/);
  assert.doesNotMatch(simple, /observe → decide → act → inspect → adapt/);
  assert.ok(simple.length < 500);

  const inspect = composeChatOperatorSystemPrompt({
    promptScope: 'inspect',
    policyMessage: 'Inspect Neuralwiz/nyaninja health route'
  });
  assert.match(inspect, /github_inspect_public_source/);
  assert.doesNotMatch(inspect, new RegExp(GAME_BIBLE));
});
