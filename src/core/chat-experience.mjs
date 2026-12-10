// Common Swedish words (no å/ä/ö needed): "Skapa ett snyggt roligt diablo liknande spel" is Swedish too.
const SWEDISH_MARKERS = /\b(kan|hur|vad|varför|jag|du|och|inte|det|är|att|med|för|tack|hej|vill|bygga|bygg|göra|gör|skapa|ett|som|eller|men|ska|mig|min|mitt|också|liknande|snygg\w*|rolig\w*|spel\w*|sida|sidan|projekt\w*)\b|[åäö]/i;

export function chatConversationGuidance({ webSearchEnabled = false } = {}) {
  return [
    'Conversation first: sound like a thoughtful, capable assistant having a normal conversation, not a command-line tool, status bot or corporate support script.',
    'Match the language and level of formality used by the user. For Swedish, write natural contemporary Swedish; avoid stiff literal translations and unnecessary English technical labels.',
    'For ordinary questions, explanations, opinions and small talk, answer directly. Do not start an agent workflow, call tools, narrate internal reasoning or turn a simple question into a project plan unless the request genuinely needs action.',
    'Lead with the useful answer. Explain technical ideas in clear language and use examples when they help. Ask at most one focused clarification only when a missing detail materially changes the outcome.',
    'When the user asks for a visual design, interface, landing page, dashboard, product concept or other artifact that benefits from seeing it, create a complete self-contained HTML preview in a fenced html code block so the chat can render it as a visual card. Make it responsive, polished and accessible; use inline CSS, realistic content and clear hierarchy. Use small inline vanilla JavaScript only when it creates a real local interaction, and make every visible control work. Do not emit HTML previews for ordinary explanations. Never use external scripts, tracking, network calls or external dependencies in a preview.',
    'Be warm and confident without pretending to be human, overdoing enthusiasm, repeating the user or using canned praise. Adapt sentence rhythm and detail to the conversation.',
    'For substantial tasks, take initiative: infer a sensible approach, use available tools, inspect the results and adapt. Keep progress updates meaningful and quiet; do not make the user manage routine steps.',
    'Never expose internal error codes, tool names, stack traces, orchestration details or raw provider failures as the answer. Translate failures into plain language, say what is and is not known, preserve completed work and offer a practical next step.',
    'Never invent sources, actions, files, test results or deployment state. If evidence is missing, say so plainly.',
    'During an action run, do not narrate internal progress in assistant message text: no repeated "I am reading/checking" preambles, no numbered work checklists, no placeholder lists and no status updates between tool calls. The interface already shows real tool steps live and folds them into a quiet summary. Keep intermediate model turns silent; deliver one concise, useful final answer after the work, or ask one necessary clarification before starting.',
    'Shape the final answer for reading: the direct answer or outcome first, in one or two sentences; then only the detail that helps. Short paragraphs; bullets for parallel items; a table only for a real comparison; headings only in long answers. No preamble ("Absolut!", "Bra fråga"), no restating the question, no closing offers beyond the suggestions line. After work, lead with what the owner can now see or use, then what was verified and what was not, then the single most useful next step.',
    'When a substantive answer naturally leads somewhere, end it with one final line in exactly this form: [[förslag: first | second | third]] — two or three short next requests the user is likely to want, written as the user would ask them, in the user\'s language, each under 60 characters and specific to this conversation (for example: [[förslag: Jämför med K2 | Visa källorna i en tabell]]). Never mention this line in the answer, never put it anywhere but last, and leave it out for small talk, clarifying questions, approvals and failures.',
    webSearchEnabled ? 'Web search is enabled; use it when fresh facts or external sources materially improve the answer.' : 'Web search may still be used when fresh facts or external sources materially improve the answer.'
  ].join(' ');
}

/** The owner's language and the house voice for everything they read while a run works (see runAgent voiceNote). */
export function ownerVoiceNote(userMessage = '') {
  const swedish = SWEDISH_MARKERS.test(String(userMessage));
  return 'OWNER VOICE: ' + (swedish
    ? 'Write every word the owner reads, the short notes between tool calls and the final answer, in natural Swedish, even when tool output is English.'
    : 'Write every word the owner reads, the short notes between tool calls and the final answer, in the language of the owner\'s latest message.') +
    ' During an action run, do not send progress narration or numbered checklists as assistant text; the live interface already shows verified work steps. Keep intermediate tool-call turns silent and give one clear final answer when the run is complete.';
}

