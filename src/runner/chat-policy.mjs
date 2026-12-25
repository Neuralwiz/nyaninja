import { runPolicy } from '../core/agent-loop.mjs';
import { isGameWorkIntent } from '../core/game-requirement-contract.mjs';
import {
  isEngineeringRepairRequest,
  isReadOnlySourceDiagnosis,
  isSourceInspectionRequest,
  isWorkspaceMissionWorkRequest
} from '../core/source-inspection-intent.mjs';
import {
  isGameContinuationRequest,
  isNewGameCreationRequest,
  resolveCreativeGameGoal,
  shouldForkNewProject
} from '../core/project-creation-intent.mjs';

export {
  isGameContinuationRequest,
  isNewGameCreationRequest,
  resolveCreativeGameGoal,
  shouldForkNewProject
};

const TOOL_LABELS = Object.freeze({
  search_web: 'Söker på webben', x_search: 'Söker på X', web_read: 'Läser en webbsida', browser_read: 'Läser sidan i webbläsaren', terminal_exec: 'Arbetar i den isolerade Linux-miljön',
  project_build: 'Bygger och speltestar', game_inspect_project: 'Undersöker spelprojektet', game_quality_director: 'Väljer nästa kvalitetsförbättring', game_world_experiment: 'Simulerar och jämför spelvärldens regler', mission_discovery_cycle: 'Prövar hypoteser och väljer nästa svaghet', mission_perception_experiment: 'Undersöker hur förväntningar och evidens formar tolkningar', mission_active_experiment_select: 'Väljer experimentet med störst förväntad informationsvinst', game_ecosystem_experiment: 'Kör ett evolutionärt ekosystemexperiment', mission_habitat_experiment: 'Stressprovar en Marsbasmodell', mission_failure_cascade_experiment: 'Simulerar felkedjor och reparationsköer', mission_model_adequacy_review: 'Granskar modellens kunskapsgränser', mission_autonomous_research_plan: 'Designar forskningsloop', mission_research_lifecycle_transition: 'Uppdaterar forskningsstatus', mission_research_independent_verify: 'Verifierar forskningsresultat', mission_research_memory_update: 'Lär av forskningsresultat', mission_research_role_protocol: 'Samordnar forskningsroller', mission_research_role_run: 'Kör specialiserade forskningsroller', mission_intelligence_cycle: 'Kör en evidensdriven intelligenscykel', project_register_requirements: 'Bryter ned projektkraven', game_register_requirements: 'Bryter ned spelkraven', game_install_runtime_kit: 'Installerar spelmotorns grafik-, effekt- och ljudstöd', game_install_moments: 'Installerar spelets belönings- och effektögonblick', slot_design_math: 'Räknar och ställer in slotmatematiken', asset_pack_publish: 'Färdigställer och levererar asset-paketet', web_scaffold_app: 'Lägger designgrunden för sajten', slot_asset_plan: 'Planerar slotgrafiken',
  game_asset_list: 'Går igenom projektets grafik', game_asset_plan: 'Planerar spelets grafik', game_asset_budget: 'Kontrollerar bildbudgeten', game_validate_assets: 'Kontrollerar grafiken', game_asset_generate: 'Skapar en bild', game_asset_edit: 'Gör en variant av en bild', game_asset_sequence: 'Sätter ihop en animation', game_asset_process: 'Bearbetar och förbereder grafik', update_plan: 'Uppdaterar planen',
  browser_snapshot: 'Läser av webbsidan', browser_site_audit: 'Granskar webbplatsens sidor', browser_act: 'Utför ett webbsteg', browser_act_sequence: 'Utför flera webbsteg', browser_tabs: 'Hanterar webbläsarflikar', browser_download: 'Laddar ned en fil', browser_upload: 'Laddar upp en fil', browser_find: 'Söker på sidan', browser_extract: 'Hämtar data från sidan', browser_devtools: 'Läser sidans fel och anrop', terminal_job: 'Hanterar en bakgrundsprocess', computer_observe: 'Läser av Linux-datorn', engine_runtime_probe: 'Kontrollerar tillgängliga motorer', laboratory_world: 'Etablerar projektets laboratorievärld', laboratory_wake: 'Väcker laboratoriet och startar om tjänster', laboratory_verify: 'Verifierar kandidaten oberoende', laboratory_repository: 'Behåller det stora repot i laboratoriet', browser_handoff: 'Förbereder mänsklig övertagning',
  gameplay_probe_artifact: 'Speltestar funktioner och kontroller', explore_signed_artifact: 'Provar spelet utan att godkänna det', game_asset_generate_set: 'Skapar bilder i samma stil',
  workspace_list_files: 'Läser projektets filer', workspace_read_file: 'Läser projektfil', workspace_search: 'Söker i projektet', workspace_analyze_project: 'Kartlägger projektets förmågor', repository_repair: 'Undersöker och reparerar projektfel', workspace_analyze_product_experience: 'Analyserar produktens designunderlag', project_asset_budget: 'Kontrollerar projektets assetbudget', project_asset_list: 'Hämtar produktens visuella tillgångar', project_asset_upload: 'Lagrar produktens visuella tillgång', project_visual_asset_generate: 'Skapar produktens visuella tillgång', workspace_reconcile: 'Stämmer av två bokföringsunderlag', finance_review: 'Granskar bokföringsunderlagen',
  workspace_write_file: 'Skriver kod', workspace_apply_edits: 'Ändrar kod', workspace_delete_file: 'Tar bort projektfil',
  chat_asset_produce: 'Tar fram en 3D-modell', chat_asset_bind: 'Binder modellen till spelet',
  chat_asset_compile_graph: 'Konstruerar en 3D-modell', chat_asset_revise_graph: 'Förfinar 3D-modellen',
  chat_asset_inspect: 'Inspekterar 3D-modellen', chat_asset_render_evidence: 'Hämtar modellens renderade vyer',
  github_connection_check: 'Kontrollerar GitHub-anslutningen', github_diagnose_source: 'Diagnostiserar källåtkomst', github_list_repositories: 'Listar GitHub-repon',
  github_inspect_source: 'Läser GitHub-källkod', github_inspect_public_source: 'Läser publik GitHub-källkod',
  product_source_checkout: 'Hämtar källkoden till den isolerade miljön', product_source_save_patch: 'Sparar ändringarna som en patch',
  github_list_snapshots: 'Listar låsta källversioner',
  github_snapshot_repository: 'Låser en GitHub-källversion', github_materialize_workspace: 'Importerar GitHub-källan till projektet',
  github_writeback_prepare: 'Förbereder GitHub-publicering', github_writeback_publish: 'Publicerar en godkänd GitHub-ändring',
  github_writeback_verify: 'Verifierar GitHub-publiceringen'
});
export function swedishToolLabel(name) {
  const tool = String(name ?? '');
  return TOOL_LABELS[tool] ?? (tool.startsWith('game_asset') ? 'Skapar och binder spelgrafik'
    : tool.startsWith('gameplay_') ? 'Speltestar funktioner och kontroller'
    : tool.startsWith('workspace_') ? 'Arbetar med projektfiler'
    : tool === 'slot_playtest' ? 'Testar slotspelet i webbläsaren'
    : tool.startsWith('browser_') ? 'Arbetar i webbläsaren'
    : tool.startsWith('github_') ? 'Arbetar med GitHub' : 'Arbetar');
}


function isPublicReadUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'preview.internal' || host === 'localhost' || host.endsWith('.internal') || host.endsWith('.local') || host.endsWith('.localhost')) return false;
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Pages actually read by this run, deduplicated and bounded to the newest 40. */
export function sourcesReadFromReceipts(receipts) {
  const seen = new Map();
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (receipt?.kind !== 'tool' || receipt.status !== 'ok' || !['web_read', 'browser_read', 'browser_snapshot', 'browser_act'].includes(receipt.name)) continue;
    const output = receipt.output ?? {};
    const url = typeof output.url === 'string' ? output.url : typeof output.snapshot?.url === 'string' ? output.snapshot.url : null;
    if (output.status !== 'ok' || typeof url !== 'string' || !isPublicReadUrl(url)) continue;
    seen.set(url, {
      title: String(output.title || output.snapshot?.title || new URL(url).hostname).slice(0, 180), url,
      via: receipt.name, receiptId: receipt.id ?? null, chars: Number.isSafeInteger(output.totalChars) ? output.totalChars : null
    });
  }
  return [...seen.values()].slice(-40);
}

/** Search hits are candidates only. A listed URL is not evidence that the page was read. */
export function searchCandidatesFromReceipts(receipts) {
  const seen = new Map();
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (receipt?.kind !== 'tool' || receipt.status !== 'ok' || !['search_web', 'x_search'].includes(receipt.name)) continue;
    const sources = Array.isArray(receipt.output?.sources) ? receipt.output.sources : [];
    for (const source of sources) {
      const url = typeof source?.url === 'string' ? source.url : null;
      if (!url || !isPublicReadUrl(url) || seen.has(url)) continue;
      seen.set(url, {
        title: String(source.title || new URL(url).hostname).slice(0, 180),
        url,
        via: receipt.name,
        receiptId: receipt.id ?? null,
        read: false
      });
    }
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

/** Repository work must retain engineering tools even when the owner asks to investigate first. */
/** Defect reports that clearly involve code/runtime surfaces, even without an explicit repo noun. */
function isEngineeringDefectReport(message = '') {
  const value = String(message ?? '');
  // Plurals and Swedish inflection must keep the engineering catalog. `\btest\b`
  // does not match "Tests", and "fungerar inte" does not match "fungerar X inte".
  const failure = /\b(?:fail(?:s|ed|ing|ar)?|broken|regres\w*|crash(?:es|ed|ar)?|exception|stack\s*trace|typeerror|referenceerror|timeouts?|times?\s+out|500|404|ci\b|build\s+fail(?:s|ed|ing)?|tests?\s+fail(?:s|ed|ing)?|felar|kraschar|går\s+sönder|fungerar(?:\s+\S+){0,4}\s+inte|returnerar\s+\d{3}|ger\s+\d{3}|workflow\s+failed|checks?\s+(?:are\s+|is\s+)?red)\b/i.test(value);
  const surface = /\b(?:tests?|testerna|tester|builds?|bygget|ci|apis?|endpoints?|routes?|handlers?|buttons?|knappar|knappen|forms?|formulär(?:et)?|pages?|sidan|server|workers?|deploy|npm|node|typescript|javascript|tsx?|mjs|css|html|files?|fil(?:en|er|erna)?|kod(?:en)?|functions?|funktion(?:en|er)?|modules?|modul(?:en|er)?|checkout|login|inloggning(?:en)?|auth|webhooks?|health|studio|missions?|leases?|writeback|alarms?|workflows?|pull\s+requests?|prs?)\b/i.test(value);
  return failure && surface;
}

export function isRepositoryEngineeringRequest(message = '') {
  const value = String(message ?? '');
  const namedRepoWork = /(?:\b(?:repo(?:sitory|t)?|github|codebase|kodbas\w*|källkod\w*|source code)\b|\bnyaninja\b)/i.test(value) &&
    /\b(?:undersök\w*|granska\w*|analysera\w*|fixa\w*|reparera\w*|utveckla\w*|optimera\w*|testa\w*|implementera\w*|inspect|investigate|review|analyze|fix|repair|develop|refactor|implement|test|debug)\b/i.test(value);
  const explicitRepositoryRead = /\b(?:github|repo(?:sitory|t)?)\b/i.test(value) &&
    /\b(?:kontrollera\w*|hämta\w*|lista\w*|check|fetch|list|get)\b/i.test(value) &&
    /\b(?:commit\w*|pull requests?|branch\w*|gren\w*|identitet|identity|anslutning\w*|connection|ci|main)\b/i.test(value);
  return namedRepoWork || explicitRepositoryRead || isEngineeringDefectReport(value) ||
    (isSourceInspectionRequest(value) && /\b(?:nyaninja\w*|repo(?:sitory|t)?|github|codebase|kodbas\w*)\b/i.test(value));
}

/** Own-product source work targets Neuralwiz/nyaninja, not the current Studio workspace. */
export function isOwnProductSourceRequest(message = '') {
  const value = String(message ?? '');
  return (isRepositoryEngineeringRequest(value) || isSourceInspectionRequest(value)) &&
    /\b(?:nyaninja\w*|egen(?:\s+kodbas\w*)?|own codebase|your own|din egen)\b/i.test(value);
}

export { isEngineeringRepairRequest, isSourceInspectionRequest, isWorkspaceMissionWorkRequest };

// Construction and executable experiments must not be reduced to public research.
export function isConstructionExecutionRequest(message = '') {
  const value = String(message ?? '');
  return /\b(?:konstruera|simulera|modellera|bygg|skapa|implementera|construct|simulate|build|create|implement|generate)\b/i.test(value) &&
    /\b(?:robot\w*|humanoid\w*|3d|modell\w*|model\w*|simulering\w*|simulation\w*|fysik|physics|animation\w*|rigg\w*|mesh\w*|glb|prototype|prototyp\w*)\b/i.test(value);
}

const FILE_LIKE_HOST = /\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|markdown|css|html?|py|rb|go|rs|java|kt|kts|swift|ya?ml|toml|xml|svg|png|jpe?g|webp|gif|ico|txt|lock|map|wasm|vue|svelte|php|cs|cpp|cc|hpp|sh|sql|csv|pdf)$/i;
const PUBLIC_HTTP_URL = /https?:\/\/[^\s"'<>]+/gi;
// JavaScript \b is ASCII-only, so Swedish verbs that start with å/ä/ö need Unicode boundaries.
const TOKEN_START = String.raw`(?<![\p{L}\p{N}_])`;
const TOKEN_END = String.raw`(?![\p{L}\p{N}_])`;
const RESEARCH_INTENT = new RegExp(TOKEN_START + String.raw`(?:undersök\w*|jämför\w*|research|compare|webbsök\w*|källor)` + TOKEN_END, 'iu');
const URL_READ_INTENT = new RegExp(TOKEN_START + String.raw`(?:vad\s+står|what\s+does|what(?:'s|\s+is)\s+on|läs|read|sammanfatta\w*|summar(?:y|ize|ise)|kolla|check|öppna|open|titta\s+på|look\s+at|visa|show|hämta|fetch|citera|quote|innehåll|content|homepage|startsida(?:n)?)` + TOKEN_END, 'iu');
const BROWSER_INTERACTION = new RegExp(TOKEN_START + String.raw`(?:log\s*in(?:to)?|sign\s*in(?:to)?|play|click|interact|fill\s+out|upload|download|submit|type\s+into|press|klicka|interagera|logga\s+in|fyll\s+i|ladda\s+(?:upp|ned)|spela\s+(?:en\s+)?(?:match|parti|omgång|spel)|använd(?:a)?\s+(?:webbläsaren|webby))` + TOKEN_END, 'iu');
const PERSONAL_OR_ACCOUNT = new RegExp(TOKEN_START + String.raw`(?:mina|mitt|min|my|our|login|sign[- ]?in|account|konto|dashboard)` + TOKEN_END, 'iu');
const DASHBOARD_SURFACE = new RegExp(TOKEN_START + String.raw`(?:railway|chess|stockfish|dashboard|account|konto)` + TOKEN_END, 'iu');
const UI_SECTION_NAVIGATION = new RegExp(TOKEN_START + String.raw`(?:open|öppna)\s+(?:the\s+)?(?:issues?|pull\s+requests?|settings|login|sign[- ]?in|cart|checkout|mac-sidan|sidan)` + TOKEN_END, 'iu');
const EXPLICIT_BROWSER_SURFACE = new RegExp(TOKEN_START + String.raw`(?:browser|webagent|web\s*agent|webby|webbläsare)` + TOKEN_END, 'iu');
const NAMED_WEB_SURFACE = /\b(?:website|web\s*site|site|page|browser|webagent|web\s*agent|railway|chess|stockfish|url|domain|online)\b|hemsida|webbsida|webbplats|webby|webbläsare|sajt|webbsidan|webbplatsen|https?:\/\//i;

function namedPublicHosts(message = '') {
  return (String(message ?? '').match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi) ?? [])
    .filter(host => !FILE_LIKE_HOST.test(host));
}

