import test from 'node:test';
import assert from 'node:assert/strict';
import { isProjectWorkspacePath } from '../src/policy/project-workspace-paths.mjs';

test('project snapshots retain package manifests but keep dependency lockfiles protected', () => {
  assert.equal(isProjectWorkspacePath('package.json'), true);
  for (const path of [
    'package-lock.json', 'npm-shrinkwrap.json',
    'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'
  ]) assert.equal(isProjectWorkspacePath(path), false, path);
});
