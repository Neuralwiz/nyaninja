/**
 * Classify whether an owner message asks for a brand-new game/project identity
 * versus continuing the currently bound Studio project.
 *
 * These classifiers never select a project id. They only decide whether a new
 * creative request must keep a previous game's goal, files, memory or preview.
 */

const CREATION_VERB = /^(?:(?:skapa|bygg(?:a)?|starta|gör|designa|utveckla)|(?:create|build|make|start|design|develop))\b/i;
const WANT_NEW = /^(?:(?:jag|vi)\s+vill\s+(?:skapa|bygga|göra|designa)|(?:i\s+want\s+to|we\s+want\s+to)\s+(?:create|build|make|design))\b/i;
// Distinguish the requested deliverable from an asset intended for a game.
export function requestsPlayableEncounter(value) {
  const prompt = normalizePrompt(value);
  const lead = prompt.match(CREATION_VERB) ?? prompt.match(WANT_NEW);
  if (!lead) return false;
  const subject = prompt.slice(lead[0].length).trim().split(/\s+(?:for|för|till|in|i|with|med)\s+/i, 1)[0];
  return /^(?:[\p{L}\d-]+\s+){0,4}(?:spelbar[ta]?|playable)\s+(?:[\p{L}\d-]+\s+){0,4}(?:bossmöte|bosstrid|bossfight|encounter|fight|slice|demo)\b/iu.test(subject);
}
// Swedish compounds like plattformsspel / pusselspel count as a game noun.
const GAME_OR_PROJECT = /\b(?:\p{L}*spel|projekt|games?|projects?)\b/iu;
const FEATURE_NOT_GAME = /\b(?:spel[- ]?läge|game[- ]?mode|level|feature|karaktär|character|fiende|enemy|boss|bana|map|hud|ui|overlay|läge|mode)\b/i;
const CONTINUE_PREFIX = /^(?:fortsätt|continue|förbättra|improve|gör\s+spelet|bygg\s+vidare|ta\s+det\s+(?:här|detta)\s+spelet|take\s+this\s+game)\b/i;
const CONTINUE_MARKER = /\b(?:det\s+här\s+spelet|this\s+game|current\s+project|det\s+här\s+projektet|i\s+projektet|in\s+this\s+project|this\s+project|workspace|befintliga?\s+spelet|existing\s+game)\b/i;
const REPAIR_CURRENT = /\b(?:fixa|reparera|rätta|ta\s+bort|fix|repair|remove)\b/i;
const CURRENT_GAME_REF = /\b(?:spelet|spelets|karaktären|karaktärerna|karaktärernas|bakgrunden|striden|striderna|this\s+game|the\s+current\s+game|the\s+game|this\s+character|the\s+characters|the\s+background)\b/i;
const EXPLICIT_NEW_PROJECT = /^(?:(?:skapa|bygg(?:a)?|starta|gör)\s+(?:ett\s+)?nytt\s+(?:spel|projekt)|(?:create|build|make|start)\s+(?:a\s+)?new\s+(?:game|project)|(?:jag|vi)\s+vill\s+(?:skapa|bygga|göra)\s+(?:ett\s+)?nytt\s+(?:spel|projekt))\b/i;
const QUESTION_NOT_CREATE = /^(?:vad|hur|varför|vilken|vilka|what|why|how|explain|describe|förklara)\b|[?？]\s*$/i;

function normalizePrompt(message) {
  return String(message ?? '').replace(/\s+/g, ' ').trim();
}

/** True when the owner is continuing, improving or repairing the bound project. */
export function isGameContinuationRequest(message = '') {
  const value = normalizePrompt(message);
  if (!value) return false;
  if (CONTINUE_PREFIX.test(value) || CONTINUE_MARKER.test(value)) return true;
  return CURRENT_GAME_REF.test(value) && REPAIR_CURRENT.test(value);
}

/**
 * True when the message asks to create a playable game or a new project identity.
 * Adjectives and reference genres between the verb and "spel"/"game" are allowed.
 * Feature additions inside an existing game are excluded.
 */
