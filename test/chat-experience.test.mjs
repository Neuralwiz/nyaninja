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
  assert.match(guidance, /Named-platform discovery/);
  assert.match(guidance, /Do not immediately ask for a deployment URL/);
  assert.match(guidance, /first-party dashboard in the persistent browser/);
  assert.match(guidance, /Live interactive tasks/);
  assert.match(guidance, /search_web may supply a candidate URL/);
  assert.match(guidance, /Do not substitute public web search or web_read for interactive website work/);
  assert.match(guidance, /verify the opponent response before moving again/);
  assert.match(guidance, /AUTHENTICATED WEBSITE TASKS/);
  assert.match(guidance, /Open the exact site with browser_act navigate/);
  assert.match(guidance, /call browser_handoff immediately/);
  assert.match(guidance, /call ask_owner with 2–6 concrete options/);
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
  assert.match(guidance, /NYANINJA SELF-INTERACTION AND CONVERSATION QA/);
  assert.match(guidance, /separate browser tab with browser_tabs open/);
  assert.match(guidance, /browser_devtools to capture console errors/);
  assert.match(guidance, /small, deliberate set of test messages/);
  assert.match(guidance, /time-to-first-meaningful-feedback/);
  assert.match(guidance, /Do not trigger a recursive self-audit/);
  assert.match(guidance, /Never claim a fix or deployment from a source edit alone/);
});

test('chat guidance explains that web search remains available when the preference is off', () => {
  assert.match(chatConversationGuidance({ webSearchEnabled: false }), /may still be used/);
});

test('chat failures are localized and never expose provider internals by default', () => {
  assert.match(chatFailureMessage('XAI_RATE_LIMITED', 'Kan du fortsätta?'), /Grok är tillfälligt överbelastad/);
  assert.match(chatFailureMessage('XAI_RATE_LIMITED', 'Can you continue?'), /Grok is temporarily busy/);
  assert.match(chatFailureMessage('UNKNOWN_INTERNAL_ERROR', 'Hej'), /Inget obekräftat arbete/);
  assert.doesNotMatch(chatFailureMessage('UNKNOWN_INTERNAL_ERROR', 'Hej'), /UNKNOWN_INTERNAL_ERROR/);
  assert.doesNotMatch(chatFailureMessage('COST_CEILING_EXCEEDED', 'Kan du fortsätta?'), /Skriv fortsätt/);
  assert.match(chatFailureMessage('MODEL_TIMEOUT', 'Kan du fortsätta?'), /sparade framsteg/);
  assert.match(chatFailureMessage('COST_CEILING_EXCEEDED', 'Kan du fortsätta?'), /återstående budgeten/);
  assert.match(chatFailureMessage('ZERO_CREDITS', 'Kan du fortsätta?'), /xAI-krediterna är slut/);
  assert.doesNotMatch(chatFailureMessage('COST_CEILING_EXCEEDED', 'Kan du fortsätta?'), /0\.\d{4}|USD/);
  assert.match(chatFailureMessage('OWNER_CONTINUATION_NOT_WAITING', 'Kan du publicera utkastet?'), /väntande godkännande eller val/);
  assert.match(chatFailureMessage('MISSION_NOT_ACTIVE', 'Continue the previous work.'), /already closed/);
  assert.match(chatFailureMessage('MISSION_RECOVERY_REQUIRED', 'Fortsätt uppdraget'), /avbrutet körsteg/);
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
  assert.match(chatConversationGuidance(), /append exactly three distinct, immediately sendable next requests/);
  assert.match(chatConversationGuidance(), /Omit the trailer for small talk, pending decisions, approvals or failed runs/);
  assert.match(chatConversationGuidance(), /quiet IDE chat/);
});

test('owner voice note keeps run narration in the owner language and quiet', async () => {
  const { ownerVoiceNote } = await import('../src/core/chat-experience.mjs');
  assert.match(ownerVoiceNote('Skapa ett snyggt roligt diablo liknande spel'), /natural Swedish, even when tool output is English/);
  assert.match(ownerVoiceNote('Build a dungeon crawler'), /language of the owner's latest message/);
  assert.match(ownerVoiceNote('hej'), /at most one short sentence/);
});

 test('visual composition guidance keeps native cards bounded and previews exceptional', () => {
  const guidance = chatConversationGuidance();
  assert.match(guidance, /closed fenced visual-cards block/);
  assert.match(guidance, /JSON array of 1–6 objects/);
  assert.match(guidance, /exact tool-returned Wikimedia image URLs and attribution/);
  assert.match(guidance, /Never turn every answer into a card or dashboard/);
  assert.match(guidance, /label illustrative or simulated data explicitly/);
});
