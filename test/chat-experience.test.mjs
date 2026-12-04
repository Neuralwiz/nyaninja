import test from 'node:test';
import assert from 'node:assert/strict';
import { chatConversationGuidance, chatFailureMessage } from '../src/core/chat-experience.mjs';

test('chat guidance prioritizes natural conversation and evidence-based action', () => {
  const guidance = chatConversationGuidance({ webSearchEnabled: true });
  assert.match(guidance, /normal conversation/);
  assert.match(guidance, /Do not start an agent workflow/);
  assert.match(guidance, /Never invent sources, actions, files, test results or deployment state/);
  assert.match(guidance, /Web search is enabled/);
});

test('chat guidance explains that web search remains available when the preference is off', () => {
  assert.match(chatConversationGuidance({ webSearchEnabled: false }), /may still be used/);
});

test('chat failures are localized and never expose provider internals by default', () => {
  assert.match(chatFailureMessage('XAI_RATE_LIMITED', 'Kan du fortsätta?'), /Grok är tillfälligt överbelastad/);
  assert.match(chatFailureMessage('XAI_RATE_LIMITED', 'Can you continue?'), /Grok is temporarily busy/);
  assert.match(chatFailureMessage('UNKNOWN_INTERNAL_ERROR', 'Hej'), /Inget obekräftat arbete/);
  assert.doesNotMatch(chatFailureMessage('UNKNOWN_INTERNAL_ERROR', 'Hej'), /UNKNOWN_INTERNAL_ERROR/);
});
