import { requestsPlayableEncounter } from './project-creation-intent.mjs';
import { createHash } from 'node:crypto';

const ID = /^[a-z][a-z0-9._-]{1,63}$/;

/**
 * Validate the model's decomposition against the owner's exact request.
 * This is a completeness aid, not proof that the requirements were implemented.
 */
export function validateGameRequirementContract(input = {}, ownerGoal = '') {
  if (typeof ownerGoal !== 'string' || !ownerGoal.trim()) throw new Error('GAME_REQUIREMENT_OWNER_GOAL_REQUIRED');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Array.isArray(input.objectives) || input.objectives.length < 1 || input.objectives.length > 24) {
    throw new Error('GAME_REQUIREMENT_OBJECTIVES_INVALID');
  }
  const normalizedGoal = ownerGoal.slice(0, 12000);
  const seenIds = new Set();
  const seenSources = new Set();
  const objectives = input.objectives.map(row => {
    if (!row || typeof row !== 'object' || !ID.test(row.id ?? '') ||
        typeof row.sourceText !== 'string' || row.sourceText.length < 4 || row.sourceText.length > 500 ||
        !normalizedGoal.includes(row.sourceText) ||
        typeof row.outcome !== 'string' || !row.outcome.trim() || row.outcome.length > 600 ||
        typeof row.importance !== 'number' || !Number.isFinite(row.importance) || row.importance < 0 || row.importance > 1) {
      throw new Error('GAME_REQUIREMENT_OBJECTIVE_INVALID');
    }
    if (seenIds.has(row.id)) throw new Error('GAME_REQUIREMENT_OBJECTIVE_DUPLICATE');
    if (seenSources.has(row.sourceText)) throw new Error('GAME_REQUIREMENT_SOURCE_DUPLICATE');
    seenIds.add(row.id);
    seenSources.add(row.sourceText);
    return { id: row.id, sourceText: row.sourceText, outcome: row.outcome.trim(), importance: row.importance };
  });
  const gameDesign = input.gameDesign === undefined ? null : validateGameDesignContract(input.gameDesign, normalizedGoal);
  const contract = {
    schema: 'nyaninja/game-requirement-contract/v1',
    ...(gameDesign ? { gameDesign } : {}),
    intent: normalizedGoal,
    objectives,
    sourceDigest: createHash('sha256').update(normalizedGoal).digest('hex')
  };
  contract.digest = createHash('sha256').update(JSON.stringify(contract)).digest('hex');
  return contract;
}


const DESIGN_TEXT = (value, code, max = 600) => {
  if (typeof value !== 'string' || value.trim().length < 2 || value.length > max) throw new Error(code);
  return value.trim();
};
const DESIGN_LIST = (value, code, maxItems = 12) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(code);
  return value.map(item => DESIGN_TEXT(item, code, 240));
};

/** Validate an open-vocabulary game design contract against the owner's request. */
export function validateGameDesignContract(input = {}, ownerGoal = '') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('GAME_DESIGN_CONTRACT_INVALID');
  const goal = typeof ownerGoal === 'string' ? ownerGoal.slice(0, 12000) : '';
  if (!goal.trim()) throw new Error('GAME_DESIGN_OWNER_GOAL_REQUIRED');
  const genre = DESIGN_TEXT(input.genre, 'GAME_DESIGN_GENRE_INVALID', 100);
  const genreEvidence = input.genreEvidence == null ? null : DESIGN_TEXT(input.genreEvidence, 'GAME_DESIGN_GENRE_EVIDENCE_INVALID', 500);
  const coreLoop = DESIGN_TEXT(input.coreLoop, 'GAME_DESIGN_CORE_LOOP_INVALID', 600);
  const coreLoopEvidence = DESIGN_TEXT(input.coreLoopEvidence, 'GAME_DESIGN_CORE_LOOP_EVIDENCE_INVALID', 500);
  const visualDirection = input.visualDirection == null ? null : DESIGN_TEXT(input.visualDirection, 'GAME_DESIGN_VISUAL_DIRECTION_INVALID', 500);
  const certainty = input.certainty;
  if (!['explicit', 'inferred', 'open'].includes(certainty)) throw new Error('GAME_DESIGN_CERTAINTY_INVALID');
  if (genreEvidence && !goal.includes(genreEvidence)) throw new Error('GAME_DESIGN_GENRE_EVIDENCE_NOT_OWNER_GROUNDED');
  if (!goal.includes(coreLoopEvidence)) throw new Error('GAME_DESIGN_CORE_LOOP_EVIDENCE_NOT_OWNER_GROUNDED');
  if (certainty === 'explicit' && !genreEvidence) throw new Error('GAME_DESIGN_EXPLICIT_GENRE_EVIDENCE_REQUIRED');
  if (certainty === 'open' && genre.toLowerCase() !== 'emergent') throw new Error('GAME_DESIGN_OPEN_GENRE_MUST_BE_EMERGENT');
  const readiness = input.readiness;
  if (!['ready', 'needs_clarification'].includes(readiness)) throw new Error('GAME_DESIGN_READINESS_INVALID');
  const blockingQuestion = input.blockingQuestion == null ? null : DESIGN_TEXT(input.blockingQuestion, 'GAME_DESIGN_BLOCKING_QUESTION_INVALID', 300);
  if (readiness === 'needs_clarification' && !blockingQuestion) throw new Error('GAME_DESIGN_BLOCKING_QUESTION_REQUIRED');
  if (readiness === 'ready' && blockingQuestion) throw new Error('GAME_DESIGN_READY_WITH_BLOCKING_QUESTION');
  return {
    genre, genreEvidence, certainty, coreLoop, coreLoopEvidence, visualDirection,
    constraints: DESIGN_LIST(input.constraints, 'GAME_DESIGN_CONSTRAINTS_INVALID'),
    forbiddenPatterns: DESIGN_LIST(input.forbiddenPatterns, 'GAME_DESIGN_FORBIDDEN_PATTERNS_INVALID'),
    readiness, blockingQuestion
  };
}

