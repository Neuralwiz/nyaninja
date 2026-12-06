#!/usr/bin/env node
// The one promote path for NyaNinja (see AGENTS.md "Deploying").
//
//   node scripts/deploy.mjs              promote origin/main: staging, then production
//   node scripts/deploy.mjs --staging    only deploy/verify staging
//   node scripts/deploy.mjs --dry-run    run every check, change nothing
//
// Topology: a push to main makes Workers Builds deploy nyaninja-staging. Production
// (nyaninja-repair-control) is built by Workers Builds ONLY from the `production` branch, which this
// script (and nobody else) fast-forwards to a main commit that already runs on staging.
// Refuses unless: clean worktree, HEAD == latest origin/main, `production` is an ancestor of HEAD
// (fast-forward only, never force), tests pass (Bubblewrap sandbox tests are tolerated unless
// NYANINJA_REQUIRE_BWRAP=1; CI enforces them), and staging serves HEAD and its static page loads.
import { execFileSync, spawnSync } from 'node:child_process';

const STAGING = { health: 'https://nyaninja-staging.planka.workers.dev', wrangler: ['--env=staging'] };
const PRODUCTION = { health: 'https://nyaninja.cryptchat.chat' };
// Paths that make Workers Builds run (mirrors the trigger's path_includes minus path_excludes).
const BUILD_PATHS = [/^wrangler\.jsonc$/, /^package(-lock)?\.json$/, /^(src|demo\/studio|container|test|scripts)\//];
const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const stagingOnly = args.has('--staging');
const fail = message => { console.error('deploy: REFUSED · ' + message); process.exit(1); };
const say = message => console.log('deploy: ' + message);
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const gitOk = (...a) => spawnSync('git', a).status === 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const short = sha => String(sha).slice(0, 7);

git('fetch', '--quiet', 'origin', 'main');
let productionRef = '';
try { git('fetch', '--quiet', 'origin', 'production'); productionRef = git('rev-parse', 'origin/production'); } catch { /* first promotion */ }
if (git('status', '--porcelain', '--untracked-files=no')) fail('worktree has uncommitted changes');
const head = git('rev-parse', 'HEAD');
const main = git('rev-parse', 'origin/main');
if (head !== main) fail(`HEAD ${short(head)} is not the latest origin/main ${short(main)}; pull first`);
if (productionRef && !gitOk('merge-base', '--is-ancestor', productionRef, head)) {
  fail(`origin/production ${short(productionRef)} is not an ancestor of ${short(head)}; refusing a non fast-forward`);
}

const readHealth = async base => { try { return (await (await fetch(base + '/health', { cache: 'no-store' })).json())?.version ?? null; } catch { return null; } };
const liveTag = async base => (await readHealth(base))?.tag ?? '';
const assertNotAhead = async (name, base) => {
  const tag = await liveTag(base);
  if (!/^[0-9a-f]{40}$/.test(tag)) return tag;
  if (!gitOk('cat-file', '-e', tag + '^{commit}')) fail(`${name} runs ${short(tag)}, which is not in origin/main; someone deployed an unmerged commit`);
  if (!gitOk('merge-base', '--is-ancestor', tag, head)) fail(`${name} runs ${short(tag)}, which is newer than or diverged from ${short(head)}`);
  return tag;
};
const stagingLive = await assertNotAhead('staging', STAGING.health);
const productionLive = stagingOnly ? '' : await assertNotAhead('production', PRODUCTION.health);

say(`HEAD ${short(head)} · staging ${short(stagingLive) || '?'} · production branch ${short(productionRef) || 'none'} · production live ${short(productionLive) || '?'}`);

const tests = spawnSync('npm', ['test'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const failing = [...(tests.stdout ?? '').matchAll(/^not ok \d+ - (.*)$/gm)].map(m => m[1]);
const strict = process.env.NYANINJA_REQUIRE_BWRAP === '1';
const unexplained = failing.filter(name => strict || !/bubblewrap|bwrap|red → blue|candidate stdout|result nonce/i.test(name));
if (unexplained.length) fail('tests failing:\n  ' + unexplained.join('\n  '));
say(`tests ok${failing.length ? ` (${failing.length} Bubblewrap sandbox test(s) tolerated outside CI)` : ''}`);

// 1. Staging must run HEAD. Workers Builds normally does this on the push; deploy directly if it has not.
const stagingReady = async () => {
  if ((await liveTag(STAGING.health)) !== head) return false;
  const page = await fetch(STAGING.health + '/', { cache: 'no-store' });
  return page.status === 200 && /<html/i.test(await page.text());
};
if (!(await stagingReady())) {
  say('staging does not run HEAD yet; waiting up to 3 minutes for Workers Builds');
  for (let i = 0; i < 18 && !(await stagingReady()); i++) await sleep(10000);
}
if (!(await stagingReady())) {
  if (dryRun) fail('staging does not serve HEAD (dry run: not deploying)');
  say('deploying staging directly');
  const run = spawnSync('npx', ['--yes', 'wrangler@4', 'deploy', ...STAGING.wrangler, '--tag', head, '--message', `NyaNinja ${head} (scripts/deploy.mjs)`], { stdio: 'inherit' });
  if (run.status !== 0) fail('staging wrangler deploy failed');
  for (let i = 0; i < 20 && !(await stagingReady()); i++) await sleep(3000);
  if (!(await stagingReady())) fail(`staging /health does not report ${short(head)} or the page does not load`);
}
say(`staging verified: /health tag ${short(head)}, page loads`);
if (stagingOnly) process.exit(0);

// 2. Fast-forward production; Workers Builds deploys it.
if (productionRef !== head) {
  if (dryRun) { say(`dry run: would fast-forward production ${short(productionRef)} -> ${short(head)}`); process.exit(0); }
  const push = spawnSync('git', ['push', 'origin', `${head}:refs/heads/production`], { stdio: 'inherit' });
  if (push.status !== 0) fail('push to production was rejected (not a fast-forward?)');
  say(`production branch -> ${short(head)}`);
} else say('production branch already at HEAD');

// 3. Wait for production only when Workers Builds has something to build.
const base = productionLive && gitOk('cat-file', '-e', productionLive + '^{commit}') ? productionLive : productionRef;
const changed = base ? git('diff', '--name-only', base, head).split('\n').filter(Boolean) : ['(everything)'];
const triggersBuild = !base || changed.some(file => BUILD_PATHS.some(re => re.test(file)));
if (!triggersBuild) {
  say(`only docs/non-build files changed since ${short(base)}; Workers Builds skips them, so production /health stays at ${short(productionLive)} by design`);
  process.exit(0);
}
say('waiting for Workers Builds to deploy production (up to 15 minutes)');
for (let i = 0; i < 90; i++) {
  const version = await readHealth(PRODUCTION.health);
  if (version?.tag === head) { say(`production verified: /health ${JSON.stringify(version)}`); process.exit(0); }
  await sleep(10000);
}
fail(`production /health still does not report ${short(head)}. Check Workers Builds for nyaninja-repair-control; roll back with "npx wrangler rollback" if prod is broken. Never deploy production by hand.`);
