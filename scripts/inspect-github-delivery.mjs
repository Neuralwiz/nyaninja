#!/usr/bin/env node
/**
 * Read-only inspection of GitHub delivery settings and open pull requests.
 * Missing admin rights stay blocked; this script never changes repository settings.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = process.env.GITHUB_REPOSITORY || 'Neuralwiz/nyaninja';

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim()
  };
}

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function inspectGitHubDelivery({ repository = repo } = {}) {
  const repoView = gh(['api', 'repos/' + repository]);
  const repoJson = parse(repoView.stdout) ?? {};
  const protection = gh(['api', 'repos/' + repository + '/branches/main/protection']);
  const protectionJson = parse(protection.stdout);
  const branch = gh(['api', 'repos/' + repository + '/branches/main']);
  const branchJson = parse(branch.stdout) ?? {};
  const rulesets = gh(['api', 'repos/' + repository + '/rulesets']);
  const pulls = gh(['pr', 'list', '--repo', repository, '--state', 'open', '--limit', '100',
    '--json', 'number,title,baseRefName,headRefName,isDraft,mergeable,url']);
  const blockers = [];
  if (repoJson.allow_auto_merge !== true) blockers.push('ALLOW_AUTO_MERGE_DISABLED');
  if (repoJson.permissions?.admin !== true) blockers.push('TOKEN_LACKS_ADMIN');
  const protectionReadable = protection.ok && protectionJson && !protectionJson.message;
  const protectionEnabled = protectionReadable || branchJson.protected === true;
  if (!protectionEnabled) blockers.push('MAIN_BRANCH_UNPROTECTED');
  if (!protectionReadable && /403|Resource not accessible/i.test(protection.stderr + protection.stdout)) {
    blockers.push('BRANCH_PROTECTION_UNREADABLE');
  }
  return Object.freeze({
    schema: 'nyaninja/github-delivery-inspection/v1',
    repository,
    defaultBranch: repoJson.default_branch ?? null,
    allowAutoMerge: repoJson.allow_auto_merge === true,
    allowMergeCommit: repoJson.allow_merge_commit === true,
    deleteBranchOnMerge: repoJson.delete_branch_on_merge === true,
    tokenPermissions: repoJson.permissions ?? null,
    mainProtected: protectionEnabled,
    protectionReadable: protectionReadable,
    requiredStatusChecks: protectionJson?.required_status_checks?.contexts
      ?? branchJson.protection?.required_status_checks?.contexts
      ?? [],
    rulesets: parse(rulesets.stdout) ?? [],
    openPullRequests: parse(pulls.stdout) ?? [],
    blockers: Object.freeze([...new Set(blockers)]),
    autoMergeSafe: blockers.length === 0,
    forcePush: false,
    bypassProtection: false
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(inspectGitHubDelivery(), null, 2) + '\n');
}
