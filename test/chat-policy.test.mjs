import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatAgentPolicy, chatReasoningEffort, chatModelForMessage, isQuickBoundedGameRequest,
  isQuickArcadeRequest, isGameContinuationRequest, projectAssetScopeForGoal, shouldOfferGameAssetTools,
  sourcesReadFromReceipts, swedishToolLabel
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

test('existing-game continuation gets a bounded engineering policy without changing ordinary chat budgets', () => {
  const request = 'Fortsätt utveckla och förbättra Askvakt spelet';
  assert.equal(isGameContinuationRequest(request), true);
  assert.equal(chatModelForMessage({ message: request }), 'grok-4.7');
  assert.equal(chatReasoningEffort({ message: request }), 'medium');
  assert.equal(isGameContinuationRequest('Create a new simple Snake game'), false);
  assert.equal(isGameContinuationRequest('Fortsätt förbättra NyaNinja hemsidan'), false);
  const policy = chatAgentPolicy({ message: request, modelProvider: 'xai' });
  assert.equal(policy.maxSteps, 60);
  assert.equal(policy.maxToolCalls, 144);
  assert.equal(policy.maxCallsPerStep, 4);
  assert.equal(policy.maxRunMs, 900_000);
  assert.equal(policy.maxModelRetries, 1);
  assert.equal(policy.maxModelTimeoutRetries, 0);
  assert.equal(chatAgentPolicy({ message: 'Explain DNS' }).maxToolCalls, 300);
});

test('asset scope follows current task and product intent', () => {
  assert.equal(projectAssetScopeForGoal('Create a Diablo-like game', 'Make armor more detailed'), 'game');
  assert.equal(projectAssetScopeForGoal('Create a game', 'Build a website for the studio'), 'product');
  assert.equal(projectAssetScopeForGoal('Create a website', 'Add a game trailer'), 'product');
});

test('tool labels have stable fallbacks and asset availability is configuration based', () => {
  assert.equal(swedishToolLabel('browser_act'), 'Utför ett webbsteg');
  assert.equal(swedishToolLabel('game_asset_inspect'), 'Mäter befintlig spelgrafik');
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
