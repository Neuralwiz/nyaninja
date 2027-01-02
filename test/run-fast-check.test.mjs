import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runFastCheck } from '../scripts/run-fast-check.mjs';

test('revision fast check refuses a mismatched HEAD or untracked worktree', t => {
  const root = mkdtempSync(join(tmpdir(), 'nn-fast-check-'));
  const cwd = process.cwd();
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  process.chdir(root);
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@invalid');
  writeFileSync('README.md', 'first\n'); git('add', '.'); git('commit', '-qm', 'first');
  const base = git('rev-parse', 'HEAD');
  writeFileSync('README.md', 'second\n'); git('commit', '-qam', 'second');
  const head = git('rev-parse', 'HEAD');
  assert.equal(runFastCheck({ base, head }).status, 'passed');
  assert.equal(runFastCheck({ base, head: base }).status, 'failed');
  writeFileSync('unexpected.mjs', 'throw new Error();\n');
  assert.equal(runFastCheck({ base, head }).status, 'failed');
});