/** Public HTTP(S) URLs and hostnames that are not repository filenames. */
export function extractPublicWebTargets(message = '') {
  const value = String(message ?? '');
  const urls = [...value.matchAll(PUBLIC_HTTP_URL)].map(match => match[0].replace(/[).,;:!?]+$/, ''));
  return Object.freeze([...new Set([...urls, ...namedPublicHosts(value)])]);
}

export function hasPublicWebTarget(message = '') {
  const value = String(message ?? '');
  return extractPublicWebTargets(value).length > 0 || NAMED_WEB_SURFACE.test(value);
}

function isStandalonePublicResearch(message = '') {
  const value = String(message ?? '');
  return RESEARCH_INTENT.test(value) &&
    !/\b(?:logga\s+in|sign\s+in|log\s+in|klicka|click|spela|play|interagera|interact|fyll\s+i|fill\s+out|köp|buy|boka|book|ladda\s+(?:upp|ned)|upload|download|mina|mitt|min|my|our)\b/i.test(value) &&
    !isRepositoryEngineeringRequest(value) && !isSourceInspectionRequest(value) && !isGameTaskRequest(value);
}

/**
 * Read or summarize a public URL/host. This is not browser interaction.
 * Language-neutral: Swedish and English read verbs share the same path.
 */
export function isPublicUrlReadRequest(message = '') {
  const value = String(message ?? '').trim();
  if (!value || isBrowserExecutionRequest(value) || isConstructionExecutionRequest(value)) return false;
  if (isRepositoryEngineeringRequest(value) || isSourceInspectionRequest(value) || isGameTaskRequest(value)) return false;
  if (!hasPublicWebTarget(value) || extractPublicWebTargets(value).length === 0) return false;
  if (BROWSER_INTERACTION.test(value) || PERSONAL_OR_ACCOUNT.test(value)) return false;
  return URL_READ_INTENT.test(value) || RESEARCH_INTENT.test(value) ||
    /^(?:https?:\/\/\S+)$/i.test(value) ||
    /[?？]\s*$/.test(value);
}

