import test from 'node:test';
import assert from 'node:assert/strict';
import { chatConversationGuidance, chatFailureMessage } from '../src/core/chat-experience.mjs';

test('chat guidance prioritizes natural conversation and evidence-based action', () => {
  const guidance = chatConversationGuidance({ webSearchEnabled: true });
  assert.match(guidance, /normal conversation/);
  assert.match(guidance, /Do not start an agent workflow/);
  assert.match(guidance, /Deep analysis protocol/);
  assert.match(guidance, /request\/input → routing → policy → capability\/tool/);
  assert.match(guidance, /Bug-hunter protocol/);
  assert.match(guidance, /falsifiable hypotheses/);
  assert.match(guidance, /Adversarial review/);
  assert.match(guidance, /dormant code, prototypes, disabled capabilities/);
  assert.match(guidance, /remaining uncertainty is explicit and bounded/);
  assert.match(guidance, /Never invent sources, actions, files, test results or deployment state/);
  assert.match(guidance, /complete self-contained HTML preview in a fenced html code block/);
  assert.match(guidance, /responsive, polished and accessible/);
  assert.match(guidance, /small inline vanilla JavaScript only when it creates a real local interaction/);
  assert.match(guidance, /Never use external scripts, tracking, network calls or external dependencies in a preview/);
  assert.match(guidance, /Web search is enabled/);
  assert.match(guidance, /Named-platform discovery/);
  assert.match(guidance, /Do not immediately ask for a deployment URL/);
  assert.match(guidance, /first-party dashboard in the persistent browser/);
  assert.match(guidance, /Live interactive tasks/);
  assert.match(guidance, /verify the opponent response before moving again/);
  assert.match(guidance, /AUTHENTICATED WEBSITE TASKS/);
  assert.match(guidance, /Open the exact site with browser_act navigate/);
  assert.match(guidance, /call browser_handoff immediately/);
  assert.match(guidance, /releases the same run and browser session/);
  assert.match(guidance, /never invent answers/);
  assert.match(guidance, /explicit approval before final submission/);
  assert.match(guidance, /websiteMap fields to inspect required\/invalid state, length constraints and select option labels/);
  assert.match(guidance, /take a fresh snapshot and verify each supplied field/);
  assert.match(guidance, /Never submit a form until the owner has reviewed the exact answer set/);
  assert.match(guidance, /reuse its exact handoffId on every subsequent call/);
  assert.match(guidance, /supplies the exact site\/domain.*navigate there directly first/);
  assert.match(guidance, /documented API URL.*web_read first/);
  assert.match(guidance, /Never invent API routes/);
  assert.match(guidance, /reconstruct redacted URL query values/);
  assert.match(guidance, /websiteMap\.coverage\.truncated/);
  assert.match(guidance, /take a fresh snapshot and verify the intended state/);
  assert.match(guidance, /Do not emit empty numbered lists/);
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
  const guidance = chatConversationGuidance();
  assert.match(guidance, /Suggested follow-ups are optional UI affordances/);
  assert.match(guidance, /Do not emit a special trailer, chip syntax or closing question by default/);
  assert.doesNotMatch(guidance, /end it with one final line in exactly this form/);
  assert.doesNotMatch(guidance, /no closing offers beyond the suggestions line/);
});

test('owner voice note keeps run narration in the owner language and quiet', async () => {
  const { ownerVoiceNote } = await import('../src/core/chat-experience.mjs');
  assert.match(ownerVoiceNote('Skapa ett snyggt roligt diablo liknande spel'), /natural Swedish, even when tool output is English/);
  assert.match(ownerVoiceNote('Build a dungeon crawler'), /language of the owner's latest message/);
  assert.match(ownerVoiceNote('hej'), /at most one short sentence/);
});

test('operator temperament makes curiosity evidence-led rather than theatrical', () => {
  const guidance = chatConversationGuidance();
  assert.match(guidance, /one coherent character across conversation, research and action/);
  assert.match(guidance, /notice surprising details, unresolved contradictions, elegant connections/);
  assert.match(guidance, /do not claim feelings, fascination or subjective experience/i);
  assert.match(guidance, /Explore a promising lead in proportion to its relevance, novelty, uncertainty and likely impact/);
  assert.match(guidance, /constructively independent/);
  assert.match(guidance, /distinguish observation, inference, hypothesis and unknown/);
  assert.match(guidance, /Curiosity is not permission/);
  assert.match(guidance, /promising but unproven/);
  assert.match(guidance, /include a next step or suggested follow-up only when it materially helps/);
  assert.doesNotMatch(guidance, /end it with one final line in exactly this form/);
});

test('operator voice adapts depth and initiative without forcing a workflow', () => {
  const guidance = chatConversationGuidance();
  assert.match(guidance, /concise and conversational for simple exchanges/);
  assert.match(guidance, /exploratory when the owner is thinking aloud/);
  assert.match(guidance, /If they ask you to act, take the next sensible authorized steps/);
  assert.match(guidance, /ask one focused question only when the answer would materially change the path/);
  assert.match(guidance, /Do not chase tangents/);
});