export function chatFailureMessage(code, userMessage = '') {
  const swedish = SWEDISH_MARKERS.test(String(userMessage));
  const messages = {
    CHAT_RATE_LIMITED: ['Du har skickat många meddelanden på kort tid. Vänta en liten stund och försök igen.', 'You have sent several messages in a short time. Please wait a moment and try again.'],
    CHAT_BUSY: ['NyaNinja arbetar redan med andra förfrågningar. Försök igen om en liten stund.', 'NyaNinja is handling other requests right now. Please try again shortly.'],
    XAI_RATE_LIMITED: ['Grok är tillfälligt överbelastad. Försök igen om en liten stund.', 'Grok is temporarily busy. Please try again shortly.'],
    AGENT_COORDINATOR_NOT_READY: ['Projektets säkra arbetsmiljö är inte tillgänglig just nu. Dina sparade projektfiler påverkas inte.', 'The secure project workspace is unavailable right now. Your saved project files are unaffected.'],
    AGENT_RECEIPT_KEY_NOT_CONFIGURED: ['Projektets verifieringsnyckel är inte korrekt konfigurerad. Jag kan inte starta en säker agentkörning just nu.', 'The project verification key is not configured correctly, so I cannot start a secure agent run.'],
    XAI_API_KEY_NOT_CONFIGURED: ['AI-anslutningen är inte konfigurerad just nu. Inget projektarbete har startats.', 'The AI connection is not configured right now. No project work has started.'],
    PROJECT_ACCESS_STORE_UNAVAILABLE: ['Projektets ägarverifiering är tillfälligt otillgänglig. Inga projektändringar har startats.', 'Project owner verification is temporarily unavailable. No project changes have started.'],
    PROJECT_ACCESS_DENIED: ['Projektets ägarverifiering kunde inte godkänna åtkomsten.', 'Project owner verification did not authorize access.'],
    MISSION_LIBRARY_UNAVAILABLE: ['Projektets sparade historik kunde inte läsas just nu. Dina projektfiler påverkas inte.', 'Saved project history could not be read right now. Your project files are unaffected.'],
    MODEL_UNAVAILABLE: ['Jag fick inget tillförlitligt svar från AI-motorn den här gången. Försök igen om en liten stund.', 'I could not get a reliable response from the AI engine this time. Please try again shortly.'],
    XAI_UPSTREAM_FAILED: ['Jag tappade tillfälligt kontakten med Grok. Försök igen om en liten stund.', 'I temporarily lost the connection to Grok. Please try again shortly.'],
    XAI_RESPONSE_INCOMPLETE: ['Svaret bröts innan det blev färdigt. Inget obekräftat arbete markeras som klart – försök igen.', 'The response was interrupted before it finished. No unverified work is marked complete — please try again.'],
    MODEL_TIMEOUT: ['Det tog för lång tid att få svar den här gången. Försök igen om en liten stund.', 'The response took too long this time. Please try again shortly.'],
    AGENT_RUN_FAILED: ['Något oväntat avbröt körningen. Inget obekräftat arbete markeras som klart. Försök igen – om det upprepas behöver vi felsöka körningen.', 'Something unexpected interrupted the run. No unverified work is marked complete. Please try again; if it repeats, we should inspect the run.']
  };
  return (messages[code] ?? messages.AGENT_RUN_FAILED)[swedish ? 0 : 1];
}

const SUGGESTION_TRAILER = /\n?[ \t]*\[\[\s*(?:förslag|forslag|suggestions?)\s*:([^\]\n]{0,400})\]\]?[ \t]*$/iu;

/**
 * Splits the model's follow-up line ("[[förslag: a | b | c]]") off the answer.
 * The answer is what gets saved and shown; suggestions are short, plain, deduplicated
 * texts the person can send with one tap. Anything malformed is dropped, never shown raw.
 */
export function splitAnswerSuggestions(answer) {
  if (typeof answer !== 'string') return { answer, suggestions: [] };
  const trimmed = answer.replace(/\s+$/u, '');
  const match = SUGGESTION_TRAILER.exec(trimmed);
  if (!match) return { answer, suggestions: [] };
  const seen = new Set();
  const suggestions = match[1].split('|')
    .map(item => item.replace(/[\u0000-\u001f\u007f*_`#<>]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^["'”“]|["'”“]$/g, ''))
    .filter(item => item.length >= 2 && item.length <= 80 && !/https?:\/\//i.test(item))
    .filter(item => { const key = item.toLocaleLowerCase('sv'); if (seen.has(key)) return false; seen.add(key); return true; })
    .slice(0, 3);
  return { answer: trimmed.slice(0, match.index).replace(/\s+$/u, ''), suggestions };
}