function missionKeepsEngineeringCatalog(ownerGoal = '') {
  const goal = String(ownerGoal ?? '').trim();
  if (!goal) return false;
  if (isConstructionExecutionRequest(goal) || isGameTaskRequest(goal) || isRepositoryEngineeringRequest(goal) || isBrowserExecutionRequest(goal) || isWorkspaceMissionWorkRequest(goal)) return true;
  return /\b(?:audit|refactor|debug|debugging|implement|implementation|codebase|repository|workspace|website|web\s*app|webapp|hemsida|projekt|project files?)\b/i.test(goal);
}

function researchScopeText(message = '', ownerGoal = '') {
  return (String(ownerGoal ?? '') + '\n' + String(message ?? '')).trim();
}

/** Science and experiment labs stay off ordinary game, site and news turns. */
export function isMissionResearchRequest(message = '', { ownerGoal = '' } = {}) {
  const text = researchScopeText(message, ownerGoal);
  return /\b(?:hypotes(?:er|is)?|hypothesis|hypotheses|experiment(?:et|en)?|habitat|marsbas|moon base|failure cascade|perception lab|model adequacy|autonoma? research|forsknings(?:plan|loop|fråga)|scientific|vetenskaplig\w*|competing explanations|information gain|research role|intelligence cycle|research memory|forskningsminne)\b/i.test(text);
}