/** A server-side gate; a ready design is not evidence that the game conforms to it. */
export function assertGameDesignReady(contract) {
  if (!contract || contract.schema !== 'nyaninja/game-requirement-contract/v1' || !contract.gameDesign) {
    return { status: 'blocked', reason: 'GAME_DESIGN_CONTRACT_REQUIRED', question: null };
  }
  if (contract.gameDesign.readiness !== 'ready') {
    return { status: 'blocked', reason: 'GAME_DESIGN_REQUIRES_CLARIFICATION', question: contract.gameDesign.blockingQuestion ?? null };
  }
  return {
    status: 'ready', contractDigest: contract.digest,
    design: {
      genre: contract.gameDesign.genre, certainty: contract.gameDesign.certainty,
      coreLoop: contract.gameDesign.coreLoop, visualDirection: contract.gameDesign.visualDirection
    },
    semanticConformance: 'not_run'
  };
}

// Conservative primary-deliverable distinction: a reference image for a game is not a playable game.
export function isStandaloneImageRequest(value) {
  if (typeof value !== 'string') return false;
  const text = value.normalize('NFC').trim();
  const image = /^(?:please\s+|kan du\s+)?(?:generera|skapa|rita|designa|generate|create|draw|design)\s+(?:(?:en|ett|a|an|the)\s+)?(?:[\p{L}-]+\s+){0,5}(?:bild|image|picture|illustration|konceptbild|concept art)(?=\s|[.,!?]|$)/iu;
  const match = image.exec(text);
  if (!match || /\b(?:spel|game|playable|gameplay|website|webapp|app|animation|modell|model|video|document|dokument)\b/iu.test(match[0])) return false;
  // Preserve explicit mixed deliverables and implementation requests.
  return !/\b(?:bygg|build|implementera|implement|integrera|integrate|programmera|code|speltesta|playtest|lägg in|add to)\b|(?:och|and|sedan|then)\s+(?:skapa|create|gör|make|generera|generate|animera|animate)\s+(?:ett|en|a|an|the)?\s*(?:spel|game|animation|3d|modell|model)\b/iu.test(text);
}

export function isGameWorkIntent(value) {
  if (typeof value !== 'string') return false;
  if (isStandaloneImageRequest(value)) return false;
  if (requestsPlayableEncounter(value)) return true;
  // A product/website request mentioning a game studio is still product work.
  // Only an explicit playable/gameplay surface overrides the product-domain signal.
  const productIntent = /\b(?:website|web\s*app|webapp|landing\s*page|dashboard|hemsida|webbsida|webbplats|webbapp|landningssida)\b/i.test(value);
  const playableGameIntent = /\b(?:playable|gameplay|game demo|playable demo)\b/i.test(value);
  if (productIntent && !playableGameIntent) return false;
  // A test, recovery or implementation strategy is common in repository
  // work. Preserve all explicit game signals and other genre terms.
  if (/\b(?:repo(?:sitory)?|codebase|source code|kodbas\w*|källkod\w*|tests?|testing|refactor|debug)\b/i.test(value)) {
    value = value.replace(/\bstrategy\b/gi, '');
  }
  // Common genre aliases recognize terse prompts; they never select a template.
  // The gameDesign contract preserves the owner's arbitrary genre vocabulary.
  return /\b(?:games?|gameplay|game world|video games?|playable|rpg|roguelikes?|roguelites?|metroidvania|platformers?|racing|racer|simulator|strategy|tactics|tower\s*defen[cs]e|survival|adventure|puzzle|shooter|arcade|horror|rhythm|sports|fighting|battle royale|\p{L}*spel(?:et|en|ar|a|värld|mekanik|generering|utveckling|projekt|studio)?|spela)\b/iu.test(value);
}
