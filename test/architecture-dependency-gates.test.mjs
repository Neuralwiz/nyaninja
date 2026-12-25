import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(root, 'src');

async function sourceFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await sourceFiles(path));
    else if (entry.isFile() && ['.mjs', '.js', '.cjs'].includes(extname(entry.name))) found.push(path);
  }
  return found.sort();
}

function importSpecifiers(source) {
  const matches = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?(['"])([^'"]+)\1/g,
    /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g
  ];
  // Template literals can contain fixture source that is not a live import.
  const live = source.replace(/`(?:\\.|[^`\\])*`/g, '``');
  for (const pattern of patterns) {
    for (const match of live.matchAll(pattern)) matches.push(match[2]);
  }
  return matches;
}

async function resolveRelativeImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, base + '.mjs', base + '.js', base + '.cjs', join(base, 'index.mjs'), join(base, 'index.js')];
  for (const candidate of candidates) {
    try { if ((await stat(candidate)).isFile()) return candidate; } catch {}
  }
  return null;
}

async function buildGraph() {
  const files = await sourceFiles(sourceRoot);
  const graph = new Map();
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const deps = [];
    for (const specifier of importSpecifiers(source)) {
      const resolved = await resolveRelativeImport(file, specifier);
      if (resolved) deps.push(resolved);
    }
    graph.set(file, deps);
  }
  return graph;
}

function findCycles(graph) {
  const cycles = [];
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  const visit = node => {
    if (visited.has(node)) return;
    if (visiting.has(node)) {
      const start = stack.indexOf(node);
      cycles.push(stack.slice(start).concat(node).map(file => relative(root, file)));
      return;
    }
    visiting.add(node);
    stack.push(node);
    for (const dep of graph.get(node) ?? []) visit(dep);
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };
  for (const file of graph.keys()) visit(file);
  return cycles;
}

test('source import graph has no circular module dependencies', async () => {
  const cycles = findCycles(await buildGraph());
  assert.deepEqual(cycles, []);
});

test('core and reality do not import runner adapters', async () => {
  const graph = await buildGraph();
  const violations = [];
  for (const [file, deps] of graph) {
    const rel = relative(root, file);
    if (!rel.startsWith('src/core/') && !rel.startsWith('src/reality/')) continue;
    for (const dep of deps) {
      const depRel = relative(root, dep);
      if (depRel.startsWith('src/runner/') || depRel.startsWith('src/adapters/')) {
        violations.push(rel + ' -> ' + depRel);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('chat runtime stays behind the worker API composition boundary', async () => {
  const api = await readFile(join(root, 'src/runner/worker-api.mjs'), 'utf8');
  const runtime = await readFile(join(root, 'src/runner/chat-runtime.mjs'), 'utf8');
  const preview = await readFile(join(root, 'src/runner/project-preview-http.mjs'), 'utf8');
  const owner = await readFile(join(root, 'src/runner/owner-project-http.mjs'), 'utf8');
  assert.match(api, /export \{ chatMessageIdempotencyKey, handleXaiChat, repairWouldRun \}/);
  assert.match(api, /if \(url\.pathname === '\/api\/chat'\) return await routeChat\(request, env\);/);
  assert.match(api, /return await handleProjectFinanceRoutes\(request, env, url, parts, projectId\);/);
  assert.doesNotMatch(api, /export async function runNyaNinjaChat/);
  assert.doesNotMatch(api, /registry\.register\(/);
  assert.doesNotMatch(api, /runProjectFinanceReview/);
  assert.match(runtime, /export async function runNyaNinjaChat/);
  assert.match(runtime, /createChatHttpHandler\(\{\s*runChat: runNyaNinjaChat,/);
  assert.doesNotMatch(runtime, /from '\.\/worker-api\.mjs'/);
  assert.doesNotMatch(preview, /from '\.\/worker-api\.mjs'/);
  assert.doesNotMatch(preview, /from '\.\/chat-runtime\.mjs'/);
  assert.doesNotMatch(owner, /from '\.\/worker-api\.mjs'/);
  assert.doesNotMatch(owner, /from '\.\/chat-runtime\.mjs'/);
  assert.match(owner, /export async function handleProjectFinanceRoutes/);
  assert.match(owner, /export async function handleProjectBotRoutes/);
  assert.match(owner, /export async function handleProjectWorkspaceReadRoutes/);
  assert.match(owner, /export async function handleProjectMemoryRoutes/);
});