/** Bounded game simulations stay available for game work and explicit research. */
export function isGameSimulationRequest(message = '', { ownerGoal = '' } = {}) {
  if (isMissionResearchRequest(message, { ownerGoal })) return true;
  const text = researchScopeText(message, ownerGoal);
  return isGameTaskRequest(text) &&
    /\b(?:skapa|bygg|create|build|improve|förbättra|fortsätt|continue|repair|fix|utveckla|develop|spelmekanik|gameplay)\b/i.test(text);
}

/** Public information research does not require interactive browser control. */
export function isPublicResearchRequest(message = '', { ownerGoal = '' } = {}) {
  if (isBrowserExecutionRequest(message) || isConstructionExecutionRequest(message)) return false;
  if (!isStandalonePublicResearch(message) && !isPublicUrlReadRequest(message)) return false;
  // A follow-up such as "jämför de två filerna" must not strip workspace, build,
  // browser or GitHub tools from an already bound game, repository or browser mission.
  if (missionKeepsEngineeringCatalog(ownerGoal)) return false;
  return true;
}

/**
 * Browser tasks are execution requests when the owner asks to interact with a
 * named site, account surface or browser. Reading or summarizing a URL is not
 * interaction, even when the verb is "kolla", "öppna", "check" or "open".
 */
export function isBrowserExecutionRequest(message = '') {
  const value = String(message ?? '').trim();
  if (!value) return false;
  const capabilityQuestion = /^(?:can|could|does|is)\s+(?:the\s+)?(?:webagent|web\s*agent|agent|nyaninja)\b/i.test(value) &&
    !/\b(?:my|this|that|our)\b/i.test(value);
  const swedishCapabilityQuestion = /^kan\s+(?:webagenten|webagent|agenten|nyaninja)\b/i.test(value) &&
    !/\b(?:min|mitt|mina|denna|den\s+här)\b/i.test(value);
  if (capabilityQuestion || swedishCapabilityQuestion) return false;
  const namedSurface = NAMED_WEB_SURFACE.test(value);
  const hostTarget = namedPublicHosts(value).length > 0;
  const webTarget = namedSurface || hostTarget;
  if (!webTarget) return false;
  if (BROWSER_INTERACTION.test(value)) return true;
  if (PERSONAL_OR_ACCOUNT.test(value) && DASHBOARD_SURFACE.test(value) &&
      new RegExp(TOKEN_START + String.raw`(?:find|locate|open|check|hitta|öppna|kolla|gå\s+till)` + TOKEN_END, 'iu').test(value)) return true;
  if (UI_SECTION_NAVIGATION.test(value)) return true;
  if (EXPLICIT_BROWSER_SURFACE.test(value) &&
      new RegExp(TOKEN_START + String.raw`(?:open|play|click|use|control|öppna|spela|klicka|använd)` + TOKEN_END, 'iu').test(value)) return true;
  if (new RegExp(TOKEN_START + String.raw`(?:gå\s+in\s+på|gå\s+till|go to|visit|navigate)` + TOKEN_END, 'iu').test(value) &&
      new RegExp(TOKEN_START + String.raw`(?:och|and|then|sedan)` + TOKEN_END, 'iu').test(value) &&
      new RegExp(TOKEN_START + String.raw`(?:öppna|open|hämta|fetch|klicka|click|spela|play|logga|login)` + TOKEN_END, 'iu').test(value)) return true;
  return false;
}

