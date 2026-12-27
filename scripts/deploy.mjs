#!/usr/bin/env node
// Release verifier for NyaNinja, the single Cloudflare Worker `nyaninja-repair-control` (see AGENTS.md "Deploying").
//
//   node scripts/deploy.mjs             after pushing to main: test, wait for Workers Builds, verify /health tag == HEAD
//   node scripts/deploy.mjs --direct    deploy with wrangler yourself (emergency / Builds is down), then verify
//   node scripts/deploy.mjs --dry-run   run every check, change nothing
//
// Refuses unless: clean worktree, HEAD is exactly the latest origin/main, tests pass (Bubblewrap sandbox tests are
// tolerated unless NYANINJA_REQUIRE_BWRAP=1; CI enforces them), and production does not already run a commit that
// HEAD does not contain (no going backwards, no deploy fights).
import { execFileSync, spawnSync } from 'node:child_process';
import { waitForGitHubCheck } from './await-github-ci.mjs';

const BASE = 'https://nyaninja.cryptchat.chat';
const BUILD_PATHS = [/^wrangler\.jsonc$/, /^package(-lock)?\.json$/, /^(src|demo\/studio|container|scripts|\.github\/workflows)\//];
const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const direct = args.has('--direct');
const fail = message => { console.error('deploy: REFUSED · ' + message); process.exit(1); };
const say = message => console.log('deploy: ' + message);
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const gitOk = (...a) => spawnSync('git', a).status === 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const short = sha => String(sha).slice(0, 7);

git('fetch', '--quiet', 'origin', 'main');
if (git('status', '--porcelain', '--untracked-files=no')) fail('worktree has uncommitted changes');
const head = git('rev-parse', 'HEAD');
const main = git('rev-parse', 'origin/main');
if (head !== main) fail(`HEAD ${short(head)} is not the latest origin/main ${short(main)}; pull first`);

const readHealth = async () => { try { return (await (await fetch(BASE + '/health', { cache: 'no-store' })).json())?.version ?? null; } catch { return null; } };
const live = (await readHealth())?.tag ?? '';
if (direct && !/^[0-9a-f]{40}$/.test(live)) fail('cannot establish current production commit; direct deployment refused');
if (/^[0-9a-f]{40}$/.test(live)) {
  if (!gitOk('cat-file', '-e', live + '^{commit}')) fail(`production runs ${short(live)}, which is not in origin/main; someone deployed an unmerged commit`);
  if (!gitOk('merge-base', '--is-ancestor', live, head)) fail(`production runs ${short(live)}, which is newer than or diverged from ${short(head)}`);
}
say(`HEAD ${short(head)} · production live ${short(live) || '?'}`);

const tests = spawnSync('npm', ['test'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const failing = [...(tests.stdout ?? '').matchAll(/^not ok \d+ - (.*)$/gm)].map(m => m[1]);
const strict = process.env.NYANINJA_REQUIRE_BWRAP === '1';
const unexplained = failing.filter(name => strict || !/bubblewrap|bwrap|red → blue|candidate stdout|result nonce/i.test(name));
if (tests.error || tests.signal || tests.status === null) fail('test process did not complete: ' + (tests.error?.message ?? tests.signal ?? 'unknown'));
if (tests.status !== 0 && (!failing.length || direct)) fail('test process exited nonzero: ' + tests.status);
if (unexplained.length) fail('tests failing:\n  ' + unexplained.join('\n  '));
say(`tests ok${failing.length ? ` (${failing.length} Bubblewrap sandbox test(s) tolerated outside CI)` : ''}`);

const pageLoads = async () => { try { const page = await fetch(BASE + '/', { cache: 'no-store' }); return page.status === 200 && /<html/i.test(await page.text()); } catch { return false; } };

if (live === head) {
  say(`production already runs ${short(head)}; page ${await pageLoads() ? 'loads' : 'DOES NOT LOAD'}`);
  process.exit(await pageLoads() ? 0 : 1);
}
if (dryRun && direct) { try { await waitForGitHubCheck({ sha: head }); } catch (error) { fail('exact-head CI gate: ' + error.message); } }
if (dryRun) { say(`dry run: ${direct ? 'would deploy with wrangler' : 'would wait for Workers Builds'}; nothing changed`); process.exit(0); }

if (direct) {
  try { await waitForGitHubCheck({ sha: head }); } catch (error) { fail('exact-head CI gate: ' + error.message); }
  git('fetch', '--quiet', 'origin', 'main');
  if (git('rev-parse', 'origin/main') !== head) fail('main advanced during verification');
  say('deploying with wrangler using the pinned container image identities');
  const run = spawnSync(process.execPath, ['scripts/wrangler-deploy.mjs', '--tag', head, '--message', `NyaNinja ${head} (scripts/deploy.mjs --direct)`], { stdio: 'inherit' });
  if (run.status !== 0) fail('wrangler deploy failed');
} else {
  const changed = live && gitOk('cat-file', '-e', live + '^{commit}') ? git('diff', '--name-only', live, head).split('\n').filter(Boolean) : ['(unknown)'];
  if (/^[0-9a-f]{40}$/.test(live) && !changed.some(file => BUILD_PATHS.some(re => re.test(file)))) {
    say(`only docs/non-build files changed since ${short(live)}; Workers Builds skips them, so /health stays at ${short(live)} by design`);
    process.exit(0);
  }
  try { await waitForGitHubCheck({ sha: head }); } catch (error) { fail('exact-head CI gate: ' + error.message); }
  say('waiting for Workers Builds to deploy production (up to 15 minutes)');
}
for (let i = 0; i < 90; i++) {
  const version = await readHealth();
  if (version?.tag === head && await pageLoads()) { say(`production verified: /health ${JSON.stringify(version)}; page loads`); process.exit(0); }
  await sleep(10000);
}
fail(`production /health still does not report ${short(head)}. Check Workers Builds for nyaninja-repair-control; roll back with "npx wrangler rollback <version-id>" if prod is broken.`);
