import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArenaAdapter } from '../src/reality/arena-adapter.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(root, 'src');
const forbiddenPackages = /^(?:playwright|@playwright\/|three|@react-three\/|rapier|@dimforge\/)/i;
const forbiddenPaths = /(?:^|\/)src\/(?:adapters|products)\//i;
const forbiddenAliases = new RegExp('^(?:@/|~/|#/)?(?:src/)?(?:adapters|products)(?:/|$)', 'i');
const normalizePath = value => value.split(String.fromCharCode(92)).join('/');

async function sourceFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await sourceFiles(path));
    else if (entry.isFile() && ['.mjs', '.js', '.cjs'].includes(extname(entry.name))) found.push(path);
  }
  return found.sort();
}

function importSpecifiers(source, file) {
  const matches = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?(['"])([^'"]+)\1/g,
    /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) matches.push({ specifier: match[2], index: match.index });
  }
  const dynamicCalls = [...source.matchAll(/\bimport\s*\(/g)];
  const literalIndexes = new Set(matches.map(item => item.index));
  const nonLiteral = dynamicCalls.filter(item => !matches.some(match => Math.abs(match.index - item.index) < 16));
  return { matches, nonLiteral, file };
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

test('Core and Reality dependency graph cannot pull in product adapters or engine-specific runtimes', async () => {
  assert.equal(forbiddenAliases.test(normalizePath('src\\products\\private-adapter.mjs')), true);
  assert.equal(forbiddenAliases.test(normalizePath('@/adapters/browser.mjs')), true);
  assert.equal(forbiddenAliases.test(normalizePath('src\\core\\safe.mjs')), false);
  const roots = [
    ...await sourceFiles(join(sourceRoot, 'core')),
    ...await sourceFiles(join(sourceRoot, 'reality'))
  ];
  const visited = new Set();
  const violations = [];
  const queue = [...roots];

  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = await readFile(file, 'utf8');
    const parsed = importSpecifiers(source, file);
    if (parsed.nonLiteral.length) {
      const rel = normalizePath(relative(root, file));
      // The Bubblewrap executor intentionally imports a candidate module and a
      // data-URL evaluator inside its isolated child process. Keep this narrow,
      // explicit exception instead of banning the sandbox's execution boundary.
      const isolatedCandidateLoader = rel === 'src/repair/bubblewrap-executor.mjs' &&
        parsed.nonLiteral.length === 2 &&
        source.includes('pathToFileURL(candidatePath).href') &&
        source.includes('data:text/javascript;base64,');
      if (!isolatedCandidateLoader) {
        violations.push(rel + ': non-literal dynamic import');
      }
    }
    for (const { specifier } of parsed.matches) {
      const normalizedSpecifier = normalizePath(specifier);
      if (forbiddenPackages.test(specifier) || forbiddenAliases.test(normalizedSpecifier) || forbiddenPaths.test(normalizedSpecifier)) {
        violations.push(normalizePath(relative(root, file)) + ' -> ' + normalizedSpecifier);
        continue;
      }
      const dependency = await resolveRelativeImport(file, specifier);
      if (dependency) {
        if (forbiddenPaths.test(normalizePath(relative(root, dependency)))) {
          violations.push(relative(root, file) + ' -> ' + relative(root, dependency));
        } else {
          queue.push(dependency);
        }
      }
    }
  }

  assert.deepEqual(violations, [], 'Core/Reality must remain independent of product adapters and engine runtimes');
});

function assertNoAdapterVerdicts(value, path = '$') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAdapterVerdicts(item, path + '[' + index + ']'));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!['verdict', 'approved', 'policy', 'policyDecision', 'passed'].includes(key),
      'Adapter output must not issue Core authority: ' + path + '.' + key);
    assertNoAdapterVerdicts(child, path + '.' + key);
  }
}

test('arena adapter operations emit observations and measurements, never Core verdicts or policy', () => {
  const adapter = createArenaAdapter();
  const world = adapter.createWorld({ seed: 31 });
  const snapshot = adapter.snapshot(world);
  const restored = adapter.restore(snapshot);
  const next = adapter.act(restored, { type: 'wait' });
  const replay = adapter.runScenario({ initialState: next, actions: [{ type: 'wait' }] });
  const outputs = [
    world,
    snapshot,
    restored,
    next,
    replay,
    adapter.observe(replay.finalState),
    adapter.measure(replay)
  ];
  for (const output of outputs) assertNoAdapterVerdicts(output);
});
