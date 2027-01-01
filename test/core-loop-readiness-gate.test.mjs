import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/preflight-core-loop.mjs', import.meta.url));

test('offline readiness contract lists all core integration gates without invoking a model', () => {
  const result = spawnSync(process.execPath, [cli, '--list'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, XAI_API_KEY: '', NYANINJA_APPROVE_LIVE_SPEND: '' }
  });
  assert.equal(result.status, 0, String(result.stderr));
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'offline_deterministic');
  assert.equal(report.liveModelAutonomy, 'not_run');
  assert.equal(report.productionDeploy, 'not_run');
  assert.equal(report.modelCalls, 0);
  assert.equal(report.status, 'not_run');
  const tests = new Set(report.requiredTests);
  for (const required of [
    'test/mission-lifecycle-acceptance.test.mjs',
    'test/mission-production-bindings.test.mjs',
    'test/mission-outcome-verification.test.mjs',
    'test/mission-outcome-semantic-evidence.test.mjs',
    'test/mission-requirement-control.test.mjs',
    'test/requirement-proof-finish-guard.test.mjs',
    'test/mission-verifier-idempotency.test.mjs',
    'test/chat-mission-recovery.test.mjs',
    'test/chat-resume-after-deploy.test.mjs',
    'test/mission-verifier-retry-closure.test.mjs',
    'test/repair-chain-studio-acceptance.test.mjs',
    'test/chat-live-run.test.mjs',
    'test/mission-settlement-continuation-wake.test.mjs',
    'test/cognitive-delta-integration.test.mjs',
    'test/core-loop-zero-cost-preflight.test.mjs'
  ]) assert.equal(tests.has(required), true, required);
});
