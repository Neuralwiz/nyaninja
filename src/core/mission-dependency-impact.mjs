import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { canonicalJson } from './journal.mjs';

export const MISSION_DEPENDENCY_IMPACT_SCHEMA = 'nyaninja/mission-dependency-impact/v1';
const CODE_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'];
const SKIP_PARTS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function safePath(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || value.includes('\\')) throw new Error('MISSION_IMPACT_PATH_INVALID');
  const normalized = posix.normalize(value);
  if (normalized !== value || normalized.startsWith('/') || normalized === '.' ||
      normalized.split('/').some(part => !part || part === '..' || SKIP_PARTS.has(part))) {
    throw new Error('MISSION_IMPACT_PATH_INVALID');
  }
  return normalized;
}

function resolveRelative(from, specifier, files) {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  if (base === '..' || base.startsWith('../') || base.startsWith('/')) return null;
  const candidates = [base, ...CODE_EXTENSIONS.map(ext => base + ext),
    ...CODE_EXTENSIONS.map(ext => posix.join(base, 'index' + ext))];
  return candidates.find(candidate => files.has(candidate)) ?? null;
}

function stripJsNoise(content) {
  let output = '';
  let index = 0;
  while (index < content.length) {
    const current = content[index];
    const next = content[index + 1];
    if (current === '/' && next === '/') {
      while (index < content.length && content[index] !== '\n') index += 1;
      continue;
    }
    if (current === '/' && next === '*') {
      index += 2;
      while (index < content.length && !(content[index] === '*' && content[index + 1] === '/')) index += 1;
      index += 2;
      output += ' ';
      continue;
    }
    if (current === '"' || current === "'" || current === '`') {
      const quote = current;
      output += quote;
      index += 1;
      while (index < content.length) {
        if (content[index] === '\\') {
          output += content[index] + (content[index + 1] ?? '');
          index += 2;
          continue;
        }
        output += content[index];
        if (content[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    output += current;
    index += 1;
  }
  return output;
}

function packageImports(files) {
  const raw = files.get('package.json');
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.imports && typeof parsed.imports === 'object' ? parsed.imports : {};
  } catch {
    return {};
  }
}

function resolveSpecifier(from, specifier, files, aliases) {
  if (specifier.startsWith('.')) return resolveRelative(from, specifier, files);
  if (specifier.startsWith('#') && typeof aliases[specifier] === 'string') {
    const mapped = aliases[specifier].replace(/^\.\//, '');
    return files.has(mapped) ? mapped : resolveRelative('package.json', './' + mapped, files);
  }
  return null;
}

function graphFor(files) {
  const imports = new Map(), importedBy = new Map(), unresolvedImports = [];
  const aliases = packageImports(files);
  for (const [file, content] of files) {
    if (file === 'package.json' || file.endsWith('.json') || file.endsWith('.lock')) {
      imports.set(file, imports.get(file) ?? new Set());
    }
    if (!CODE_EXTENSIONS.includes(posix.extname(file).toLowerCase())) continue;
    imports.set(file, new Set());
    importedBy.set(file, importedBy.get(file) ?? new Set());
    const source = stripJsNoise(content);
    const pattern = /(?:\bimport\s+(?:[\s\S]*?\s+from\s*)?|\bexport\s+[\s\S]*?\s+from\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)["']([^"']+)["']/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1];
      const target = resolveSpecifier(file, specifier, files, aliases);
      if (!target) {
        unresolvedImports.push({ from: file, specifier });
        continue;
      }
      imports.get(file).add(target);
      if (!importedBy.has(target)) importedBy.set(target, new Set());
      importedBy.get(target).add(file);
    }
  }
  return { imports, importedBy, unresolvedImports };
}

export function buildMissionDependencyGraph(files = []) {
  if (!Array.isArray(files) || files.length > 20000) throw new Error('MISSION_IMPACT_FILES_INVALID');
  const map = new Map();
  for (const file of files) {
    if (!isRecord(file) || typeof file.content !== 'string') throw new Error('MISSION_IMPACT_FILE_INVALID');
    const path = safePath(file.path);
    if (map.has(path)) throw new Error('MISSION_IMPACT_DUPLICATE_PATH');
    map.set(path, file.content);
  }
  const graph = graphFor(map);
  const body = {
    schema: MISSION_DEPENDENCY_IMPACT_SCHEMA,
    files: [...map.keys()].sort(),
    imports: [...graph.imports.entries()].map(([from, targets]) => [from, [...targets].sort()]).sort(([a], [b]) => a.localeCompare(b)),
    unresolvedImports: graph.unresolvedImports.sort((a, b) => (a.from + a.specifier).localeCompare(b.from + b.specifier))
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

export function analyzeMissionDependencyImpact({ files = [], edits = [] } = {}) {
  const base = new Map();
  for (const file of files) {
    if (!isRecord(file) || typeof file.content !== 'string') throw new Error('MISSION_IMPACT_FILE_INVALID');
    const path = safePath(file.path);
    if (base.has(path)) throw new Error('MISSION_IMPACT_DUPLICATE_PATH');
    base.set(path, file.content);
  }
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > 24) throw new Error('MISSION_IMPACT_EDITS_INVALID');
  const beforeGraph = graphFor(base);
  const changedPaths = [];
  for (const edit of edits) {
    if (!isRecord(edit) || !['create', 'replace', 'delete'].includes(edit.op)) throw new Error('MISSION_IMPACT_EDIT_INVALID');
    const path = safePath(edit.path), exists = base.has(path);
    if ((edit.op === 'create' && exists) || (edit.op !== 'create' && !exists)) throw new Error('MISSION_IMPACT_EDIT_BASE_MISMATCH');
    if (edit.op === 'delete') base.delete(path);
    else {
      if (typeof edit.content !== 'string') throw new Error('MISSION_IMPACT_EDIT_CONTENT_INVALID');
      base.set(path, edit.content);
    }
    changedPaths.push(path);
  }
  if (new Set(changedPaths).size !== changedPaths.length) throw new Error('MISSION_IMPACT_DUPLICATE_EDIT');
  const graph = graphFor(base), direct = new Set(), transitive = new Set();
  const dependentsOf = target => new Set([...(beforeGraph.importedBy.get(target) ?? []), ...(graph.importedBy.get(target) ?? [])]);
  for (const target of changedPaths) for (const dependent of dependentsOf(target)) {
    direct.add(dependent); transitive.add(dependent);
  }
  const queue = [...direct];
  while (queue.length) {
    const current = queue.shift();
    for (const dependent of dependentsOf(current)) {
      if (!transitive.has(dependent) && !changedPaths.includes(dependent)) {
        transitive.add(dependent); queue.push(dependent);
      }
    }
  }
  const affected = [...transitive].sort();
  const affectedTests = [...new Set([...changedPaths, ...affected])]
    .filter(path => /(?:^|\/)(?:test|tests)\/|\.test\.[cm]?[jt]sx?$/i.test(path)).sort();
  const unresolvedImports = graph.unresolvedImports.filter(item =>
    changedPaths.includes(item.from) || transitive.has(item.from));
  const body = {
    schema: MISSION_DEPENDENCY_IMPACT_SCHEMA,
    changedPaths: [...changedPaths].sort(),
    directDependents: [...direct].sort(),
    transitiveDependents: affected,
    affectedTests,
    unresolvedImports,
    blastRadius: affected.length
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}
