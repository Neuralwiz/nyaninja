#!/usr/bin/env node
/**
 * Fail-closed, zero-provider-credit readiness gate for the existing
 * Studio-chat → committed Mission → scheduler → verifier → delivery chain.
 * This only runs existing local deterministic acceptance tests. It does NOT
 * establish real model autonomy, production revision, or a live Mission pass.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const requiredTests = Object.freeze([
  'test/chat-http-handler.test.mjs',
  'test/chat-live-run.test.mjs',
  'test/mission-lifecycle-acceptance.test.mjs',
  'test/mission-production-bindings.test.mjs',
  'test/mission-task-scheduler.test.mjs',
  'test/mission-outcome-verification.test.mjs',
  'test/mission-outcome-semantic-evidence.test.mjs',
  'test/mission-requirement-control.test.mjs',
  'test/requirement-proof-finish-guard.test.mjs',
  'test/mission-verifier-idempotency.test.mjs',
  'test/chat-mission-recovery.test.mjs',
  'test/chat-resume-after-deploy.test.mjs',
  'test/mission-verifier-retry-closure.test.mjs',
  'test/mission-settlement-continuation-wake.test.mjs',
  'test/repair-chain-studio-acceptance.test.mjs',
  'test/cognitive-delta-integration.test.mjs',
  'test/core-loop-zero-cost-preflight.test.mjs'
]);
const base = {
  schema: 'nyaninja/core-loop-readiness/v1',
  mode: 'offline_deterministic',
  liveModelAutonomy: 'not_run',
  productionDeploy: 'not_run',
  modelCalls: 0,
  requiredTests
};
if (process.argv.includes('--list')) {
  process.stdout.write(JSON.stringify({ ...base, status: 'not_run' }) + '\n');
} else {
  const started = Date.now();
  const missing = requiredTests.filter(path => !existsSync(resolve(root, path)));
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root, encoding: 'utf8', timeout: 5000
  });
  const sha = revision.status === 0 && /^[a-f0-9]{40}$/.test(revision.stdout.trim())
    ? revision.stdout.trim() : null;
  const worktree = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], {
    cwd: root, encoding: 'utf8', timeout: 5000
  });
  const cleanWorktree = worktree.status === 0 && !worktree.stdout.trim();
  let execution = null;
  if (!missing.length && sha && cleanWorktree) {
    // All model credentials and live-spend approval are cleared for this process.
    // These are pre-existing, test-double-backed acceptance suites, not a live run.
    const env = {
      ...process.env,
      XAI_API_KEY: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      NYANINJA_APPROVE_LIVE_SPEND: ''
    };
    execution = spawnSync(process.execPath, [
      '--test', '--test-force-exit', '--test-concurrency=2', ...requiredTests
    ], {
      cwd: root, env, encoding: 'utf8', timeout: 240_000,
      maxBuffer: 20 * 1024 * 1024
    });
  }
  const output = String(execution?.stdout ?? '');
  const match = name => {
    const found = output.match(new RegExp('^# ' + name + ' (\\d+)$', 'm'));
    return found ? Number(found[1]) : null;
  };
  const tests = {
    total: match('tests'),
    passed: match('pass'),
    failed: match('fail'),
    skipped: match('skipped'),
    exitCode: execution?.status ?? null,
    error: execution?.error?.code ?? null
  };
  const status = missing.length || !sha || !cleanWorktree || execution?.status !== 0 ||
    tests.failed !== 0 || !Number.isSafeInteger(tests.passed) || tests.passed < 1
    ? 'blocked' : 'ready_for_live_test';
  const reason = missing.length ? 'REQUIRED_ACCEPTANCE_TEST_MISSING'
    : !sha ? 'SOURCE_REVISION_UNKNOWN'
    : !cleanWorktree ? 'SOURCE_WORKTREE_DIRTY_OR_UNREADABLE'
    : status === 'blocked' ? 'CORE_LOOP_OFFLINE_ACCEPTANCE_FAILED' : null;
  const report = {
    ...base, status, reason, commitSha: sha,
    missingTests: missing, tests, elapsedMs: Date.now() - started,
    // Preserve failure context without including the potentially sensitive
    // stdout/stderr of a full agent/tool transcript in the JSON artifact.
    failureSignal: reason === 'CORE_LOOP_OFFLINE_ACCEPTANCE_FAILED'
      ? [execution?.signal, execution?.error?.code].filter(Boolean).join(':') || 'test_nonzero'
      : null,
    nextGate: status === 'ready_for_live_test'
      ? 'run-live-autonomous-assignment.mjs --preflight-only on deployed exact SHA, then explicitly approved live Mission'
      : 'repair failing or missing gates; do not mark Mission verified'
  };
  const out = process.env.NYANINJA_CORE_LOOP_PREFLIGHT_OUT ||
    resolve(root, 'artifacts/core-loop-readiness.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify({
    status, reason, commitSha: sha, tests, missingTests: missing,
    out, liveModelAutonomy: 'not_run'
  }) + '\n');
  if (status !== 'ready_for_live_test') process.exitCode = 1;
}
