#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { classifyVerificationScope, githubOutputLines } from './verification-scope.mjs';

function arg(name) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 ? process.argv[index + 1] : '';
}

function changedFiles(base, head) {
  if (!base || /^0+$/.test(base) || !head) return { unknownDiff: true, files: [] };
  try {
    const output = execFileSync('git', ['diff', '--name-only', base, head], { encoding: 'utf8' });
    return {
      unknownDiff: false,
      files: output.split('\n').map(file => file.trim()).filter(Boolean)
    };
  } catch {
    return { unknownDiff: true, files: [] };
  }
}

export function classifyFromGit({ base, head } = {}) {
  const diff = changedFiles(base, head);
  return classifyVerificationScope(diff.files, { unknownDiff: diff.unknownDiff });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const scope = classifyFromGit({
    base: arg('base') || process.env.NYANINJA_VERIFY_BASE || '',
    head: arg('head') || process.env.NYANINJA_VERIFY_HEAD || 'HEAD'
  });
  if (process.argv.includes('--github-output')) {
    const destination = process.env.GITHUB_OUTPUT;
    const lines = githubOutputLines(scope).join('\n') + '\n';
    if (destination) appendFileSync(destination, lines);
    else process.stdout.write(lines);
  } else {
    process.stdout.write(JSON.stringify(scope, null, 2) + '\n');
  }
}
