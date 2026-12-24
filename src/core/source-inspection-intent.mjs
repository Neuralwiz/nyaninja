/**
 * Deterministic source-inspection and repair intent.
 * Classification only: this module does not authorize tools or execute reads.
 */

const FILE_EXTENSION = /\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|markdown|css|html?|py|rb|go|rs|java|kt|yml|yaml|toml|xml|svg|txt|sh|sql|vue|svelte)$/i;
const EXACT_PATH = /(?:^|[\s"'`(])((?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+\.[A-Za-z0-9]+)(?=$|[\s"'`),.:;!?])/g;
const BASENAME_FILE = /(?:^|[\s"'`(])([A-Za-z0-9._-]+\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|css|html|py|yml|yaml|toml))(?=$|[\s"'`),.:;!?])/gi;
const OWNER_REPO = /\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\b/g;
const GITHUB_REPO = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi;
const COMMIT_SHA = /\b([a-f0-9]{40})\b/i;
const OWN_PRODUCT = /\b(?:nyaninja\w*|egen(?:\s+kodbas\w*)?|own codebase|your own|din egen)\b/i;
const SOURCE_SURFACE = /\b(?:repo(?:sitory|t)?|github|codebase|kodbas\w*|källkod\w*|source(?:\s+code)?|implementation(?:er|s)?|modul(?:en|er)?|module|fil(?:en|er)?|file|chat(?:ten)?|agent[- ]loop|chat-policy|verktygsregistrering(?:en)?|tool registration|arkitektur(?:en)?|architecture|subsystem|undersystem)\b/i;
const INSPECTION_VERB = /\b(?:läs|las|read|inspect|inspection|investigate|review|analyze|analyse|analysis|analys|analysera\w*|undersök\w*|granska\w*|kartlägg\w*|map|mapping|jämför\w*|compare|comparison|diagnose|diagnos(?:e|is|era)?|förklara|explain|how does|hur fungerar|visa|report|trace|find(?:\s+\w+){0,3}\s+(?:references?|referenser)|hitta(?:\s+\w+){0,3}\s+(?:referenser|references?))\b/i;
const SUBSYSTEM_QUESTION = /^(?:hur fungerar|how does|explain how|förklara hur)\b/i;
const EXTERNAL_RESEARCH = /\b(?:https?:\/\/|www\.|apple\.com|latest news|nyheter|who won|vem vann|aktiekurs|weather|väder)\b/i;
const READ_ONLY_DIAGNOSIS = /\b(?:do not modify|don't modify|stop before write(?:back)?|propose (?:a |an )?(?:minimal )?(?:patch|fix)|föreslå(?:\s+\w+){0,4}\s+(?:patch|fix)|diagnos(?:e|is|era)?)\b/i;
const REPAIR_VERB = /\b(?:repair|fix(?:es|ing|a|ade)?|reparera\w*|åtgärda\w*|implement|implementera|ändra|patch(?:a|ing|es)?|write the|edit the|commit|publish|publicera|apply (?:the |this )?(?:patch|fix))\b/i;
const NEGATED_REPAIR = /\b(?:do not|don't|inte|utan att)\s+(?:modify|repair|fix|ändra|reparera|implement)/i;

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

export function extractNamedCommitSha(message = '') {
  const match = String(message ?? '').match(COMMIT_SHA);
  return match ? match[1].toLowerCase() : null;
}

export function extractNamedRepositories(message = '') {
  const value = String(message ?? '');
  const found = [];
  for (const match of value.matchAll(GITHUB_REPO)) found.push(match[1].replace(/\.git$/i, ''));
  for (const match of value.matchAll(OWNER_REPO)) {
    const candidate = match[1];
    if (FILE_EXTENSION.test(candidate) || candidate.includes('..')) continue;
    if (/^(?:src|test|docs|scripts|demo)\//i.test(candidate)) continue;
    found.push(candidate);
  }
  return unique(found);
}

export function extractNamedFilePaths(message = '') {
  const value = String(message ?? '');
  const exact = [];
  for (const match of value.matchAll(EXACT_PATH)) {
    if (!match[1].includes('..')) exact.push(match[1]);
  }
  const basenames = [];
  for (const match of value.matchAll(BASENAME_FILE)) {
    if (!exact.some(path => path.endsWith('/' + match[1]) || path === match[1])) basenames.push(match[1]);
  }
  return Object.freeze({
    exact: unique(exact),
    basenames: unique(basenames)
  });
}

export function isReadOnlySourceDiagnosis(message = '') {
  const value = String(message ?? '');
  if (/\b(?:apply (?:the |this )?(?:patch|fix)|implement the|write the|edit the|commit|reparera\w*|implementera\w*|ändra)\b/i.test(value) &&
      !READ_ONLY_DIAGNOSIS.test(value)) {
    return false;
  }
  return READ_ONLY_DIAGNOSIS.test(value);
}

export function isEngineeringRepairRequest(message = '') {
  const value = String(message ?? '');
  if (!value.trim()) return false;
  if (isReadOnlySourceDiagnosis(value)) return false;
  if (NEGATED_REPAIR.test(value) && !/\b(?:then|sedan|och)\s+(?:repair|fix|reparera|implement)/i.test(value)) {
    return false;
  }
  return REPAIR_VERB.test(value);
}

const WORKSPACE_MISSION_WORK = /\b(?:independent(?:ly)? verif(?:y|ied|ication)|oberoende verifier\w*|confirm(?:s|ed)? (?:the current file |both )?digests?|mission_commit_plan|committed (?:mission )?plan|workspace_(?:read_file|write_file|apply_edits|search)|replace\b|write (?:the )?file|skriv(?:er)?(?:\s+\w+){0,3}\s+fil|(?:current )?project workspace|owner requirements|registering(?:\s+\w+){0,4}\s+requirements)\b/i;

/**
 * Bound Studio workspace Mission work is not GitHub source inspection.
 * Independent verification, digest confirmation and workspace mutation need the
 * engineering catalog, including mission_commit_plan.
 */
export function isWorkspaceMissionWorkRequest(message = '') {
  return WORKSPACE_MISSION_WORK.test(String(message ?? ''));
}

function hasSourceContext(message) {
  const value = String(message ?? '');
  return OWN_PRODUCT.test(value) || SOURCE_SURFACE.test(value) ||
    extractNamedRepositories(value).length > 0 ||
    /\bgithub_(?:diagnose_source|inspect_public_source|inspect_source)\b/.test(value);
}

/**
 * Read-only repository/source investigation. Repair stays a separate intent.
 * External website or news research is not repository inspection.
 */
export function isSourceInspectionRequest(message = '') {
  const value = String(message ?? '').trim();
  if (!value) return false;
  if (EXTERNAL_RESEARCH.test(value) && !hasSourceContext(value)) return false;
  if (isEngineeringRepairRequest(value) || isWorkspaceMissionWorkRequest(value)) return false;
  const files = extractNamedFilePaths(value);
  const namedFile = files.exact.length > 0 || files.basenames.length > 0;
  const sourceLikeFile = [...files.exact, ...files.basenames].some(path =>
    /^(?:src|test|docs|scripts|demo)\//.test(path) || /\.(?:mjs|cjs|js|jsx|ts|tsx)$/.test(path)
  );
  const inspectionVerb = INSPECTION_VERB.test(value) || SUBSYSTEM_QUESTION.test(value) ||
    /\bgithub_(?:diagnose_source|inspect_public_source)\b/.test(value);
  if (!inspectionVerb && !namedFile) return false;
  if (namedFile && (inspectionVerb || /^(?:läs|las|read)\b/i.test(value)) && (hasSourceContext(value) || sourceLikeFile)) return true;
  if (SUBSYSTEM_QUESTION.test(value) && OWN_PRODUCT.test(value)) return true;
  if (/\b(?:jämför\w*|compare)\b/i.test(value) && /\b(?:implementation(?:er|s)?|modul(?:er)?|modules?|filer|files)\b/i.test(value)) return true;
  return inspectionVerb && hasSourceContext(value);
}

export function classifyChatExecutionIntent(message = '') {
  const value = String(message ?? '').trim();
  if (isEngineeringRepairRequest(value)) return 'repair';
  if (isSourceInspectionRequest(value)) return 'source_inspection';
  return 'other';
}
