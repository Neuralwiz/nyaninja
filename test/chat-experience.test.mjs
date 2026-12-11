import test from 'node:test';
import assert from 'node:assert/strict';
import { chatConversationGuidance, chatFailureMessage } from '../src/core/chat-experience.mjs';

test('chat guidance prioritizes natural conversation and evidence-based action', () => {
  const guidance = chatConversationGuidance({ webSearchEnabled: true });
  assert.match(guidance, /normal conversation/);
  assert.match(guidance, /Do not start an agent workflow/);
  assert.match(guidance, /Never invent sources, actions, files, test results or deployment state/);
  assert.match(guidance, /complete self-contained HTML preview in a fenced html code block/);
  assert.match(guidance, /responsive, polished and accessible/);
  assert.match(guidance, /small inline vanilla JavaScript only when it creates a real local interaction/);
  assert.match(guidance, /Never use external scripts, tracking, network calls or external dependencies in a preview/);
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

test('follow-up suggestions are split off the answer, cleaned, deduplicated and capped', async () => {
  const { splitAnswerSuggestions } = await import('../src/core/chat-experience.mjs');
  assert.deepEqual(splitAnswerSuggestions('Everest är 8 849 m.\n\n[[förslag: Jämför med K2 | Visa källorna i en tabell | jämför med K2 | Läs https://evil.example | Fjärde]]'),
    { answer: 'Everest är 8 849 m.', suggestions: ['Jämför med K2', 'Visa källorna i en tabell', 'Fjärde'] });
  assert.deepEqual(splitAnswerSuggestions('Svar\n[[Suggestions: **Try** again]]   '), { answer: 'Svar', suggestions: ['Try again'] });
  // Only a final trailer counts; anything mid-text is left alone and nothing raw leaks into chips.
  assert.deepEqual(splitAnswerSuggestions('Text [[förslag: a | b]] mitt i.'), { answer: 'Text [[förslag: a | b]] mitt i.', suggestions: [] });
  assert.deepEqual(splitAnswerSuggestions('Inget här.'), { answer: 'Inget här.', suggestions: [] });
  assert.match(chatConversationGuidance(), /\[\[förslag: first \| second \| third\]\]/);
});

test('owner voice note keeps run narration in the owner language and quiet', async () => {
  const { ownerVoiceNote } = await import('../src/core/chat-experience.mjs');
  assert.match(ownerVoiceNote('Skapa ett snyggt roligt diablo liknande spel'), /natural Swedish, even when tool output is English/);
  assert.match(ownerVoiceNote('Build a dungeon crawler'), /language of the owner's latest message/);
  assert.match(ownerVoiceNote('hej'), /at most one short sentence/);
});


test('cost ceiling failures are explained plainly without exposing internal error codes', () => {
  const message = chatFailureMessage('COST_CEILING_EXCEEDED', 'Bygg klart projektet');
  assert.match(message, /kostnadsgräns är nådd/i);
  assert.match(message, /sparat finns kvar/i);
  assert.doesNotMatch(message, /COST_CEILING_EXCEEDED/);
});
