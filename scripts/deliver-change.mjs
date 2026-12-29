#!/usr/bin/env node
/**
 * Delivery receipt for one short-lived branch targeting main.
 * Runs fast patch checks, then risk-based local integration checks, and can
 * wait for GitHub. Ordinary verified pull requests may become auto-merge
 * eligible. This script never force-pushes, bypasses protection, or deploys.
 * High-risk changes stay needs_human. Cloudflare deploys only after main.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { classifyFromGit } from './classify-verification.mjs';
import { classifyDeliveryRisk, classifyDeliveryRiskFromGit } from './delivery-risk.mjs';
import { inspectGitHubDelivery } from './inspect-github-delivery.mjs';
import { runFastCheck } from './run-fast-check.mjs';

const args = new Set(process.argv.slice(2));
const wait = args.has('--wait');
const complete = args.has('--complete');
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
const risk = classifyDeliveryRisk(scope.changedFiles, { baseRef: 'main' });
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
  risk,
  githubSettings: { status: 'not_run' },
  steps: {
    fast: { status: 'not_run' },
    integration: { status: 'not_run' },
    github: { status: 'not_run' },
    merge: { status: risk.autoMergeEligible ? 'not_run' : 'needs_human' },
    deploy: { status: 'not_run' },
    live: { status: 'not_run' }
  },
  github: { status: 'not_run' },
  merge: risk.autoMergeEligible ? 'exact_head_checks' : 'needs_human',
  deploy: 'not_run',
  live: 'not_run'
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

if (wait || complete) {
  receipt.githubSettings = inspectGitHubDelivery();
  const viewPr = spawnSync('gh', ['pr', 'view', '--json', 'headRefOid,number,baseRefName,baseRefOid,isDraft'], { encoding: 'utf8' });
  let pull = null;
  try { pull = JSON.parse(viewPr.stdout || ''); } catch { pull = null; }
  if (viewPr.status !== 0 || !pull || pull.headRefOid !== head || !Number.isSafeInteger(pull.number)) {
    receipt.github = { status: 'failed', reason: 'GITHUB_PR_HEAD_MISMATCH', headSha: head, pullHeadSha: pull?.headRefOid ?? null };
    receipt.steps.github = { status: 'failed' };
    writeReceipt(receipt);
    fail('GitHub pull request head does not match recorded SHA ' + head.slice(0, 12));
  }
  if (pull.baseRefName !== 'main') {
    receipt.merge = 'needs_human';
    receipt.steps.merge = { status: 'needs_human', reason: 'BASE_NOT_MAIN' };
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
  if (complete) {
    const latestBase = git('rev-parse', 'origin/main');
    if (pull.baseRefOid && pull.baseRefOid !== latestBase) {
      receipt.merge = 'needs_human';
      receipt.steps.merge = { status: 'needs_human', reason: 'BASE_MOVED' };
      writeReceipt(receipt);
      fail('pull request base moved from ' + String(pull.baseRefOid).slice(0, 12));
    }
    const latestRisk = classifyDeliveryRiskFromGit({
      base: latestBase,
      head,
      baseRef: pull.baseRefName,
      draft: pull.isDraft === true
    });
    receipt.risk = latestRisk;
    if (!latestRisk.autoMergeEligible) {
      receipt.merge = 'needs_human';
      receipt.steps.merge = { status: 'needs_human', reason: latestRisk.reasons };
    } else if (receipt.githubSettings.allowAutoMerge === true) {
      const enable = spawnSync('gh', ['pr', 'merge', String(pull.number), '--auto', '--merge', '--match-head-commit', head], { encoding: 'utf8' });
      receipt.steps.merge = {
        status: enable.status === 0 ? 'armed' : 'blocked',
        method: 'github_auto_merge',
        output: (enable.stdout || enable.stderr || '').trim().slice(0, 1000)
      };
      receipt.merge = enable.status === 0 ? 'auto_merge_armed' : 'blocked';
    } else {
      receipt.merge = 'blocked';
      receipt.steps.merge = {
        status: 'blocked',
        reason: receipt.githubSettings.blockers,
        note: 'Exact-head checks passed. GitHub auto-merge stays disarmed until repository settings allow it. This script does not merge around missing protection.'
      };
    }
  }
}

writeReceipt(receipt);
console.log(JSON.stringify(receipt, null, 2));
