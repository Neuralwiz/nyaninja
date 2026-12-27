#!/usr/bin/env node
/**
 * Delivery receipt for one short-lived branch targeting main.
 * Classifies required checks, optionally waits for GitHub, and reports what
 * improved. It never merges, deploys or updates the default branch.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { classifyFromGit } from './classify-verification.mjs';

const args = new Set(process.argv.slice(2));
const wait = args.has('--wait');
const baseRef = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'origin/main';

const git = (...parts) => execFileSync('git', parts, { encoding: 'utf8' }).trim();
const fail = message => {
  console.error('deliver: REFUSED · ' + message);
  process.exit(1);
};

git('fetch', '--quiet', 'origin', 'main');
const head = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const base = git('rev-parse', baseRef);
if (branch === 'main' || branch === 'development') {
  fail('delivery runs on a short-lived work branch, not ' + branch);
}
const dirty = git('status', '--porcelain', '--untracked-files=no');
if (dirty) fail('worktree has uncommitted changes');

const scope = classifyFromGit({ base, head });
const receipt = {
  schema: 'nyaninja/delivery-receipt/v1',
  branch,
  baseRef,
  baseSha: base,
  headSha: head,
  changedFiles: scope.changedFiles,
  documentationOnly: scope.documentationOnly,
  requiredChecks: scope.requiredChecks,
  skippedChecks: scope.skippedChecks,
  localCommands: scope.localCommands,
  github: { status: 'not_run' },
  merge: 'owner_or_authorized_maintainer',
  deploy: 'not_run'
};

if (!scope.documentationOnly) {
  for (const command of scope.localCommands) {
    if (command.startsWith('npx ') || command.startsWith('Review ')) continue;
    const [bin, ...rest] = command.split(' ');
    const run = spawnSync(bin, rest, { stdio: 'inherit' });
    if (run.status !== 0) fail('local verification failed: ' + command);
  }
}

if (wait) {
  const view = spawnSync('gh', ['pr', 'checks', '--watch', '--fail-fast'], { encoding: 'utf8' });
  receipt.github = {
    status: view.status === 0 ? 'passed' : 'failed',
    output: (view.stdout || view.stderr || '').trim().slice(0, 4000)
  };
  if (view.status !== 0) {
    mkdirSync('artifacts', { recursive: true });
    writeFileSync('artifacts/delivery-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
    fail('required GitHub checks are not green for ' + head.slice(0, 12));
  }
}

mkdirSync('artifacts', { recursive: true });
writeFileSync('artifacts/delivery-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt, null, 2));
