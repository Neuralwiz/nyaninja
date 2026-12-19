import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatAgentPolicy, chatReasoningEffort, chatModelForMessage, isQuickBoundedGameRequest,
  isQuickArcadeRequest, projectAssetScopeForGoal, shouldOfferGameAssetTools,
  sourcesReadFromReceipts, swedishToolLabel, isBrowserExecutionRequest, shouldResumeRepairVerification
} from '../src/runner/chat-policy.mjs';

test('chat policy keeps bounded-game optimization narrow and backwards compatible', () => {
  const prompt = 'Skapa ett enkelt Snake-spel med poäng och restart-knapp';
  assert.equal(isQuickBoundedGameRequest(prompt), true);
  assert.equal(isQuickArcadeRequest(prompt), true);
  assert.equal(isQuickBoundedGameRequest('Build a multiplayer open-world game'), false);
  assert.equal(chatReasoningEffort({ message: prompt }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Bygg ett stort RPG med berättelse' }), 'medium');
  assert.equal(chatReasoningEffort({ message: 'Explain DNS' }), null);
  assert.equal(chatReasoningEffort({ message: 'What is the latest game engine news?' }), null);
  assert.equal(chatReasoningEffort({ message: 'Build a multiplayer open-world game' }), 'medium');
});

test('chat model routing uses the economical model by default and escalates complex engineering', () => {
  assert.equal(chatModelForMessage({ message: 'Explain DNS' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'How is NyaNinja doing today?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'What is the latest game engine news?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Explain what a roguelike is' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Build a multiplayer open-world game' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Audit NyaNinja for unnecessary paid API calls and security bugs' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Can the webagent sign into a site?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'What is NyaNinja?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Explain Godot' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'How does the WebAgent work?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Skapa ett enkelt Snake-spel' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Refactor the NyaNinja agent-model gateway and verify the full chain' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Build a multiplayer open-world game' }), 'grok-4.7');
});

test('interactive website tasks are escalated while explanatory WebAgent questions stay economical', () => {
  const chessRequest = 'Kan du gå in på min Chess hemsida och spela en match och där jag kan se i webby eller något medans du spelar? Inne på min railway finns sovereign chess hostat där du kan spela mot stockfish';
  assert.equal(isBrowserExecutionRequest(chessRequest), true);
  assert.equal(chatModelForMessage({ message: chessRequest }), 'grok-4.7');
  assert.equal(chatReasoningEffort({ message: chessRequest }), 'medium');
  assert.equal(isBrowserExecutionRequest('How does the WebAgent work?'), false);
  assert.equal(isBrowserExecutionRequest('Can the webagent sign into a site?'), false);
  assert.equal(chatModelForMessage({ message: 'How does the WebAgent work?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Can the webagent sign into a site?' }), 'grok-4.3');
  assert.equal(isBrowserExecutionRequest('Can you open my chess website and play a match?'), true);
  assert.equal(isBrowserExecutionRequest('Find my Sovereign Chess service in Railway'), true);
  assert.equal(chatModelForMessage({ message: 'Find my Sovereign Chess service in Railway' }), 'grok-4.7');
  const simpleBrowserGame = 'Play a simple game in my browser';
  assert.equal(isQuickBoundedGameRequest(simpleBrowserGame), true);
  assert.equal(chatModelForMessage({ message: simpleBrowserGame }), 'grok-4.7');
  assert.equal(chatReasoningEffort({ message: simpleBrowserGame }), 'medium');
  const browserPolicy = chatAgentPolicy({ message: simpleBrowserGame });
  assert.equal(browserPolicy.maxSteps, 100);
  assert.equal(browserPolicy.maxToolCalls, 300);
});

test('pending repair verification resumes only for a project continuation, not ordinary questions', () => {
  assert.equal(shouldResumeRepairVerification('Fortsätt med reparationen och verifiera ändringen'), true);
  assert.equal(shouldResumeRepairVerification('Continue the repair and verify the change'), true);
  assert.equal(shouldResumeRepairVerification('Kör på'), true);
  assert.equal(shouldResumeRepairVerification('What does repair verification mean?'), false);
  assert.equal(shouldResumeRepairVerification('Vad tycker du om schack?'), false);
  assert.equal(shouldResumeRepairVerification('Explain how the repair verifier works'), false);
});

test('chat policy preserves mission execution budgets', () => {
  const quick = chatAgentPolicy({ message: 'Skapa ett enkelt Snake-spel' });
  const normal = chatAgentPolicy({ message: 'Explain DNS' });
  const paidNormal = chatAgentPolicy({ message: 'Explain DNS', modelProvider: 'xai' });
  const localNormal = chatAgentPolicy({ message: 'Explain DNS', modelProvider: 'ollama' });
  assert.equal(quick.maxSteps, 36);
  assert.equal(quick.maxToolCalls, 56);
  assert.equal(normal.maxSteps, 100);
  assert.equal(normal.maxToolCalls, 300);
  assert.equal(paidNormal.maxModelTimeoutRetries, 0);
  assert.equal(localNormal.maxModelTimeoutRetries, 1);
  assert.equal(quick.maxModelTimeoutRetries, 0);
});

test('asset scope follows current task and product intent', () => {
  assert.equal(projectAssetScopeForGoal('Create a Diablo-like game', 'Make armor more detailed'), 'game');
  assert.equal(projectAssetScopeForGoal('Create a game', 'Build a website for the studio'), 'product');
  assert.equal(projectAssetScopeForGoal('Create a website', 'Add a game trailer'), 'product');
});

test('tool labels have stable fallbacks and asset availability is configuration based', () => {
  assert.equal(swedishToolLabel('browser_act'), 'Utför ett webbsteg');
  assert.equal(swedishToolLabel('browser_unknown'), 'Arbetar i webbläsaren');
  assert.equal(shouldOfferGameAssetTools('configured'), true);
  assert.equal(shouldOfferGameAssetTools(' '), false);
  assert.equal(shouldOfferGameAssetTools(null), false);
});

test('read-source projection accepts only successful read receipts and bounds output', () => {
  const receipts = [
    { kind: 'tool', status: 'ok', name: 'web_read', output: { status: 'ok', url: 'https://example.com/a', title: 'A', totalChars: 12 } },
    { kind: 'tool', status: 'failed', name: 'web_read', output: { status: 'ok', url: 'https://example.com/b' } },
    { kind: 'tool', status: 'ok', name: 'browser_read', output: { status: 'error', url: 'https://example.com/c' } }
  ];
  assert.deepEqual(sourcesReadFromReceipts(receipts), [
    { title: 'A', url: 'https://example.com/a', via: 'web_read', receiptId: null, chars: 12 }
  ]);
});


test('substantial Swedish and English codebase improvement requests use expert model and reasoning', () => {
  for (const message of [
    'Kan du granska NyaNinja och hitta buggar och förbättringar i kodbasen?',
    'Fortsätt förbättra NyaNinjas kodbas och åtgärda fel i hela systemet',
    'Audit the NyaNinja repository, find bugs and improve its architecture',
    'Continue improving the codebase and refactor the broken integration paths',
    'Kan du hjälpa mig att få ihop så att NyaNinja kan jobba bättre och köra längre kodförbättrings uppdrag och hitta fel och förbättringar?'
  ]) {
    assert.equal(chatModelForMessage({ message }), 'grok-4.7', message);
    assert.equal(chatReasoningEffort({ message }), 'medium', message);
    const policy = chatAgentPolicy({ message });
    assert.equal(policy.maxSteps, 100);
    assert.equal(policy.maxToolCalls, 300);
    assert.equal(policy.maxRunMs, 1_200_000);
  }
  assert.equal(chatModelForMessage({ message: 'What is a code review?' }), 'grok-4.3');
});