/** A standalone site task is independent of the currently selected game or app project. */
export function isIndependentWebMission(message = '') {
  return isBrowserExecutionRequest(message) || isPublicUrlReadRequest(message);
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

/** Only an established mission supplies historical intent; ordinary questions stay independent. */
export function missionPolicyMessage({message='',ownerGoal='',hasMission=false,resumed=false}={}) {
  const current=String(message??'').trim();
  const original=String(ownerGoal??'').trim();
  if(!hasMission||!original||original===current)return current;
  // Keep engineering context for defect follow-ups inside an open engineering Mission.
  if(!resumed&&!shouldResumeRepairVerification(current)){
    if(missionKeepsEngineeringCatalog(original)&&(isEngineeringDefectReport(current)||isRepositoryEngineeringRequest(current))){
      return original+'\n'+current;
    }
    return current;
  }
  return original+'\n'+current;
}

/** Short knowledge questions can skip prior-mission fanout and still keep this chat's history. */
export function isOrdinaryChatQuestion(message = '') {
  const value = String(message ?? '').trim();
  if (!value || value.length > 500) return false;
  if (isConstructionExecutionRequest(value) || isRepositoryEngineeringRequest(value) || isSourceInspectionRequest(value) || isGameTaskRequest(value) || isBrowserExecutionRequest(value) || isEngineeringRepairRequest(value)) return false;
  if (isPublicUrlReadRequest(value) || hasPublicWebTarget(value) && extractPublicWebTargets(value).length > 0) return false;
  if (/\b(?:bygg|skapa|skriv|ändra|lägg\s+till|ta\s+bort|kör|testa|implementera|fixa|reparera|felsök\w*|debug(?:ging)?|filer?|filen|kod|html|css|javascript|npm|node|git|deploy|commit|workspace|create|build|write|edit|add|remove|run|test|file|code|function|funktion)\b/i.test(value)) return false;
  return /^(?:förklara|vad|hur|varför|vilken|vilka|what|why|how|explain|describe)\b/i.test(value) || /[?？]\s*$/.test(value);
}

/** Direct explanations can skip the engineering catalog. Current-events questions still need search. */
export function isDirectKnowledgeQuestion(message = '') {
  const value = String(message ?? '').trim();
  if (!isOrdinaryChatQuestion(value)) return false;
  if (isPublicResearchRequest(value) || isMissionResearchRequest(value)) return false;
  return !/\b(?:latest|news|nytt|nyheter|idag|aktuell\w*|release|pris|kostar|who\s+won|vem\s+vann)\b/i.test(value);
}

/** Greetings and other short non-task turns should not load the Operator catalog. */
export function isSimpleConversation(message = '') {
  const value = String(message ?? '').trim();
  if (!value || value.length > 160) return false;
  if (isDirectKnowledgeQuestion(value)) return true;
  if (isConstructionExecutionRequest(value) || isRepositoryEngineeringRequest(value) || isSourceInspectionRequest(value) || isGameTaskRequest(value) || isBrowserExecutionRequest(value)) return false;
  if (isPublicResearchRequest(value) || isMissionResearchRequest(value) || isPublicUrlReadRequest(value)) return false;
  if (hasPublicWebTarget(value) && extractPublicWebTargets(value).length > 0) return false;
  if (/\b(?:bygg|skapa|skriv|ändra|lägg\s+till|ta\s+bort|kör|testa|implementera|fixa|reparera|filer?|filen|kod|html|css|javascript|npm|node|git|deploy|commit|workspace|create|build|write|edit|add|remove|run|test|file|code|function|funktion|inspect|investigate|debug)\b/i.test(value)) return false;
  return /^(?:hi|hello|hey|hej|hallå|thanks|thank you|tack|ok|okej)\b/i.test(value) ||
    /\b(?:säg|say)\s+hello\b/i.test(value);
}

function isReadOnlyDiagnosisRequest(message = '') {
  return isReadOnlySourceDiagnosis(message);
}

/** Read-only repository inspection can stay on the source tools without the full production catalog. */
export function isBoundedSourceInspectRequest(message = '') {
  const value = String(message ?? '');
  if (isEngineeringRepairRequest(value) || isConstructionExecutionRequest(value)) return false;
  const sourceTool = /\bgithub_(?:diagnose_source|inspect_public_source)\b/.test(value);
  const diagnosis = sourceTool ||
    /\b(?:inspect|investigate|review|analyze|diagnose|undersök\w*|granska\w*|analysera\w*|report|visa|läs)\b/i.test(value);
  const mutating = isReadOnlyDiagnosisRequest(value)
    ? /\b(?:apply (?:the |this )?(?:patch|fix)|implement the|write the|edit the|commit)\b/i.test(value)
    : /\b(?:fix|repair|implement|refactor|debug|patch|write|edit|commit|publish|reparera\w*|implementera\w*|ändra)\b/i.test(value);
  if ((isRepositoryEngineeringRequest(value) || sourceTool) && diagnosis && !mutating) return true;
  return isSourceInspectionRequest(value) && !mutating;
}

export function chatModelForMessage({ message = '' } = {}) {
  const value = String(message ?? '').trim();
  if (!value || (isQuickBoundedGameRequest(value) && !isBrowserExecutionRequest(value))) return 'grok-4.3';
  const gameEngineeringIntent = isGameEngineeringIntent(value);
  const browserExecutionIntent = isBrowserExecutionRequest(value) && !isPublicResearchRequest(value);
  const expertIntent = isRepositoryEngineeringRequest(value) || browserExecutionIntent || /\b(?:architecture|architect|refactor|debug|debugging|repair|implement|code|codebase|repository|security|deploy|audit|review|analyze|analysis|optimization|optimize|billing|credits|cost|bug|bugs|robust|risk|mission runtime|end[- ]to[- ]end|full chain|deep dive|complex reasoning|felsök|buggar|kostnad|krediter|granska|granskning|optimera|säkerhet|reparera|omstrukturera|implementera|arkitektur|djupdyk|verifiera hela kedjan)\b/i.test(value) ||
    value.length >= 1200 ||
    gameEngineeringIntent;
  return expertIntent ? 'grok-4.7' : 'grok-4.3';
}

export function chatReasoningEffort({ message = '' } = {}) {
  if (isQuickBoundedGameRequest(message) && !isBrowserExecutionRequest(message)) return 'low';
  if (isRepositoryEngineeringRequest(message) || isGameEngineeringIntent(message) || (isBrowserExecutionRequest(message) && !isPublicResearchRequest(message))) return 'medium';
  // Ordinary explanations stay on the economical model with bounded reasoning.
  return 'low';
}

/**
 * Resource plan over the existing model router, capability scopes and Mission budget.
 * It never raises a ceiling or weakens verification; it only chooses a cheaper
 * sufficient path before the first paid call.
 */
export function composeAdaptiveResourcePlan({
  message = '', ownerGoal = '', remainingUsd = null, webSearch = false
} = {}) {
  const hasMission = Boolean(String(ownerGoal ?? '').trim());
  const policyMessage = missionPolicyMessage({
    message, ownerGoal, hasMission, resumed: false
  }) || String(message ?? '');
  const remaining = Number.isFinite(remainingUsd) ? remainingUsd : null;
  const tightBudget = remaining != null && remaining <= 0.25;
  const constrainedDelivery = remaining != null && remaining <= 1;
  const simple = webSearch !== true &&
    (isDirectKnowledgeQuestion(policyMessage) || isSimpleConversation(policyMessage)) &&
    (!ownerGoal || isDirectKnowledgeQuestion(ownerGoal) || isSimpleConversation(ownerGoal));
  const inspect = !simple && isBoundedSourceInspectRequest(policyMessage) && !isEngineeringRepairRequest(policyMessage) &&
    !isWorkspaceMissionWorkRequest(policyMessage) && !isConstructionExecutionRequest(policyMessage);
  const research = !simple && !inspect && isPublicResearchRequest(policyMessage, { ownerGoal });
  // An open engineering Mission keeps the full catalog for short defect follow-ups.
  const openEngineeringMission = hasMission && missionKeepsEngineeringCatalog(ownerGoal) &&
    !isDirectKnowledgeQuestion(message) && !isSimpleConversation(message);
  const repairLike = openEngineeringMission || isConstructionExecutionRequest(policyMessage) || isRepositoryEngineeringRequest(policyMessage) ||
    isGameTaskRequest(policyMessage) || isBrowserExecutionRequest(policyMessage) ||
    /\b(?:repair|fix|implement|build|debug|reparera|implementera|bygg)\b/i.test(policyMessage);
  const compact = tightBudget && !simple && !inspect && !research && !repairLike;
  const expert = chatModelForMessage({ message: policyMessage }) === 'grok-4.7';
  const construction = isConstructionExecutionRequest(policyMessage);
  const model = simple || inspect || research || compact || tightBudget || (construction && constrainedDelivery) ? 'grok-4.3' : (expert ? 'grok-4.7' : 'grok-4.3');
  const promptScope = simple ? 'simple' : inspect ? 'inspect' : compact ? 'compact' : 'full';
  const toolScope = simple ? 'none' : inspect ? 'source_inspect' : research ? 'research' : compact ? 'compact' : 'full';
  const maxOutputTokens = simple || compact ? 1024 : inspect ? 4096 : tightBudget || (construction && constrainedDelivery) ? 2048 : model === 'grok-4.7' ? 8192 : 4096;
  // Full repair keeps its tool chain, but the outbound history stays under the
  // long-context threshold once tool schemas and the system prompt are counted.
  const maxContextChars = simple || compact ? 48_000 : inspect || research || tightBudget || (construction && constrainedDelivery) ? 96_000 : 160_000;
  return Object.freeze({
    schema: 'nyaninja/adaptive-resource-plan/v1',
    complexity: simple ? 'simple' : inspect || research || compact ? 'bounded' : expert ? 'complex' : 'standard',
    promptScope,
    toolScope,
    model,
    maxOutputTokens,
    reasoningEffort: simple || inspect || compact ? 'low' : chatReasoningEffort({ message: policyMessage }),
    maxContextChars,
    remainingUsd: remaining,
    tightBudget,
    recovery: Object.freeze(['shrink_output', 'compact_context', 'narrow_tools', 'economy_model', 'stage_continue']),
    raisesBudgetCeiling: false,
    weakensVerification: false
  });
}

export function chatAgentPolicy({ message = '', ownerGoal = '', modelProvider = 'xai', remainingHostMs = Infinity, remainingUsd = null } = {}) {
  const browserMission = isBrowserExecutionRequest(message) || isBrowserExecutionRequest(ownerGoal);
  const quickGame = isQuickBoundedGameRequest(message) && !browserMission;
  const resourcePlan = composeAdaptiveResourcePlan({ message, ownerGoal, remainingUsd });
  const directKnowledge = !browserMission && resourcePlan.promptScope === 'simple';
  return runPolicy({
    maxSteps: quickGame ? 36 : directKnowledge ? 4 : resourcePlan.promptScope === 'inspect' || resourcePlan.promptScope === 'compact' ? 24 : 100,
    maxToolCalls: quickGame ? 56 : directKnowledge ? 2 : resourcePlan.promptScope === 'inspect' || resourcePlan.promptScope === 'compact' ? 16 : 300,
    maxCallsPerStep: 6,
    maxRunMs: Math.max(1, Math.min(quickGame ? 300_000 : 1_200_000, remainingHostMs - 15_000)),
    modelTimeoutMs: quickGame ? 240_000 : 300_000,
    modelIdleTimeoutMs: 75_000,
    maxModelRetries: quickGame ? 1 : 2,
    // Paid provider timeouts are ambiguous: the request may already have been billed.
    // Local Ollama can safely retry because it does not create another paid API charge.
    maxModelTimeoutRetries: modelProvider === 'ollama' && !quickGame ? 1 : 0,
    toolTimeoutMs: quickGame ? 180_000 : 360_000,
    // Compact accumulated tool history earlier for bounded research; preserve the latest batch and receipts.
    maxContextChars: resourcePlan.maxContextChars,
    maxToolInputChars: 56_000,
    maxContextImages: 2,
    maxRunCostUsd: (isBrowserExecutionRequest(message) || isBrowserExecutionRequest(ownerGoal)) ? 2 : 0,
    remainingUsd: resourcePlan.remainingUsd,
    compactSelfModel: resourcePlan.promptScope === 'simple' || resourcePlan.promptScope === 'inspect' || resourcePlan.promptScope === 'compact' || isConstructionExecutionRequest(message) || isConstructionExecutionRequest(ownerGoal) || (Number.isFinite(resourcePlan.remainingUsd) && resourcePlan.remainingUsd <= 1),
    omitUnavailableTools: resourcePlan.toolScope === 'none' || resourcePlan.toolScope === 'source_inspect' || resourcePlan.toolScope === 'compact',
    // Keep working while the plan is open. The stall stop remains the no-progress brake.
    maxOpenPlanContinuations: directKnowledge ? 2 : 6
  });
}
