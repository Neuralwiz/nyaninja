import { isSensitiveProjectPath, normalizeProjectPath } from '../policy/write-scope.mjs';

const GENERATED_PATH = /(^|\/)(?:node_modules|\.git|\.wrangler|\.next|coverage|dist|build|\.cache)(\/|$)/i;
const TEST_DIRECTORY = /^(?:test|tests|__tests__|e2e|playwright)(?:\/|$)/i;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const PROTECTED_CONFIG = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', '.npmrc', 'wrangler.toml', 'wrangler.json', 'wrangler.jsonc']);
const REPAIRABLE_SOURCE = /\.(?:mjs|cjs|js|mts|cts|ts|tsx|jsx|html|css|scss|sass|less|vue|svelte|astro|json|svg)$/i;
const SOURCE_EXTENSIONS = ['.mjs', '.cjs', '.js', '.mts', '.cts', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.astro', '.json', '.html', '.css', '.scss', '.svg'];
const LOW_SIGNAL = new Set(['error', 'errors', 'failed', 'failure', 'cannot', 'could', 'should', 'would', 'undefined', 'null', 'true', 'false', 'expected', 'actual', 'status', 'source', 'build', 'test', 'tests', 'file', 'line', 'chunk', 'module', 'script', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'when', 'where', 'what', 'into', 'after', 'before', 'while', 'during', 'owner', 'project', 'repair']);

const tokenize = value => String(value ?? '')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .toLocaleLowerCase('en-US')
  .match(/[a-z][a-z0-9_$-]{2,}/g) ?? [];

function collectDiagnosticText(value, depth = 0, output = []) {
  if (depth > 4 || output.join('').length > 24_000 || value == null) return output;
  if (typeof value === 'string') output.push(value.slice(0, 8000));
  else if (Array.isArray(value)) {
    for (const item of value.slice(0, 40)) collectDiagnosticText(item, depth + 1, output);
  } else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value).slice(0, 40)) {
      if (/content|source|secret|token|credential|authorization/i.test(key)) continue;
      collectDiagnosticText(item, depth + 1, output);
    }
  }
  return output;
}

function resolveImport(fromPath, specifier, knownPaths) {
  if (typeof specifier !== 'string' || !specifier.startsWith('.')) return null;
  const parts = fromPath.split('/');
  parts.pop();
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  const base = parts.join('/');
  const candidates = [base, ...SOURCE_EXTENSIONS.map(ext => base.endsWith(ext) ? null : base + ext).filter(Boolean),
    ...SOURCE_EXTENSIONS.map(ext => base + '/index' + ext)];
  return candidates.find(path => knownPaths.has(path)) ?? null;
}

