import { createHash } from 'node:crypto';
import { posix as path } from 'node:path';
import { normalizeProjectPath, isSensitiveProjectPath } from '../policy/write-scope.mjs';

export const PROJECT_SOURCE_MAP_SCHEMA = 'nyaninja/project-source-map/v1';
const MAX_FILES = 1200;
const MAX_INVENTORY = 5000;
const MAX_INSPECTED_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_IMPORTS = 10000;
const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts']);
const GENERATED = /(^|\/)(?:node_modules|\.git|dist|build|coverage|\.next|\.turbo|\.cache|vendor)(?:\/|$)/i;
const BUILTINS = new Set(['assert', 'assert/strict', 'buffer', 'crypto', 'events', 'fs', 'fs/promises', 'http', 'https', 'module', 'os', 'path', 'path/posix', 'path/win32', 'process', 'stream', 'stream/promises', 'timers', 'url', 'util', 'zlib']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const safePath = value => {
  try {
    const normalized = normalizeProjectPath(value);
    return normalized === value && !isSensitiveProjectPath(normalized) && !GENERATED.test(normalized);
  } catch { return false; }
};
const extension = value => {
  const name = value.split('/').at(-1);
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index).toLowerCase() : '';
};
const parseCandidates = source => {
  const patterns = [
    { kind: 'static_import', regex: /\bimport\s+(?!\s*\()(?:(?:[\s\S]*?)\s+from\s*)?(['"])([^'"\n]+)\1/g },
    { kind: 're_export', regex: /\bexport\s+(?:\*|\{[^}]*\})\s+from\s*(['"])([^'"\n]+)\1/g },
    { kind: 'dynamic_import', regex: /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g },
    { kind: 'require', regex: /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g }
  ];
  const found = [];
  for (const { kind, regex } of patterns) {
    for (const match of source.matchAll(regex)) {
      found.push({ kind, specifier: match[2], offset: match.index });
    }
  }
  found.sort((a, b) => a.offset - b.offset || a.kind.localeCompare(b.kind) || a.specifier.localeCompare(b.specifier));
  let cursor = 0, line = 1;
  for (const item of found) {
    line += source.slice(cursor, item.offset).split('\\n').length - 1;
    item.line = line;
    cursor = item.offset;
    delete item.offset;
  }
  return found;
};
const parseExports = source => {
  const names = new Set();
  for (const match of source.matchAll(/\bexport\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
  for (const match of source.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
    for (const item of match[1].split(',')) {
      const name = item.trim().split(/\s+as\s+/).at(-1)?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  if (/\bexport\s+default\b/.test(source)) names.add('default');
  return [...names].sort().slice(0, 80);
};
const resolveRelative = (from, specifier, knownPaths) => {
  const base = path.normalize(path.join(path.dirname(from), specifier));
  const candidates = [base];
  if (!extension(base)) {
    for (const ext of SOURCE_EXTENSIONS) candidates.push(base + ext);
    for (const ext of SOURCE_EXTENSIONS) candidates.push(path.join(base, 'index' + ext));
  }
  const matches = [...new Set(candidates.filter(candidate => knownPaths.has(candidate)))].sort();
  return matches.length === 1 ? { target: matches[0] } :
    matches.length > 1 ? { ambiguous: matches } : null;
};
const stronglyConnected = (nodes, edges) => {
  const adjacency = new Map(nodes.map(node => [node, []]));
  for (const edge of edges) adjacency.get(edge.from)?.push(edge.to);
  let index = 0;
  const stack = [], onStack = new Set(), indices = new Map(), low = new Map(), components = [];
  const visit = node => {
    indices.set(node, index); low.set(node, index); index++;
    stack.push(node); onStack.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (!indices.has(next)) { visit(next); low.set(node, Math.min(low.get(node), low.get(next))); }
      else if (onStack.has(next)) low.set(node, Math.min(low.get(node), indices.get(next)));
    }
    if (low.get(node) === indices.get(node)) {
      const component = [];
      let current;
      do { current = stack.pop(); onStack.delete(current); component.push(current); } while (current !== node);
      if (component.length > 1 || (adjacency.get(node) ?? []).includes(node)) components.push(component.sort());
    }
  };
  for (const node of nodes) if (!indices.has(node)) visit(node);
  return components.sort((a, b) => a[0].localeCompare(b[0]));
};

/**
 * Build a bounded, deterministic static module map from a workspace inventory.
 * Edges are lexical import candidates, not proof of runtime execution.
 */
export async function inspectProjectSourceMap({ files = [], readFile, maxFiles = MAX_FILES,
  maxBytes = MAX_INSPECTED_BYTES } = {}) {
  if (!Array.isArray(files) || files.length > MAX_INVENTORY || typeof readFile !== 'function' ||
      !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > MAX_FILES ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_INSPECTED_BYTES) {
    throw new Error('PROJECT_SOURCE_MAP_INPUT_INVALID');
  }
  const sourceCandidates = files.filter(file => file && safePath(file.path) &&
    SOURCE_EXTENSIONS.has(extension(file.path)));
  const invalidInventoryEntries = sourceCandidates
    .filter(file => !Number.isSafeInteger(file.size) || file.size < 0 ||
      !/^[a-f0-9]{64}$/.test(file.sha256 ?? ''))
    .map(file => file.path).sort();
  const oversizedSourceFiles = sourceCandidates
    .filter(file => Number.isSafeInteger(file.size) && file.size > MAX_FILE_BYTES)
    .map(file => file.path).sort();
  const inventory = sourceCandidates.filter(file =>
    Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= MAX_FILE_BYTES &&
    /^[a-f0-9]{64}$/.test(file.sha256 ?? ''))
    .map(file => ({ path: file.path, size: file.size, sha256: file.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const truncatedByFileCount = inventory.length > maxFiles;
  const selected = inventory.slice(0, maxFiles);
  const knownPaths = new Set(files.filter(file => file && safePath(file.path)).map(file => file.path));
  const sourceCandidatePaths = new Set(sourceCandidates.map(file => file.path));
  const modules = [], readFailures = [], integrityFailures = [];
  let inspectedBytes = 0, truncatedByByteCount = false, importCandidatesSeen = 0, importCandidatesReturned = 0, importCandidatesOmitted = 0;
  for (const file of selected) {
    if (inspectedBytes >= maxBytes || inspectedBytes + file.size > maxBytes) {
      truncatedByByteCount = true;
      continue;
    }
    let offset = 0, source = '', readDigest = null, failed = false;
    try {
      while (offset <= file.size) {
        const result = await readFile({ path: file.path, offset, maxChars: Math.min(24000, file.size - offset + 1) });
        if (typeof result?.content !== 'string') { failed = true; break; }
        if (result.sha256 && readDigest && result.sha256 !== readDigest) { failed = true; break; }
        readDigest = result.sha256 ?? readDigest;
        source += result.content;
        if (result.nextOffset == null) break;
        if (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset ||
            result.nextOffset > file.size || result.content.length === 0) { failed = true; break; }
        offset = result.nextOffset;
      }
    } catch { failed = true; }
    if (failed) { readFailures.push(file.path); continue; }
    const bytes = new TextEncoder().encode(source);
    if (bytes.byteLength !== file.size || bytes.byteLength > MAX_FILE_BYTES ||
        (readDigest && readDigest !== file.sha256) || sha256(bytes) !== file.sha256) {
      integrityFailures.push(file.path);
      continue;
    }
    inspectedBytes += bytes.byteLength;
    const candidates = parseCandidates(source);
    importCandidatesSeen += candidates.length;
    const remaining = Math.max(0, MAX_IMPORTS - importCandidatesReturned);
    const imports = candidates.slice(0, remaining);
    importCandidatesReturned += imports.length;
    importCandidatesOmitted += candidates.length - imports.length;
    modules.push({
      path: file.path, size: file.size, sha256: file.sha256,
      exports: parseExports(source), imports
    });
  }
  const modulePaths = new Set(modules.map(item => item.path));
  const edges = [], unresolved = [], notInspected = [], nonSource = [], ambiguous = [], external = [], aliases = [];
  for (const module of modules) {
    for (const item of module.imports) {
      const candidate = { from: module.path, specifier: item.specifier, kind: item.kind, line: item.line };
      if (item.specifier.startsWith('./') || item.specifier.startsWith('../')) {
        const resolved = resolveRelative(module.path, item.specifier, knownPaths);
        if (resolved?.ambiguous) ambiguous.push({ ...candidate, candidates: resolved.ambiguous, status: 'ambiguous_relative_import' });
        else if (resolved?.target && modulePaths.has(resolved.target)) edges.push({ ...candidate, to: resolved.target, evidence: 'lexical_import_candidate' });
        else if (resolved?.target && sourceCandidatePaths.has(resolved.target)) notInspected.push({ ...candidate, target: resolved.target, status: 'target_not_inspected' });
        else if (resolved?.target) nonSource.push({ ...candidate, target: resolved.target, status: 'non_source_workspace_target' });
        else unresolved.push({ ...candidate, status: 'unresolved_relative_import' });
      } else if (item.specifier.startsWith('@/') || item.specifier.startsWith('~/') || item.specifier.startsWith('#')) {
        aliases.push({ ...candidate, status: 'alias_requires_project_configuration' });
      } else {
        external.push({ ...candidate, category: item.specifier.startsWith('node:') || BUILTINS.has(item.specifier) ? 'runtime_builtin' : 'external_or_alias' });
      }
    }
  }
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line || a.to.localeCompare(b.to));
  unresolved.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
  external.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
  aliases.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
  const inbound = new Map(modules.map(item => [item.path, 0]));
  for (const edge of edges) inbound.set(edge.to, (inbound.get(edge.to) ?? 0) + 1);
  const body = {
    schema: PROJECT_SOURCE_MAP_SCHEMA,
    status: integrityFailures.length || invalidInventoryEntries.length ? 'incomplete' :
      truncatedByFileCount || truncatedByByteCount || readFailures.length || oversizedSourceFiles.length || importCandidatesOmitted ? 'partial' :
      modules.length ? 'inspected' : 'unknown',
    coverage: {
      inventorySource: 'workspace_file_inventory',
      sourceFilesSeen: sourceCandidates.length,
      sourceFilesEligible: inventory.length,
      sourceFilesSelected: selected.length,
      oversizedSourceFileCount: oversizedSourceFiles.length,
      invalidInventoryEntryCount: invalidInventoryEntries.length,
      modulesInspected: modules.length,
      sourceBytesInspected: inspectedBytes,
      importCandidatesSeen, importCandidatesReturned,
      importCandidatesOmitted, importCandidateLimit: MAX_IMPORTS,
      truncatedByFileCount, truncatedByByteCount,
      moduleLimit: MAX_FILES
    },
    modules: modules.map(({ path, size, sha256: digest, exports }) =>
      ({ path, size, sha256: digest, exports })),
    edges: edges.filter(edge => modulePaths.has(edge.from) && modulePaths.has(edge.to)),
    unresolvedRelativeImports: unresolved,
    uninspectedRelativeImports: notInspected,
    nonSourceRelativeImports: nonSource,
    ambiguousRelativeImports: ambiguous,
    aliasImports: aliases,
    externalImports: external,
    entrypointCandidates: modules.filter(item => inbound.get(item.path) === 0)
      .map(item => ({ path: item.path, evidence: 'no_inbound_static_relative_import_found' })).slice(0, 100),
    cycles: stronglyConnected([...modulePaths], edges),
    readFailures, integrityFailures, oversizedSourceFiles, invalidInventoryEntries,
    evidenceSemantics: {
      moduleIdentity: 'workspace_inventory_sha256_verified',
      edgeMeaning: 'lexical_static_import_candidate',
      runtimeExecution: 'not_observed',
      callGraph: 'not_inferred',
      authorization: 'not_granted'
    },
    limitations: [
      'Static lexical discovery is not an AST parser; comments, strings, conditional imports and uncommon syntax can affect results.',
      'Only unambiguous relative imports are resolved. Package exports, tsconfig aliases, bundler aliases and virtual modules require configuration-aware resolution.',
      'An import edge does not prove that the imported module executes in a particular runtime path.',
      'Entrypoint candidates only mean no inbound relative import was found in the inspected subset.',
      'Function call graphs, data-flow graphs and runtime event flows are not inferred.'
    ]
  };
  return Object.freeze({ ...body, digest: sha256(JSON.stringify(body)) });
}