/** Asset/model requests may mention a genre as context ("passa i ett Diablo-spel") without creating that game. */
function isAssetOrModelRequest(value) {
  if (/\b(?:modell|model|3d|glb|gltf|asset)\b/i.test(value) &&
      /\b(?:passa(?:r)?\s+i|för\s+ett|for\s+(?:a|an)|in\s+(?:a|an)|som\s+skulle\s+passa)\b/i.test(value)) {
    return true;
  }
  // "Skapa en slutboss som skulle passa i ett Diablo-liknande spel" is Studio Asset Studio, not a new game fork.
  if (/\b(?:slutboss|boss|fiende|enemy|karaktär|character|monster|creature|varelse)\b/i.test(value) &&
      /\b(?:passa(?:r)?\s+i|som\s+skulle\s+passa|för\s+ett\s+\p{L}*spel|for\s+(?:a|an)\s+\w*game)\b/iu.test(value) &&
      !/\b(?:skapa|bygg(?:a)?|create|build|make)\s+(?:ett\s+|a\s+)?(?:\p{L}+\s+){0,4}(?:\p{L}*spel|game)\b/iu.test(value)) {
    return true;
  }
  return false;
}

export function isNewGameCreationRequest(message = '') {
  const value = normalizePrompt(message);
  if (!value || value.length > 2000) return false;
  if (isGameContinuationRequest(value)) return false;
  if (requestsPlayableEncounter(value)) {
    return !/\b(?:för|for|till|in|i)\s+(?:(?:ett|en|a|an|the)\s+)?(?:befintligt|befintliga|existing|current|this|spelet|projektet|game|project)\b/i.test(value);
  }
  if (isAssetOrModelRequest(value)) return false;
  if (EXPLICIT_NEW_PROJECT.test(value)) return true;
  if (QUESTION_NOT_CREATE.test(value) && !CREATION_VERB.test(value) && !WANT_NEW.test(value)) return false;
  if (FEATURE_NOT_GAME.test(value) && !/\b(?:nytt|new)\s+(?:spel|game|projekt|project)\b/i.test(value)) {
    // "Skapa en ny fiende i spelet" is a feature request, not a new game.
    if (/\b(?:i\s+(?:det\s+här\s+)?spelet|in\s+(?:this\s+)?(?:game|project)|till\s+spelet)\b/i.test(value)) {
      return false;
    }
  }
  const creationLead = CREATION_VERB.test(value) || WANT_NEW.test(value);
  if (!creationLead) return false;
  if (!GAME_OR_PROJECT.test(value)) return false;
  // Reject "new game mode / feature / character" as whole-game creation.
  if (/\b(?:nytt|new)\s+(?:spel|game)[- ]?(?:läge|mode|level|feature|karaktär|character)\b/i.test(value)) {
    return false;
  }
  if (/\b(?:nytt|new)\s+(?:projekt|project)\s+(?:läge|mode|feature)\b/i.test(value)) return false;
  // Require the game/project noun to appear near the creation lead (first ~100 chars after verb).
  const leadMatch = value.match(CREATION_VERB) || value.match(WANT_NEW);
  if (!leadMatch) return false;
  const afterLead = value.slice(leadMatch.index ?? 0, (leadMatch.index ?? 0) + 140);
  return GAME_OR_PROJECT.test(afterLead);
}

/**
 * True when Studio should fork to a clean project before the first model call.
 * Continuation, repair and naming the current title keep the bound workspace.
 */
export function shouldForkNewProject({
  message = '',
  currentTitle = '',
  startScreen = false,
  previewOpen = false,
  hasHandoff = false,
  resumed = false
} = {}) {
  if (resumed || hasHandoff) return false;
  const value = normalizePrompt(message);
  if (!value) return false;
  const named = typeof currentTitle === 'string' && currentTitle.trim().length >= 2 &&
    value.toLocaleLowerCase('sv-SE').includes(currentTitle.trim().toLocaleLowerCase('sv-SE'));
  if (named || isGameContinuationRequest(value)) return false;
  if (isNewGameCreationRequest(value)) return true;
  if (startScreen && currentTitle && !previewOpen) return true;
  return false;
}

/** Fresh creative work must not inherit another Mission's game goal as its design authority. */
export function resolveCreativeGameGoal({ message = '', ownerGoal = '', resumed = false } = {}) {
  const current = normalizePrompt(message);
  const historical = normalizePrompt(ownerGoal);
  if (!current) return historical || current;
  if (resumed || isGameContinuationRequest(current)) {
    return historical || current;
  }
  // A brand-new creative request always wins over a sticky prior Mission goal (e.g. Askvakt).
  if (isNewGameCreationRequest(current)) return current;
  // Ordinary follow-ups inside an accepted mission keep the accepted goal.
  if (historical && current !== historical) return historical;
  return current || historical;
}
