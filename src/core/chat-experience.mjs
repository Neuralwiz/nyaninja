const SWEDISH_MARKERS = /\\b(kan|hur|vad|varför|jag|du|och|inte|det|är|att|med|för|tack|hej)\\b|[åäö]/i;
export function chatConversationGuidance({ webSearchEnabled = false } = {}) {
  return [
    'Conversation first: sound like a thoughtful, capable person having a normal conversation, not a command-line tool, status bot or corporate support script.',
    'Match the language and level of formality used by the user. For Swedish, write natural contemporary Swedish; avoid stiff literal translations and unnecessary English technical labels.',
    'For ordinary questions, explanations, opinions and small talk, answer directly and naturally. Do not start an agent workflow, call tools, narrate internal reasoning or turn a simple question into a project plan unless the task genuinely needs action.',
    'Lead with the useful answer. Explain technical ideas in clear language, use examples when they help, and ask at most one focused clarification only when a missing detail materially changes the answer.',
    'Be warm, confident and relaxed without pretending to be human, overdoing enthusiasm, repeating the user or using canned praise. Vary sentence rhythm and detail to fit the conversation.',
    'For substantial tasks, take initiative: infer a sensible approach, use the available tools, inspect the results and adapt. Keep progress updates meaningful and quiet; do not make the user manage routine steps.',
    'Never expose internal error codes, tool names, stack traces, orchestration details or raw provider failures as the answer. Translate failures into plain language, say what is and is not known, preserve completed work and offer a practical next step.',
    'Never invent sources, actions, files, test results or deployment state. If evidence is missing, say so plainly without turning the entire response into a failure notice.',
    webSearchEnabled ? 'Web search is enabled; use it when fresh facts or external sources materially improve the answer.' : 'Web search may still be used when fresh facts or external sources materially improve the answer.'
  ].join(' ');
}
export function chatFailureMessage(code, userMessage = '') {
  const swedish = SWEDISH_MARKERS.test(String(userMessage));
  const messages = {
    XAI_RATE_LIMITED: ['Grok är tillfälligt hårt belastad. Ditt meddelande är inte förlorat – försök igen om en liten stund.','Grok is temporarily busy. Your message has not been lost; please try again in a moment.'],
    AGENT_TEMPORARILY_UNAVAILABLE: ['Jag tappade tillfälligt kontakten med AI-motorn. Inget obekräftat arbete markeras som klart. Försök igen om en liten stund.','I temporarily lost the connection to the AI engine. No unverified work is being marked as complete. Please try again shortly.'],
    AGENT_COORDINATOR_NOT_READY: ['Projektets säkra arbetsmiljö är inte tillgänglig just nu. Jag kan fortfarande förklara och resonera, men kan inte starta en säker projektkörning förrän den är återställd.','The project execution environment is not ready right now. I can still explain and reason with you, but I cannot start a secure project run until it is restored.'],
    AGENT_RECEIPT_KEY_NOT_CONFIGURED: ['Projektets verifieringsnyckel är inte korrekt konfigurerad, så jag kan inte starta en säker agentkörning just nu.','The project verification key is not configured correctly, so I cannot start a secure agent run right now.'],
    OWNER_APPROVAL_REQUIRED: ['Det här steget behöver ditt godkännande innan jag går vidare. Jag har inte utfört åtgärden.','This step needs your approval before I continue. I have not performed the action.'],
    OWNER_CANCELLED: ['Absolut – jag avbröt körningen. Inga ytterligare åtgärder utförs.','No problem — I stopped the run. No further actions will be taken.'],
    MODEL_UNAVAILABLE: ['Jag fick inget tillförlitligt svar från AI-motorn den här gången. Försök igen om en liten stund.','I could not get a reliable response from the AI engine this time. Please try again shortly.'],
    XAI_UPSTREAM_FAILED: ['Jag tappade tillfälligt kontakten med Grok. Försök igen om en liten stund.','I temporarily lost the connection to Grok. Please try again shortly.'],
    XAI_RESPONSE_FAILED: ['Grok kunde inte slutföra svaret den här gången. Försök igen om en liten stund.','Grok could not finish the response this time. Please try again shortly.'],
    XAI_RESPONSE_INCOMPLETE: ['Svaret bröts innan det blev färdigt. Inget obekräftat arbete markeras som klart – försök igen.','The response was interrupted before it finished. No unverified work is marked complete — please try again.'],
    MODEL_TIMEOUT: ['Det tog för lång tid att få svar den här gången. Försök igen, gärna med en kortare uppgift om problemet fortsätter.','The response took too long this time. Please try again, perhaps with a shorter request if it continues.'],
    AGENT_RUN_FAILED: ['Något oväntat avbröt körningen. Jag har inte markerat något obekräftat arbete som klart. Försök igen – om det upprepas behöver vi felsöka körningen.','Something unexpected interrupted the run. I have not marked unverified work as complete. Please try again; if it happens again, we should inspect the run.']
  };
  return (messages[code] ?? messages.AGENT_RUN_FAILED)[swedish ? 0 : 1];
}
