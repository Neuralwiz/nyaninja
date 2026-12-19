import { runPolicy } from '../core/agent-loop.mjs';
import { isGameWorkIntent } from '../core/game-requirement-contract.mjs';

const TOOL_LABELS = Object.freeze({
  search_web: 'Söker på webben', x_search: 'Söker på X', web_read: 'Läser en webbsida', browser_read: 'Läser sidan i webbläsaren', terminal_exec: 'Arbetar i den isolerade Linux-miljön',
  project_build: 'Bygger och speltestar', game_inspect_project: 'Undersöker spelprojektet', game_quality_director: 'Väljer nästa kvalitetsförbättring', game_world_experiment: 'Simulerar och jämför spelvärldens regler', mission_perception_experiment: 'Undersöker hur förväntningar och evidens formar tolkningar', mission_active_experiment_select: 'Väljer experimentet med störst förväntad informationsvinst', game_ecosystem_experiment: 'Kör ett evolutionärt ekosystemexperiment', mission_habitat_experiment: 'Stressprovar en Marsbasmodell', mission_failure_cascade_experiment: 'Simulerar felkedjor och reparationsköer', mission_model_adequacy_review: 'Granskar modellens kunskapsgränser', mission_autonomous_research_plan: 'Designar forskningsloop', mission_research_lifecycle_transition: 'Uppdaterar forskningsstatus', mission_research_independent_verify: 'Verifierar forskningsresultat', mission_research_memory_update: 'Lär av forskningsresultat', mission_research_role_protocol: 'Samordnar forskningsroller', mission_research_role_run: 'Kör specialiserade forskningsroller', project_register_requirements: 'Bryter ned projektkraven', game_register_requirements: 'Bryter ned spelkraven', game_install_runtime_kit: 'Installerar spelmotorns grafik-, effekt- och ljudstöd', game_install_moments: 'Installerar spelets belönings- och effektögonblick', slot_design_math: 'Räknar och ställer in slotmatematiken', asset_pack_publish: 'Färdigställer och levererar asset-paketet', web_scaffold_app: 'Lägger designgrunden för sajten', slot_asset_plan: 'Planerar slotgrafiken',
  game_asset_list: 'Går igenom projektets grafik', game_asset_budget: 'Kontrollerar bildbudgeten', game_validate_assets: 'Kontrollerar grafiken', game_asset_generate: 'Skapar en bild', game_asset_edit: 'Gör en variant av en bild', game_asset_sequence: 'Sätter ihop en animation', game_asset_process: 'Bearbetar och förbereder grafik', update_plan: 'Uppdaterar planen',
  browser_snapshot: 'Läser av webbsidan', browser_site_audit: 'Granskar webbplatsens sidor', browser_act: 'Utför ett webbsteg', browser_act_sequence: 'Utför flera webbsteg', browser_tabs: 'Hanterar webbläsarflikar', browser_download: 'Laddar ned en fil', browser_upload: 'Laddar upp en fil', browser_find: 'Söker på sidan', browser_extract: 'Hämtar data från sidan', browser_devtools: 'Läser sidans fel och anrop', terminal_job: 'Hanterar en bakgrundsprocess', browser_handoff: 'Förbereder mänsklig övertagning',
  gameplay_probe_artifact: 'Speltestar funktioner och kontroller', explore_signed_artifact: 'Provar spelet utan att godkänna det', game_asset_generate_set: 'Skapar bilder i samma stil',
  workspace_list_files: 'Läser projektets filer', workspace_read_file: 'Läser projektfil', workspace_search: 'Söker i projektet', workspace_analyze_project: 'Kartlägger projektets förmågor', repository_repair: 'Undersöker och reparerar projektfel', workspace_analyze_product_experience: 'Analyserar produktens designunderlag', project_asset_budget: 'Kontrollerar projektets assetbudget', project_asset_list: 'Hämtar produktens visuella tillgångar', project_asset_upload: 'Lagrar produktens visuella tillgång', project_visual_asset_generate: 'Skapar produktens visuella tillgång',
  workspace_write_file: 'Skriver kod', workspace_apply_edits: 'Ändrar kod', workspace_delete_file: 'Tar bort projektfil'
});
export function swedishToolLabel(name) {
  const tool = String(name ?? '');
  return TOOL_LABELS[tool] ?? (tool.startsWith('game_asset') ? 'Skapar och binder spelgrafik'
    : tool.startsWith('gameplay_') ? 'Speltestar funktioner och kontroller'
    : tool.startsWith('workspace_') ? 'Arbetar med projektfiler'
    : tool === 'slot_playtest' ? 'Testar slotspelet i webbläsaren'
    : tool.startsWith('browser_') ? 'Arbetar i webbläsaren' : 'Arbetar');
}


