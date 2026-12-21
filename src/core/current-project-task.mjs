import { isGameWorkIntent } from './game-requirement-contract.mjs';

const PRODUCT_INTENT = /\b(?:website|web\s*app|webapp|landing\s*page|dashboard|hemsida|webbsida|webbplats|webbapp|landningssida)\b/i;
const STATUS_REQUEST = /\b(?:vad kan du säga|vad vet du|hur ligger|hur ser|status|översikt|läget|what can you (?:say|tell)|project status|tell me about)\b/i;
const PROJECT_NOUN = /\b(?:projekt\w*|project|workspace|arbetsyt\w*|spelet|appen|nyaninja)\b/i;
const NESTED_PACKAGE = /^[A-Za-z0-9._-]+\/package\.json$/;

export function isProductWorkIntent(value) {
  return typeof value === 'string' && PRODUCT_INTENT.test(value) && !isGameWorkIntent(value);
}

export function isProjectStatusRequest(value) {
  const text = String(value ?? '');
  return STATUS_REQUEST.test(text) && PROJECT_NOUN.test(text);
}

function pathsOf(files) {
  return (Array.isArray(files) ? files : [])
    .map(file => typeof file === 'string' ? file : file?.path)
    .filter(path => typeof path === 'string');
}

export function classifyWorkspaceSurfaces(files = [], assets = []) {
  const paths = pathsOf(files);
  const nestedApps = [...new Set(paths.filter(path => NESTED_PACKAGE.test(path)).map(path => path.split('/')[0]))];
  const rootGame = paths.includes('index.html') || paths.includes('game.js') ||
    (Array.isArray(assets) && assets.some(asset => typeof asset?.binding?.gameObjectId === 'string' && asset.binding.gameObjectId));
  return {
    rootGame,
    nestedApps,
    leftoverRootGame: rootGame && nestedApps.length > 0,
    textFileCount: paths.length
  };
}

function intentOf(value) {
  if (isProjectStatusRequest(value)) return null;
  if (isProductWorkIntent(value)) return 'product';
  if (isGameWorkIntent(value)) return 'game';
  return null;
}

function latestIntent(messages) {
  for (const message of Array.isArray(messages) ? messages : []) {
    const intent = intentOf(message);
    if (intent) return intent;
  }
  return null;
}

/**
 * Decide which surface this turn is about. Inventory, leftover files and an
 * older Mission goal are context. They do not become the current task.
 */
export function resolveCurrentProjectTask({
  message = '', ownerGoal = '', recentMessages = [], files = [], assets = [], independentWeb = false
} = {}) {
  const surfaces = classifyWorkspaceSurfaces(files, assets);
  const statusRequest = isProjectStatusRequest(message);
  const currentIntent = intentOf(message);
  const inherited = latestIntent([
    ...recentMessages,
    ownerGoal
  ]);
  let kind = independentWeb && !currentIntent
    ? 'web'
    : currentIntent ?? (statusRequest ? inherited : null) ?? inherited ?? 'unknown';
  if (kind === 'unknown' && surfaces.nestedApps.length && surfaces.leftoverRootGame) kind = 'mixed';
  else if (kind === 'unknown' && surfaces.nestedApps.length && !surfaces.rootGame) kind = 'product';
  else if (kind === 'unknown' && surfaces.rootGame && !surfaces.nestedApps.length) kind = 'game';
  const leftover = [];
  if (surfaces.leftoverRootGame && kind !== 'game') leftover.push('root_game');
  if (surfaces.nestedApps.length && kind === 'game') leftover.push(...surfaces.nestedApps.map(name => 'nested_app:' + name));
  const inspection = kind === 'game' ? 'game_inspect_project' : 'workspace_analyze_project';
  return {
    schema: 'nyaninja/current-project-task/v1',
    kind,
    statusRequest,
    inspection: statusRequest || kind === 'product' || kind === 'mixed' || kind === 'game' ? inspection : null,
    leftover,
    nestedApps: surfaces.nestedApps,
    rootGame: surfaces.rootGame,
    authority: 'task_identity_only'
  };
}

export function renderCurrentProjectTask(task, { revision = null, fileCount = null } = {}) {
  if (!task || task.schema !== 'nyaninja/current-project-task/v1') return null;
  const leftover = task.leftover.length ? task.leftover.join(', ') : 'none';
  const apps = task.nestedApps.length ? task.nestedApps.join(', ') : 'none';
  return [
    'CURRENT PROJECT TASK — identity for this turn, not a completion claim.',
    'Kind: ' + task.kind + '.',
    'Status question: ' + (task.statusRequest ? 'yes' : 'no') + '.',
    'Nested apps: ' + apps + '.',
    'Root game present: ' + (task.rootGame ? 'yes' : 'no') + '.',
    'Leftover surfaces: ' + leftover + '.',
    Number.isSafeInteger(revision) ? 'Workspace revision: ' + revision + '.' : null,
    Number.isSafeInteger(fileCount) ? 'Text files: ' + fileCount + '.' : null,
    'File versions, asset counts and leftover files are inventory. They are not the project status.',
    'A leftover root game is not the current product when this turn is about a nested app or a status question after product work.',
    'Inspect the current task surface before answering. Report what that surface actually is, what works, what is leftover, and what remains unverified.',
    'Do not answer a project-status question by listing kit versions, asset counts or mixed leftover files as if they were one finished product.'
  ].filter(Boolean).join(' ');
}

