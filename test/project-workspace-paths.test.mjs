import test from 'node:test';
import assert from 'node:assert/strict';
import { isProjectWorkspacePath } from '../src/policy/project-workspace-paths.mjs';

test('project snapshots include non-secret package manager lockfiles for reproducible build planning', () => {
  for (const path of [
    'package.json', 'package-lock.json', 'npm-shrinkwrap.json',
    'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'
  ]) assert.equal(isProjectWorkspacePath(path), true, path);
});