/** Pages actually read by this run, deduplicated and bounded to the newest 40. */
export function sourcesReadFromReceipts(receipts) {
  const seen = new Map();
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (receipt?.kind !== 'tool' || receipt.status !== 'ok' || !['web_read', 'browser_read'].includes(receipt.name)) continue;
    const output = receipt.output ?? {};
    if (output.status !== 'ok' || typeof output.url !== 'string' || !/^https?:\/\//.test(output.url)) continue;
    seen.set(output.url, {
      title: String(output.title || new URL(output.url).hostname).slice(0, 180), url: output.url,
      via: receipt.name, receiptId: receipt.id ?? null, chars: Number.isSafeInteger(output.totalChars) ? output.totalChars : null
    });
  }
  return [...seen.values()].slice(-40);
}

function isGameTaskRequest(message = '') {
  return isGameWorkIntent(String(message));
}

export function isQuickBoundedGameRequest(message = '') {
  const value = String(message ?? '').trim();
  const explicitlySmall = /\b(?:simple|tiny|quick|basic|minimal|one[- ]screen|single[- ]file|one[- ]file|enkelt|enkel|snabbt|en enda skärm)\b/i.test(value);
  const scopeExpansion = /\b(?:multiplayer|co[- ]?op|open[- ]world|persistent|campaign|quests?|boss(?:es)?|inventory|progression|procedural|3d|online|networked|multiple levels|save system|berättelse|flerspelar|öppen värld)\b/i.test(value);
  return value.length <= 240 && explicitlySmall && !scopeExpansion && isGameTaskRequest(value);
}
// Retain the old export name for existing callers.
export const isQuickArcadeRequest = isQuickBoundedGameRequest;

/** Paid asset tools are available when configured; the Operator decides whether art is needed. */
export function shouldOfferGameAssetTools(apiKey) {
  return typeof apiKey === 'string' && apiKey.trim().length > 0;
}

export function projectAssetScopeForGoal(goal = '', currentMessage = '') {
  const isProductIntent = value => /\b(?:website|web\s*app|webapp|landing\s*page|dashboard|hemsida|webbsida|webbplats|webbapp|landningssida)\b/i.test(String(value ?? ''));
  if (isProductIntent(currentMessage) || isProductIntent(goal)) return 'product';
  if (isGameTaskRequest(currentMessage) || isGameTaskRequest(goal)) return 'game';
  return 'product';
}

/** Keep bounded arcade requests responsive without weakening the normal mission policy. */
/** Select the economical model by default; reserve the stronger model for genuinely complex work. */
function isGameEngineeringIntent(value = '') {
  const text = String(value ?? '');
  return (isGameTaskRequest(text) &&
    /\b(?:build|create|develop|design|implement|engineer|optimize|repair|refactor|skapa|bygg|gör(?:a)?|utveckla|designa|implementera|optimera|reparera)\b/i.test(text)) ||
    /\b(?:multiplayer|open[- ]world|procedural generation|physics system|game engine architecture|3d game|full game production)\b/i.test(text);
}

/** Browser tasks are execution requests when an action is aimed at a named site or browser surface. */
export function isBrowserExecutionRequest(message = '') {
  const value = String(message ?? '').trim();
  if (!value) return false;
  const capabilityQuestion = /^(?:can|could|does|is)\s+(?:the\s+)?(?:webagent|web\s*agent|agent|nyaninja)\b/i.test(value) &&
    !/\b(?:my|this|that|our)\b/i.test(value);
  const swedishCapabilityQuestion = /^kan\s+(?:webagenten|webagent|agenten|nyaninja)\b/i.test(value) &&
    !/\b(?:min|mitt|mina|denna|den\s+här)\b/i.test(value);
  if (capabilityQuestion || swedishCapabilityQuestion) return false;
  const action = /\b(?:go to|open|visit|navigate|browse|find|locate|inspect|check|list|discover|search|look up|log in(?:to)?|sign in(?:to)?|play|click|interact|fill out|use|watch|control)\b|gå\s+in\s+på|öppna|besök|navigera|spela\s+(?:en\s+)?(?:match|parti|omgång|spel)|klicka|interagera|logga\s+in|använd(?:a)?\s+(?:webbläsaren|webby)|titta\s+på/i.test(value);
  const target = /\b(?:website|web\s*site|site|page|browser|webagent|web\s*agent|railway|chess|stockfish|url|domain|online)\b|hemsida|webbsida|webbplats|webby|webbläsare|sajt|webbsidan|webbplatsen/i.test(value);
  return action && target;
}

/** Resume pending repair verification only when the new message continues or requests project work. */
export function shouldResumeRepairVerification(message = '') {
  const value = String(message ?? '').trim();
  if (!value || /^(?:what|how|why|vad|hur|varför)\b/i.test(value)) return false;
  return /^(?:please\s+)?(?:continue|resume|finish|complete|verify|retest|repair|fix|rebuild|run|build|test)\b/i.test(value) ||
    /\b(?:go ahead|continue with|resume the|finish the|verify the|retest the|fix the|repair the|rebuild the|run the tests|continue the mission)\b/i.test(value) ||
    /^(?:ja\s+)?(?:kör(?:\s+på)?|fortsätt(?:a)?|slutför|verifiera|testa\s+igen|reparera|fixa|åtgärda|bygg\s+igen)\b/i.test(value) ||
    /\b(?:fortsätt(?:a)?\s+(?:med|uppdraget|arbetet)|slutför\s+(?:uppdraget|arbetet|det)|verifiera\s+(?:ändringen|reparationen|det)|testa\s+igen|fixa\s+(?:det|felet|buggen)|reparera\s+(?:det|felet)|åtgärda\s+(?:felet|buggen))\b/i.test(value);
}