const INSPECTION_TOOLS = new Set([
  'workspace_analyze_project',
  'workspace_analyze_product_experience',
  'game_inspect_project'
]);

export function hasCurrentProjectInspection(receipts, inspection = null) {
  return (Array.isArray(receipts) ? receipts : []).some(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' &&
    (receipt.name === inspection || INSPECTION_TOOLS.has(receipt.name))
  );
}

/** True when a prior successful inspect still matches the workspace revision. */
export function inspectionStillValid(receipts, { inspection = null, workspaceRevision = null } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  return rows.some(receipt => {
    if (receipt?.kind !== 'tool' || receipt.status !== 'ok') return false;
    if (!(receipt.name === inspection || INSPECTION_TOOLS.has(receipt.name))) return false;
    if (!Number.isSafeInteger(workspaceRevision)) return true;
    const seen = receipt.output?.workspaceRevision ?? receipt.output?.projectIntelligence?.workspaceRevision ??
      receipt.output?.revision ?? receipt.input?.workspaceRevision ?? null;
    if (!Number.isSafeInteger(seen)) return true;
    return seen === workspaceRevision;
  });
}

const LEFTOVER_LABEL = /\b(?:leftover|kvarleva|kvarlämnat|tidigare spel|gammalt(?:a)? (?:rot-)?spel(?:et)?|rot-spel(?:et)?|root game)\b/i;
const INVENTORY_AS_STATUS = /\b(?:game\.js|index\.html|nyaninja-kit(?:\.js)?|nyaninja-moments(?:\.js)?|binära tillgångar|binary assets)\b/i;
const VERSIONED_INVENTORY = /\bv(?:ersion)?\s*\d+\b/i;

/** After inspection, leftover files still cannot be reported as the current product. */
export function leftoverPresentedAsCurrent(text, task) {
  if (!task?.statusRequest || !Array.isArray(task.leftover) || !task.leftover.includes('root_game')) return false;
  const answer = String(text ?? '');
  if (LEFTOVER_LABEL.test(answer)) return false;
  if (INVENTORY_AS_STATUS.test(answer) && VERSIONED_INVENTORY.test(answer)) return true;
  const nestedNamed = (Array.isArray(task.nestedApps) ? task.nestedApps : []).some(name => {
    const lower = answer.toLowerCase();
    const short = String(name).toLowerCase().replace(/-app$/, '');
    return lower.includes(String(name).toLowerCase()) || (short.length >= 3 && lower.includes(short));
  });
  return !nestedNamed && /\b(?:2d-spel|3d-spel|spelprojektet|the game is|game project)\b/i.test(answer);
}

/** A project-status answer is not allowed until the current surface has been inspected. */
export function withCurrentProjectStatusAnswerPolicy(basePolicy, task) {
  if (!task?.statusRequest || typeof basePolicy?.validate !== 'function' || typeof basePolicy?.strip !== 'function') {
    return basePolicy;
  }
  const inspection = typeof task.inspection === 'string' ? task.inspection : 'workspace_analyze_project';
  return {
    async validate(text, receipts) {
      const base = await basePolicy.validate(text, receipts);
      const violations = [...(Array.isArray(base?.violations) ? base.violations : [])];
      if (!hasCurrentProjectInspection(receipts, inspection)) violations.push('PROJECT_STATUS_INSPECTION_REQUIRED');
      else if (leftoverPresentedAsCurrent(text, task)) violations.push('PROJECT_STATUS_LEFTOVER_AS_CURRENT');
      return { ok: violations.length === 0, violations };
    },
    async strip(text, receipts, violations) {
      if (Array.isArray(violations) && violations.includes('PROJECT_STATUS_INSPECTION_REQUIRED') &&
          !hasCurrentProjectInspection(receipts, inspection)) {
        return 'Jag kan inte beskriva projektets läge förrän den aktuella arbetsytan har inspekterats. Filversioner och tillgångsantal räcker inte som status.';
      }
      if (Array.isArray(violations) && violations.includes('PROJECT_STATUS_LEFTOVER_AS_CURRENT')) {
        const apps = Array.isArray(task.nestedApps) && task.nestedApps.length ? task.nestedApps.join(', ') : 'den aktuella appen';
        return 'Den aktuella uppgiften är ' + apps + '. Det gamla rot-spelet är leftover och filversioner eller tillgångsantal är inventarie, inte projektets läge. Jag kan inte styrka mer än den inspektion som faktiskt kördes.';
      }
      return basePolicy.strip(text, receipts, violations);
    }
  };
}
