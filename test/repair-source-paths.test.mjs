import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hasReproducibleBrowserRepairDiagnostics, isRepairModelSourcePath, selectRepairInspectPaths } from '../src/repair/source-paths.mjs';

const file = (path, content = 'export const value = 1;') => ({
  path, content, sha256: createHash('sha256').update(content).digest('hex')
});

test('repair source scope includes TypeScript, components and browser presentation files', () => {
  for (const path of ['src/app.ts', 'src/view.tsx', 'src/widget.jsx', 'src/server.mts',
    'src/page.vue', 'src/card.svelte', 'src/site.astro', 'src/theme.scss',
    'src/theme.css', 'public/index.html', 'src/content.json', 'public/icon.svg']) {
    assert.equal(isRepairModelSourcePath(path), true, path);
  }
});

test('repair source scope excludes tests, generated files, hidden paths and execution-sensitive config', () => {
  for (const path of ['test/app.test.ts', 'src/app.spec.tsx', 'e2e/login.ts',
    'node_modules/pkg/index.js', 'dist/app.js', '.github/workflows/ci.yml',
    '.env', 'package.json', 'package-lock.json', 'pnpm-lock.yaml',
    'wrangler.toml', 'packages/web/package.json', 'apps/api/pnpm-lock.yaml', '../outside.ts', '/absolute.ts', 'src\\outside.ts',
    'src/readme.md', 'src/secret.pem']) {
    assert.equal(isRepairModelSourcePath(path), false, path);
  }
});

test('diagnostic paths take precedence and fallback covers styles and markup within strict budgets', () => {
  const files = [
    file('src/z.css', 'body { color: red; }'),
    file('src/app.tsx', 'export const App = () => null;'),
    file('src/index.html', '<main>App</main>'),
    file('test/app.test.ts', 'test'),
    file('package.json', '{}'),
    file('node_modules/pkg/index.js', 'ignored')
  ];
  const selected = selectRepairInspectPaths({
    workspaceFiles: files,
    suggestedInspectPaths: ['src/z.css', 'test/app.test.ts', '../invalid.ts']
  });
  assert.equal(selected.status, 'ready');
  assert.equal(selected.inspectPaths[0], 'src/z.css');
  assert.ok(selected.inspectPaths.includes('src/app.tsx'));
  assert.ok(selected.inspectPaths.includes('src/index.html'));
  assert.deepEqual(selected.writablePaths, selected.inspectPaths);
  assert.equal(selected.inspectPaths.some(path => path.startsWith('test/')), false);
});

test('repair source selection respects per-file, total-byte and count limits', () => {
  const files = [
    file('src/large.ts', 'x'.repeat(80)),
    file('src/a.ts', 'a'.repeat(40)),
    file('src/b.tsx', 'b'.repeat(40)),
    file('src/c.css', 'c'.repeat(40))
  ];
  const selected = selectRepairInspectPaths({
    workspaceFiles: files, maxFileBytes: 64, maxTotalBytes: 80, maxFiles: 2
  });
  assert.deepEqual(selected.inspectPaths, ['src/a.ts', 'src/b.tsx']);
  const none = selectRepairInspectPaths({ workspaceFiles: [file('package.json', '{}')] });
  assert.equal(none.status, 'not_run');
  assert.equal(none.reason, 'NO_SAFE_PROJECT_SOURCE_PATHS_WITHIN_MODEL_BUDGET');
});

test('browser, responsive and accessibility failures require a fresh candidate observation', () => {
  assert.equal(hasReproducibleBrowserRepairDiagnostics([
    { source: 'responsive', status: 'failed' }
  ]), true);
  assert.equal(hasReproducibleBrowserRepairDiagnostics([
    { source: 'accessibility', status: 'failed' }
  ]), true);
  assert.equal(hasReproducibleBrowserRepairDiagnostics([
    { source: 'browser', status: 'failed' }
  ]), true);
  assert.equal(hasReproducibleBrowserRepairDiagnostics([
    { source: 'responsive', status: 'unknown' },
    { source: 'exploration_advisory', status: 'measured' }
  ]), false);
});


test('repair source ranking follows diagnostic identifiers and includes import neighbors before arbitrary fallback', () => {
  const files = [
    file('src/a-generic.mjs', 'export function formatDate(value) { return String(value); }'),
    file('src/player-state.mjs', 'export function resetPlayer(player) { player.x = 0; player.y = 0; }'),
    file('src/z-game-loop.mjs', "import { resetPlayer } from './player-state.mjs'; export function resetNow(player) { resetPlayer(player); }"),
    file('src/ui-controller.mjs', "import './z-game-loop.mjs'; export function bindButton(node) { node.addEventListener('click', start); }"),
    file('src/zz-unrelated.mjs', 'export function parseCsv(value) { return value.split(","); }')
  ];
  const selected = selectRepairInspectPaths({
    workspaceFiles: files,
    goal: 'Fix the player reset behavior without changing unrelated gameplay.',
    diagnostics: [{ source: 'browser', status: 'failed', pageErrors: ['resetNow leaves player.x stale after restart'] }],
    maxFiles: 3
  });
  assert.equal(selected.status, 'ready');
  assert.ok(selected.inspectPaths.includes('src/player-state.mjs'));
  assert.ok(selected.inspectPaths.includes('src/z-game-loop.mjs'));
  assert.ok(selected.inspectPaths.includes('src/ui-controller.mjs'));
  assert.equal(selected.inspectPaths.includes('src/a-generic.mjs'), false);
  assert.ok(selected.selectionReasons.some(item => item.reason === 'signal_relevance'));
  assert.ok(selected.selectionReasons.some(item => item.path === 'src/ui-controller.mjs' && item.reason === 'import_neighbor'));
});
