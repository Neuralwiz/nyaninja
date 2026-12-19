import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatAgentPolicy, chatReasoningEffort, chatModelForMessage, classifyChatComplexity, isQuickBoundedGameRequest,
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
  assert.equal(chatReasoningEffort({ message: 'Explain DNS' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'What is the latest game engine news?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Who builds industrial robots in Sweden?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Hur fungerar systemet?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Explain the system architecture' }), 'medium');
  assert.equal(chatReasoningEffort({ message: 'What is security?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'How much does this cost?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Review NyaNinja security architecture' }), 'medium');
  assert.equal(chatReasoningEffort({ message: 'Write a movie review' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'How can I improve my sleep?' }), 'low');
  assert.equal(chatReasoningEffort({ message: 'Improve NyaNinja recovery pipeline' }), 'medium');
  assert.equal(chatReasoningEffort({ message: 'Upgrade and improve the NyaNinja codebase architecture' }), 'medium');
  assert.equal(chatReasoningEffort({ message: 'Build a multiplayer open-world game' }), 'medium');
});

test('one complexity decision drives model, reasoning and bounded resource profile', () => {
  const ordinary = classifyChatComplexity({ message: 'Hur fungerar systemet?' });
  assert.deepEqual(ordinary, {
    tier: 'fast', model: 'grok-4.3', reasoningEffort: 'low', reason: 'ordinary_question_or_research'
  });
  const deep = classifyChatComplexity({ message: 'Review NyaNinja security architecture' });
  assert.deepEqual(deep, {
    tier: 'deep', model: 'grok-4.7', reasoningEffort: 'medium', reason: 'explicit_complex_work'
  });
  const resumed = classifyChatComplexity({ message: 'Upgrade NyaNinja architecture and verify the full codebase\nFortsätt' });
  assert.equal(resumed.tier, 'deep');
  assert.equal(resumed.model, 'grok-4.7');
  assert.equal(resumed.reasoningEffort, 'medium');
  const resumedBudget = chatAgentPolicy({ message: 'Fortsätt', classification: resumed });
  assert.equal(resumedBudget.maxRunMs, 1_200_000);
  assert.equal(resumedBudget.maxToolCalls, 300);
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
  assert.equal(chatModelForMessage({ message: 'Hur fungerar systemet?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Explain the system architecture' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'What is security?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'How much does this cost?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Review NyaNinja security architecture' }), 'grok-4.7');
  assert.equal(chatModelForMessage({ message: 'Write a movie review' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'How can I improve my sleep?' }), 'grok-4.3');
  assert.equal(chatModelForMessage({ message: 'Improve NyaNinja recovery pipeline' }), 'grok-4.7');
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
  assert.equal(normal.maxSteps, 16);
  assert.equal(normal.maxToolCalls, 32);
  assert.equal(normal.maxRunMs, 240_000);
  assert.equal(normal.modelTimeoutMs, 120_000);
  assert.equal(normal.toolTimeoutMs, 120_000);
  assert.equal(paidNormal.maxModelTimeoutRetries, 0);
  const deep = chatAgentPolicy({ message: 'Audit the NyaNinja codebase architecture and repair the full chain' });
  assert.equal(deep.maxSteps, 100);
  assert.equal(deep.maxToolCalls, 300);
  assert.equal(deep.maxRunMs, 1_200_000);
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
