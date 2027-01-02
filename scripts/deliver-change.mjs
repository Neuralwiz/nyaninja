#!/usr/bin/env node
/**
 * Delivery receipt for one short-lived branch targeting main.
 * Runs fast patch checks, then risk-based local integration checks, and can
 * wait for GitHub. It never merges, deploys or updates the default branch.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { classifyFromGit } from './classify-verification.mjs';
import { runFastCheck } from './run-fast-check.mjs';

const args = new Set(process.argv.slice(2));
const wait = args.has('--wait');
const offline = args.has('--offline');
const fastOnly = args.has('--fast');
const baseRef = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'origin/main';

const git = (...parts) => execFileSync('git', parts, { encoding: 'utf8' }).trim();
const fail = message => {
  console.error('deliver: REFUSED · ' + message);
  process.exit(1);
};
const writeReceipt = receipt => {
  mkdirSync('artifacts', { recursive: true });
  writeFileSync('artifacts/delivery-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
};

if (offline && wait) fail('offline verification cannot wait for GitHub');
if (offline && !args.has('--base')) fail('offline verification requires an explicit base revision');
if (!offline) git('fetch', '--quiet', 'origin', 'main');
const head = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const base = git('rev-parse', baseRef);
if (branch === 'main' || branch === 'development') {
  fail('delivery runs on a short-lived work branch, not ' + branch);
}
const dirty = git('status', '--porcelain', '--untracked-files=all');
if (dirty) fail('worktree has uncommitted changes');

const scope = classifyFromGit({ base, head });
const receipt = {
  schema: 'nyaninja/delivery-receipt/v1',
  branch,
  baseRef,
  baseSha: base,
  mode: offline ? 'offline_feedback' : 'delivery_feedback',
  releaseAuthorized: false,
  headSha: head,
  changedFiles: scope.changedFiles,
  documentationOnly: scope.documentationOnly,
  requiredChecks: scope.requiredChecks,
  skippedChecks: scope.skippedChecks,
  localCommands: scope.localCommands,
  steps: {
    fast: { status: 'not_run' },
    integration: { status: 'not_run' },
    github: { status: 'not_run' },
    merge: { status: 'needs_human' },
    deploy: { status: 'not_run' }
  },
  github: { status: 'not_run' },
  merge: 'owner_or_authorized_maintainer',
  deploy: 'not_run'
};

if (!scope.documentationOnly) {
  const fast = runFastCheck({ base, head });
  receipt.steps.fast = { status: fast.status, durationMs: fast.durationMs, detail: fast.steps };
  if (fast.status !== 'passed') {
    writeReceipt(receipt);
    fail('fast check failed for ' + head.slice(0, 12));
  }
}

if (!fastOnly && !scope.documentationOnly) {
  const tests = spawnSync('npm', ['test'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  receipt.steps.integration = { status: tests.status === 0 ? 'passed' : 'failed' };
  if (tests.status !== 0) {
    writeReceipt(receipt);
    fail('integration tests failed for ' + head.slice(0, 12));
  }
}

if (wait) {
  const viewPr = spawnSync('gh', ['pr', 'view', '--json', 'headRefOid,number'], { encoding: 'utf8' });
  let pull = null;
  try { pull = JSON.parse(viewPr.stdout || ''); } catch { pull = null; }
  if (viewPr.status !== 0 || !pull || pull.headRefOid !== head || !Number.isSafeInteger(pull.number)) {
    receipt.github = { status: 'failed', reason: 'GITHUB_PR_HEAD_MISMATCH', headSha: head, pullHeadSha: pull?.headRefOid ?? null };
    receipt.steps.github = { status: 'failed' };
    writeReceipt(receipt);
    fail('GitHub pull request head does not match recorded SHA ' + head.slice(0, 12));
  }
  const view = spawnSync('gh', ['pr', 'checks', String(pull.number), '--watch', '--fail-fast'], { encoding: 'utf8' });
  const confirmed = spawnSync('gh', ['pr', 'view', String(pull.number), '--json', 'headRefOid'], { encoding: 'utf8' });
  let confirmedHead = null;
  try { confirmedHead = JSON.parse(confirmed.stdout || '')?.headRefOid ?? null; } catch { confirmedHead = null; }
  const bound = confirmedHead === head;
  receipt.github = {
    status: view.status === 0 && bound ? 'passed' : 'failed',
    pullRequestNumber: pull.number,
    headSha: head,
    pullHeadSha: confirmedHead,
    output: (view.stdout || view.stderr || '').trim().slice(0, 4000)
  };
  receipt.steps.github = { status: receipt.github.status };
  if (receipt.github.status !== 'passed') {
    writeReceipt(receipt);
    fail('required GitHub checks are not bound and green for ' + head.slice(0, 12));
  }
}

if (git('rev-parse', 'HEAD') !== head || git('status', '--porcelain', '--untracked-files=all')) {
  receipt.steps.revision = { status: 'failed' };
  writeReceipt(receipt);
  fail('revision or worktree changed during verification');
}
receipt.steps.revision = { status: 'passed' };
writeReceipt(receipt);
console.log(JSON.stringify(receipt, null, 2));
