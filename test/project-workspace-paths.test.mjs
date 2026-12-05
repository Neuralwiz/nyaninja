import test from 'node:test';
import assert from 'node:assert/strict';
import { isProjectWorkspacePath, isUserProjectWorkspacePath } from '../src/policy/project-workspace-paths.mjs';

test('project snapshots retain package manifests but keep dependency lockfiles protected', () => {
  assert.equal(isProjectWorkspacePath('package.json'), true);
  for (const path of [
    'package-lock.json', 'npm-shrinkwrap.json',
    'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'
  ]) assert.equal(isProjectWorkspacePath(path), false, path);
});


test('user-owned browser-game files and test suites are writable without weakening repository protection', () => {
  for (const path of [
    'index.html', 'style.css', 'game.js', 'snake.js',
    'tests/snake.test.js', 'test/gameplay.test.mjs', '__tests__/game.test.js',
    'src/game.js', 'src/game.test.js', 'public/assets/food.svg'
  ]) assert.equal(isUserProjectWorkspacePath(path), true, path);
  for (const path of ['tests/app.test.ts', 'src/game.test.js']) {
    assert.equal(isProjectWorkspacePath(path), false, path);
  }
});

test('user project path policy still rejects traversal, hidden, secret and lockfile paths', () => {
  for (const path of [
    '../game.js', '.env', '.github/workflows/ci.yml', 'src/.env.local',
    'package-lock.json', 'tests/../../.env', 'C:\\\\temp\\\\game.js'
  ]) assert.equal(isUserProjectWorkspacePath(path), false, path);
});
