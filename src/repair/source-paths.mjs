import { isSensitiveProjectPath, normalizeProjectPath } from '../policy/write-scope.mjs';

const GENERATED_PATH = /(^|\/)(?:node_modules|\.git|\.wrangler|\.next|coverage|dist|build|\.cache)(\/|$)/i;
const TEST_DIRECTORY = /^(?:test|tests|__tests__|e2e|playwright)(?:\/|$)/i;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const PROTECTED_CONFIG = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', '.npmrc', 'wrangler.toml', 'wrangler.json', 'wrangler.jsonc']);
const REPAIRABLE_SOURCE = /\.(?:mjs|cjs|js|mts|cts|ts|tsx|jsx|html|css|scss|sass|less|vue|svelte|astro|json|svg)$/i;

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

/** Select source files from the exact frozen workspace snapshot; diagnostic paths win. */
export function selectRepairInspectPaths({ workspaceFiles, suggestedInspectPaths = [], maxFiles = 8,
  maxFileBytes = 64 * 1024, maxTotalBytes = 192 * 1024 } = {}) {
  if (!Array.isArray(workspaceFiles) || !Array.isArray(suggestedInspectPaths) ||
      !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 8 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < maxFileBytes) {
    return Object.freeze({ status: 'not_run', reason: 'REPAIR_SOURCE_SELECTION_INPUT_INVALID',
      inspectPaths: Object.freeze([]), writablePaths: Object.freeze([]) });
  }
  const byPath = new Map(workspaceFiles
    .filter(file => file && isRepairModelSourcePath(file.path) &&
      typeof file.content === 'string' && /^[a-f0-9]{64}$/.test(file.sha256 ?? ''))
    .map(file => [file.path, file]));
  const hinted = [...new Set(suggestedInspectPaths)]
    .filter(path => typeof path === 'string' && byPath.has(path));
  const sourcePriority = path => /\.(?:mjs|cjs|js|mts|cts|ts|tsx|jsx)$/i.test(path) ? 0
    : /\.(?:vue|svelte|astro)$/i.test(path) ? 1
      : /\.(?:html|css|scss|sass|less)$/i.test(path) ? 2 : 3;
  const fallback = [...byPath.keys()].sort((a, b) =>
    sourcePriority(a) - sourcePriority(b) || a.localeCompare(b));
  const ordered = [...hinted, ...fallback.filter(path => !hinted.includes(path))];
  const inspectPaths = [];
  let totalBytes = 0;
  for (const path of ordered) {
    const bytes = new TextEncoder().encode(byPath.get(path).content).byteLength;
    if (bytes > maxFileBytes || totalBytes + bytes > maxTotalBytes) continue;
    inspectPaths.push(path);
    totalBytes += bytes;
    if (inspectPaths.length >= maxFiles) break;
  }
  const paths = Object.freeze(inspectPaths);
  return Object.freeze({
    status: paths.length ? 'ready' : 'not_run',
    reason: paths.length ? null : 'NO_SAFE_PROJECT_SOURCE_PATHS_WITHIN_MODEL_BUDGET',
    inspectPaths: paths,
    writablePaths: paths
  });
}

/** Browser-observed failures need a fresh observation of the exact candidate artifact. */
export function hasReproducibleBrowserRepairDiagnostics(diagnostics) {
  return Array.isArray(diagnostics) && diagnostics.some(item =>
    (item?.source === 'browser' || item?.source === 'responsive' || item?.source === 'accessibility') &&
    item?.status === 'failed'
  );
}
