#!/usr/bin/env node
// The one manual deploy path for NyaNinja (see AGENTS.md "Deploying").
//   node scripts/deploy.mjs --env staging      -> nyaninja-staging (workers.dev)
//   node scripts/deploy.mjs --env production   -> nyaninja-repair-control (nyaninja.cryptchat.chat)
// Refuses unless: the worktree is clean, HEAD is exactly origin/main, the test suite passes
// (Bubblewrap sandbox tests are tolerated unless NYANINJA_REQUIRE_BWRAP=1), and the target does not
// already run a commit that HEAD does not contain (no deploy fights, no going backwards).
import { execFileSync, spawnSync } from 'node:child_process';

const TARGETS = {
  production: { envFlag: '--env=', health: 'https://nyaninja.cryptchat.chat/health', extra: ['--containers-rollout', 'none'] },
  staging: { envFlag: '--env=staging', health: 'https://nyaninja-staging.planka.workers.dev/health', extra: [] }
};
const args = process.argv.slice(2);
const envName = args[args.indexOf('--env') + 1];
const target = TARGETS[envName];
const dryRun = args.includes('--dry-run');
const fail = message => { console.error('deploy: REFUSED · ' + message); process.exit(1); };
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
if (!target) fail('use --env staging|production');

git('fetch', '--quiet', 'origin', 'main');
if (git('status', '--porcelain', '--untracked-files=no')) fail('worktree has uncommitted changes');
const head = git('rev-parse', 'HEAD');
const main = git('rev-parse', 'origin/main');
if (head !== main) fail(`HEAD ${head.slice(0, 7)} is not origin/main ${main.slice(0, 7)}; pull first`);

const health = async () => { try { return await (await fetch(target.health, { cache: 'no-store' })).json(); } catch { return null; } };
const live = (await health())?.version?.tag ?? '';
if (/^[0-9a-f]{40}$/.test(live)) {
  if (live === head && !args.includes('--redeploy')) { console.log(`deploy: ${envName} already runs ${head.slice(0, 7)}; nothing to do (--redeploy to force)`); process.exit(0); }
  const known = spawnSync('git', ['cat-file', '-e', live + '^{commit}']).status === 0;
  if (!known) fail(`${envName} runs ${live.slice(0, 7)}, which is not in origin/main; someone deployed an unmerged commit`);
  const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', live, head]).status === 0;
  if (!ancestor) fail(`${envName} runs ${live.slice(0, 7)}, which is newer than or diverged from ${head.slice(0, 7)}`);
}

const tests = spawnSync('npm', ['test'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const failing = [...(tests.stdout ?? '').matchAll(/^not ok \d+ - (.*)$/gm)].map(m => m[1]);
// Bubblewrap sandbox tests need a host where bwrap can run the pinned Node; CI enforces them
// (NYANINJA_REQUIRE_BWRAP=1). Elsewhere only those named sandbox tests may fail.
const bwrapAvailable = process.env.NYANINJA_REQUIRE_BWRAP === '1';
const unexplained = failing.filter(name => bwrapAvailable || !/bubblewrap|bwrap|red → blue|candidate stdout|result nonce/i.test(name));
if (unexplained.length) fail('tests failing:\n  ' + unexplained.join('\n  '));

const wrangler = ['--yes', 'wrangler@4', 'deploy', target.envFlag, '--tag', head, '--message', `NyaNinja ${head} (scripts/deploy.mjs)`, ...target.extra, ...(dryRun ? ['--dry-run'] : [])];
console.log('deploy: npx ' + wrangler.join(' '));
const run = spawnSync('npx', wrangler, { stdio: 'inherit' });
if (run.status !== 0) fail('wrangler deploy failed');
if (dryRun) process.exit(0);
for (let attempt = 0; attempt < 20; attempt++) {
  const now = await health();
  if (now?.version?.tag === head) { console.log(`deploy: ${envName} /health = ${JSON.stringify(now.version)}`); process.exit(0); }
  await new Promise(resolve => setTimeout(resolve, 3000));
}
fail(`deployed, but ${target.health} does not report ${head.slice(0, 7)} yet`);