function buildImportGraph(files) {
  const known = new Set(files.map(file => file.path));
  const outgoing = new Map(), incoming = new Map();
  const pattern = /(?:\bimport\s+(?:[^'";]*?\s+from\s+)?|\bexport\s+[^'";]*?\s+from\s+|\brequire\s*\(|\bimport\s*\()(['"])(\.[^'"]+)\1/g;
  for (const file of files) {
    const targets = new Set();
    let match;
    while ((match = pattern.exec(file.content)) !== null) {
      const target = resolveImport(file.path, match[2], known);
      if (target && target !== file.path) targets.add(target);
    }
    outgoing.set(file.path, targets);
    for (const target of targets) {
      if (!incoming.has(target)) incoming.set(target, new Set());
      incoming.get(target).add(file.path);
    }
  }
  return { outgoing, incoming };
}

function scoreFile(file, signalTokens) {
  const pathTokens = new Set(tokenize(file.path.replace(/[./_-]+/g, ' ')));
  const contentFrequency = new Map();
  for (const token of tokenize(file.content.slice(0, 64 * 1024))) {
    contentFrequency.set(token, Math.min(3, (contentFrequency.get(token) ?? 0) + 1));
  }
  let score = 0;
  for (const token of signalTokens) {
    if (LOW_SIGNAL.has(token)) continue;
    if (pathTokens.has(token)) score += 8;
    score += (contentFrequency.get(token) ?? 0) * 2;
  }
  return score;
}

function sourcePriority(path) {
  return /\.(?:mjs|cjs|js|mts|cts|ts|tsx|jsx)$/i.test(path) ? 0
    : /\.(?:vue|svelte|astro)$/i.test(path) ? 1
      : /\.(?:html|css|scss|sass|less)$/i.test(path) ? 2 : 3;
}

/** True only for bounded, ordinary project source/assets that the repair model may inspect and propose edits for. */
export function isRepairModelSourcePath(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return false;
  let path;
  try { path = normalizeProjectPath(value); }
  catch { return false; }
  if (path !== value || path.split('/').some(part => part.startsWith('.')) ||
      isSensitiveProjectPath(path) || GENERATED_PATH.test(path) ||
      TEST_DIRECTORY.test(path) || TEST_FILE.test(path) ||
      PROTECTED_CONFIG.has(path.slice(path.lastIndexOf('/') + 1).toLowerCase())) return false;
  return REPAIRABLE_SOURCE.test(path);
}

/**
 * Select source files from the exact frozen workspace snapshot.
 * Explicit diagnostic paths win; then rank source by diagnostic/goal vocabulary
 * and expand one hop through relative imports and reverse imports. The model
 * still receives only this bounded read/write scope; execution sees the full snapshot.
 */
export function selectRepairInspectPaths({ workspaceFiles, suggestedInspectPaths = [], goal = '', diagnostics = [],
  maxFiles = 8, maxFileBytes = 64 * 1024, maxTotalBytes = 192 * 1024 } = {}) {
  if (!Array.isArray(workspaceFiles) || !Array.isArray(suggestedInspectPaths) ||
      !Array.isArray(diagnostics) || typeof goal !== 'string' ||
      !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 8 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < maxFileBytes) {
    return Object.freeze({ status: 'not_run', reason: 'REPAIR_SOURCE_SELECTION_INPUT_INVALID',
      inspectPaths: Object.freeze([]), writablePaths: Object.freeze([]), selectionReasons: Object.freeze([]) });
  }
  const byPath = new Map(workspaceFiles
    .filter(file => file && isRepairModelSourcePath(file.path) &&
      typeof file.content === 'string' && /^[a-f0-9]{64}$/.test(file.sha256 ?? ''))
    .map(file => [file.path, file]));
  const files = [...byPath.values()];
  const hinted = [...new Set(suggestedInspectPaths)]
    .filter(path => typeof path === 'string' && byPath.has(path));
  const signalText = [goal, ...collectDiagnosticText(diagnostics)].join(' ');
  const signalTokens = [...new Set(tokenize(signalText))];
  const relevance = files.map(file => ({ path: file.path, score: scoreFile(file, signalTokens) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || sourcePriority(a.path) - sourcePriority(b.path) || a.path.localeCompare(b.path));
  const relevanceByPath = new Map(relevance.map(item => [item.path, item.score]));
  const { outgoing, incoming } = buildImportGraph(files);
  const relevanceSeeds = relevance.slice(0, Math.max(4, maxFiles * 2)).map(item => item.path);
  const graphNeighbors = [];
  const neighborSeen = new Set();
  for (const path of [...hinted, ...relevanceSeeds]) {
    const related = [...(outgoing.get(path) ?? []), ...(incoming.get(path) ?? [])]
      .sort((a, b) => sourcePriority(a) - sourcePriority(b) || a.localeCompare(b));
    for (const neighbor of related) {
      if (!hinted.includes(neighbor) && !neighborSeen.has(neighbor)) {
        neighborSeen.add(neighbor);
        graphNeighbors.push(neighbor);
      }
    }
  }
  const fallback = files.map(file => file.path)
    .sort((a, b) => sourcePriority(a) - sourcePriority(b) || a.localeCompare(b));
  const primaryRelevance = relevance.slice(0, Math.min(2, maxFiles)).map(item => item.path);
  const remainingRelevance = relevance.slice(primaryRelevance.length).map(item => item.path);
  const orderedSeen = new Set();
  const ordered = [...hinted, ...primaryRelevance, ...graphNeighbors, ...remainingRelevance, ...fallback]
    .filter(path => {
      if (orderedSeen.has(path)) return false;
      orderedSeen.add(path);
      return true;
    });
  const inspectPaths = [];
  const selectionReasons = [];
  let totalBytes = 0;
  for (const path of ordered) {
    const bytes = new TextEncoder().encode(byPath.get(path).content).byteLength;
    if (bytes > maxFileBytes || totalBytes + bytes > maxTotalBytes) continue;
    inspectPaths.push(path);
    const score = relevanceByPath.get(path) ?? 0;
    const reason = hinted.includes(path) ? 'diagnostic_path'
      : score > 0 ? 'signal_relevance'
        : graphNeighbors.includes(path) ? 'import_neighbor' : 'bounded_fallback';
    selectionReasons.push(Object.freeze({ path, reason, score }));
    totalBytes += bytes;
    if (inspectPaths.length >= maxFiles) break;
  }
  const paths = Object.freeze(inspectPaths);
  return Object.freeze({
    status: paths.length ? 'ready' : 'not_run',
    reason: paths.length ? null : 'NO_SAFE_PROJECT_SOURCE_PATHS_WITHIN_MODEL_BUDGET',
    inspectPaths: paths,
    writablePaths: paths,
    selectionReasons: Object.freeze(selectionReasons)
  });
}

/** Browser-observed failures need a fresh observation of the exact candidate artifact. */
export function hasReproducibleBrowserRepairDiagnostics(diagnostics) {
  return Array.isArray(diagnostics) && diagnostics.some(item =>
    (item?.source === 'browser' || item?.source === 'responsive' || item?.source === 'accessibility') &&
    item?.status === 'failed'
  );
}
