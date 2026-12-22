#!/usr/bin/env node
/**
 * Bounded co-evolution iteration over existing NyaNinja investigation,
 * Operator loop evidence and delegated-client paths.
 *
 * Pins the evaluated commit, keeps production separate from the repair
 * candidate, and records receipts. Live model work stays not_run when
 * Access, credentials or budget are missing. This script does not deploy.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import {
  createLocalSourceObserver,
  independentlyVerifyInvestigation,
  runInvestigation
} from '../src/reality/investigation-runtime.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/coevolution-iteration.json');
const evaluated = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
const evaluatedSha = String(evaluated.stdout ?? '').trim();
const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' });
const worktreeDirty = String(dirty.stdout ?? '').trim().length > 0;
const observer = createLocalSourceObserver({ root: ROOT });
const runtime = createNyaNinjaRuntime({
  runId: 'coevolution-' + evaluatedSha.slice(0, 12),
  projectId: 'project-coevolution',
  missionId: 'mission-coevolution'
});

const sameGoals = [
  'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.',
  'Find runAgent',
  'Find product_source_checkout',
  'Find github_diagnose_source'
];
const unseenGoals = [
  'Find composeObservationWorkingSet',
  'Find github_writeback_prepare',
  'Find workspace_read_file',
  'Find the RunJournal class'
];

async function liveHealth() {
  try {
    const response = await fetch('https://nyaninja.cryptchat.chat/health');
    const body = await response.json();
    return {
      ok: response.ok && body?.ok === true,
      tag: body?.version?.tag ?? null
    };
  } catch (error) {
    return { ok: false, tag: null, reason: String(error?.message ?? 'HEALTH_UNAVAILABLE').slice(0, 160) };
  }
}

async function investigate(goal) {
  const started = Date.now();
  const result = await runInvestigation({
    goal, journal: runtime.journal, observer, mode: 'recover', projectId: 'project-coevolution'
  });
  const verification = await independentlyVerifyInvestigation({ goal, result, observer });
  return {
    goal,
    status: result.status,
    conclusion: result.conclusion,
    implementation: result.implementation,
    observations: result.observations,
    elapsedMs: Date.now() - started,
    verification: verification.status,
    independent: verification.independent === true
  };
}

function runDelegatedProbe() {
  const env = {
    ...process.env,
    NYANINJA_AGENT_OUT: '/tmp/nyaninja-coevolution-delegated'
  };
  const child = spawnSync(process.execPath, [
    'scripts/run-external-agent-mission.mjs',
    'Inspect GET /health in Neuralwiz/nyaninja'
  ], { cwd: ROOT, encoding: 'utf8', env, timeout: 20_000 });
  let summary = null;
  try { summary = JSON.parse(child.stdout); } catch { summary = null; }
  const missingCredentials = !process.env.NYANINJA_PROJECT_ID ||
    !(process.env.NYANINJA_AGENT_GRANT || process.env.NYANINJA_PROJECT_KEY);
  const accessConfigured = Boolean(
    (process.env.CF_ACCESS_CLIENT_ID || process.env.NYANINJA_ACCESS_CLIENT_ID) &&
    (process.env.CF_ACCESS_CLIENT_SECRET || process.env.NYANINJA_ACCESS_CLIENT_SECRET)
  );
  return {
    attempted: missingCredentials ? false : true,
    liveModelAutonomy: 'not_run',
    accessServiceAuth: accessConfigured,
    status: missingCredentials ? 'blocked' : (summary?.status ?? (child.status === 0 ? 'completed' : 'blocked')),
    reason: missingCredentials
      ? (accessConfigured ? 'PRODUCTION_PROJECT_ACCESS_UNAVAILABLE' : 'ACCESS_SERVICE_TOKEN_REQUIRED')
      : (summary?.reason ?? (child.stderr || child.stdout || 'DELEGATED_PROBE_FAILED').toString().slice(0, 160)),
    exitCode: missingCredentials ? 2 : child.status
  };
}

const listing = await observer.list('src/');
const health = await liveHealth();
const same = [];
for (const goal of sameGoals) same.push(await investigate(goal));
const unseen = [];
for (const goal of unseenGoals) unseen.push(await investigate(goal));
const delegated = runDelegatedProbe();
const workingSet = spawnSync('npm', ['run', 'mission:working-set'], {
  cwd: ROOT, encoding: 'utf8', timeout: 60_000
});

const receipt = {
  schema: 'nyaninja/coevolution-iteration/v1',
  evaluatedSha,
  worktreeDirty,
  candidateBound: worktreeDirty !== true,
  productionHealth: health,
  productionSeparated: health.tag !== evaluatedSha,
  liveModelAutonomy: 'not_run',
  productionDeployment: 'not_claimed',
  listing: {
    fileCount: listing.fileCount,
    listed: listing.files.length,
    truncated: listing.truncated === true
  },
  sameGoals: same,
  unseenGoals: unseen,
  delegated,
  loopEvidence: {
    workingSetExit: workingSet.status,
    improved: /"improved":true/.test(workingSet.stdout ?? '')
  },
  samePassed: same.every(item => item.status === 'completed' && item.verification === 'passed'),
  unseenPassed: unseen.every(item => item.status === 'completed' && item.verification === 'passed')
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
process.stdout.write(JSON.stringify({
  evaluatedSha,
  worktreeDirty,
  candidateBound: receipt.candidateBound,
  productionTag: health.tag,
  samePassed: receipt.samePassed,
  unseenPassed: receipt.unseenPassed,
  listingTruncated: receipt.listing.truncated,
  delegated: delegated.reason,
  liveModelAutonomy: 'not_run',
  out: OUT
}) + '\n');
if (!receipt.samePassed || !receipt.unseenPassed || worktreeDirty) process.exitCode = 1;