/**
 * One decision for model quality, reasoning effort and execution budget.
 * Keep ordinary explanations/research cheap and responsive; only explicit work
 * that changes, audits, executes or deeply investigates a system is escalated.
 */
export function classifyChatComplexity({ message = '' } = {}) {
  const value = String(message ?? '').trim();
  if (!value) return Object.freeze({ tier: 'fast', model: 'grok-4.3', reasoningEffort: 'low', reason: 'empty_or_conversational' });

  if (isQuickBoundedGameRequest(value) && !isBrowserExecutionRequest(value)) {
    return Object.freeze({ tier: 'fast', model: 'grok-4.3', reasoningEffort: 'low', reason: 'bounded_game_request' });
  }
  if (isBrowserExecutionRequest(value)) {
    return Object.freeze({ tier: 'deep', model: 'grok-4.7', reasoningEffort: 'medium', reason: 'browser_execution' });
  }
  if (isGameEngineeringIntent(value)) {
    return Object.freeze({ tier: 'deep', model: 'grok-4.7', reasoningEffort: 'medium', reason: 'game_engineering' });
  }

  const technicalTarget = /\\b(?:code|codebase|repository|repo|software|system|application|app|worker|api|pipeline|architecture|project|game|tooling|runtime|chain|deployment|security|kod|kodbas|kodbasen|system|applikation|projekt|spel|verktyg|körmiljö|kedja|driftsättning|säkerhet)\\b/i.test(value);
  const explicitEngineeringAction =
    /\\b(?:refactor|debug|debugging|repair|implement|deploy|audit|optimi[sz]e|optimization|upgrade|improve|uppgradera|förbättra|förbättring|omstrukturera|optimera|reparera|felsök|säkerhetsgranskning)\\b/i.test(value) && technicalTarget;
  const explicitDeepWork =
    explicitEngineeringAction ||
    /\\b(?:deep research|comprehensive research|deep analysis|complex reasoning|end[- ]to[- ]end|full chain|system architecture|codebase architecture|software architecture|security audit|performance audit|djupdyk|djup analys|grundlig undersökning|hela kedjan|verifiera hela kedjan|analysera kodbasen|granska kodbasen|förbättra kodbasen)\\b/i.test(value) ||
    /\\b(?:review|granska|granskning|analyze|analyse|analysera|design|designa|kartlägg)\\b/i.test(value) && technicalTarget ||
    /\\b(?:architecture|arkitektur)\\b/i.test(value) && /\\b(?:explain|design|map|review|analyze|analyse|system|codebase|repository|förklara|designa|kartlägg|granska|analysera|systemet|kodbasen)\\b/i.test(value) ||
    value.length >= 1200;

  if (explicitDeepWork) {
    return Object.freeze({ tier: 'deep', model: 'grok-4.7', reasoningEffort: 'medium', reason: value.length >= 1200 ? 'long_request' : 'explicit_complex_work' });
  }
  return Object.freeze({ tier: 'fast', model: 'grok-4.3', reasoningEffort: 'low', reason: 'ordinary_question_or_research' });
}

export function chatModelForMessage({ message = '' } = {}) {
  return classifyChatComplexity({ message }).model;
}

export function chatReasoningEffort({ message = '' } = {}) {
  return classifyChatComplexity({ message }).reasoningEffort;
}

export function chatAgentPolicy({ message = '', modelProvider = 'xai', classification = null } = {}) {
  const decision = classification && ['fast', 'deep'].includes(classification.tier)
    ? classification : classifyChatComplexity({ message });
  const quickGame = decision.reason === 'bounded_game_request';
  const deep = decision.tier === 'deep';
  return runPolicy({
    // Fast factual turns still have room for search + reading + synthesis, but
    // cannot silently consume the same long mission budget as an engineering job.
    maxSteps: quickGame ? 36 : deep ? 100 : 16,
    maxToolCalls: quickGame ? 56 : deep ? 300 : 32,
    maxCallsPerStep: 6,
    maxRunMs: quickGame ? 300_000 : deep ? 1_200_000 : 240_000,
    modelTimeoutMs: quickGame ? 240_000 : deep ? 300_000 : 120_000,
    modelIdleTimeoutMs: deep ? 75_000 : 45_000,
    maxModelRetries: quickGame ? 1 : deep ? 2 : 1,
    // Paid provider timeouts are ambiguous: the request may already have been billed.
    // Local Ollama can safely retry because it does not create another paid API charge.
    maxModelTimeoutRetries: modelProvider === 'ollama' && !quickGame ? 1 : 0,
    toolTimeoutMs: quickGame ? 180_000 : deep ? 360_000 : 120_000,
    maxToolInputChars: 56_000
  });
}
