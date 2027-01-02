#!/usr/bin/env node
/**
 * Seconds-scale feedback after a patch: diff hygiene, syntax and tests bound
 * to the changed files. This is not the merge or production gate.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { classifyVerificationScope, targetedTestsForFiles } from './verification-scope.mjs';

function arg(name) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 ? process.argv[index + 1] : '';
}

function changedFiles(base, head) {
  if (!base) {
    try {
      const output = execFileSync('git', ['diff', '--name-only', 'HEAD'], { encoding: 'utf8' });
      const unstaged = output.split('\n').map(file => file.trim()).filter(Boolean);
      const staged = execFileSync('git', ['diff', '--name-only', '--cached'], { encoding: 'utf8' })
        .split('\n').map(file => file.trim()).filter(Boolean);
      const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
      return [...new Set([...unstaged, ...staged, ...untracked])];
    } catch (error) {
      throw new Error('FAST_CHECK_DIFF_UNAVAILABLE', { cause: error });
    }
  }
  const output = execFileSync('git', ['diff', '--name-only', base, head || 'HEAD'], { encoding: 'utf8' });
  return output.split('\n').map(file => file.trim()).filter(Boolean);
}

export function runFastCheck({ base = '', head = 'HEAD', files = null } = {}) {
  const started = Date.now();
  if (base) {
    try {
      const resolve = ref => execFileSync('git', ['rev-parse', '--verify', ref + '^{commit}'], { encoding: 'utf8' }).trim();
      const expected = resolve(head || 'HEAD');
      const actual = resolve('HEAD');
      const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
      if (expected !== actual || dirty || files !== null) throw new Error('FAST_CHECK_REVISION_MISMATCH_OR_DIRTY');
    } catch (error) {
      return { schema: 'nyaninja/fast-check/v1', status: 'failed', durationMs: Date.now() - started, changedFiles: [], steps: [{ name: 'revision-binding', status: 'failed' }], output: error.message };
    }
  }
  const changed = files ?? changedFiles(base, head);
  const scope = classifyVerificationScope(changed);
  const steps = [];

  const diff = spawnSync('git', ['diff', '--check', ...(base ? [base, head || 'HEAD'] : ['HEAD'])], { encoding: 'utf8' });
  steps.push({ name: 'diff-check', status: diff.status === 0 ? 'passed' : 'failed' });
  if (diff.status !== 0) {
    return { schema: 'nyaninja/fast-check/v1', status: 'failed', durationMs: Date.now() - started, changedFiles: changed, steps, output: (diff.stdout || '') + (diff.stderr || '') };
  }

  if (scope.documentationOnly) {
    steps.push({ name: 'syntax', status: 'skipped' }, { name: 'targeted-tests', status: 'skipped' });
    return { schema: 'nyaninja/fast-check/v1', status: 'passed', durationMs: Date.now() - started, changedFiles: changed, steps };
  }

  const syntax = spawnSync(process.execPath, ['--experimental-vm-modules', 'scripts/check-syntax.mjs'], { encoding: 'utf8' });
  steps.push({ name: 'syntax', status: syntax.status === 0 ? 'passed' : 'failed' });
  if (syntax.status !== 0) {
    return { schema: 'nyaninja/fast-check/v1', status: 'failed', durationMs: Date.now() - started, changedFiles: changed, steps, output: syntax.stderr || syntax.stdout };
  }

  const tests = targetedTestsForFiles(changed);
  if (!tests.length) {
    steps.push({ name: 'targeted-tests', status: 'not_run', reason: 'no_bound_test_file' });
  } else {
    const run = spawnSync(process.execPath, ['--test', '--test-force-exit', ...tests], { encoding: 'utf8' });
    steps.push({ name: 'targeted-tests', status: run.status === 0 ? 'passed' : 'failed', tests });
    if (run.status !== 0) {
      return { schema: 'nyaninja/fast-check/v1', status: 'failed', durationMs: Date.now() - started, changedFiles: changed, steps, output: run.stdout || run.stderr };
    }
  }

  return { schema: 'nyaninja/fast-check/v1', status: 'passed', durationMs: Date.now() - started, changedFiles: changed, steps };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = runFastCheck({
    base: arg('base') || process.env.NYANINJA_VERIFY_BASE || '',
    head: arg('head') || process.env.NYANINJA_VERIFY_HEAD || 'HEAD'
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.status !== 'passed') process.exitCode = 1;
}
