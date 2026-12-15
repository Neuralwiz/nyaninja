import test from 'node:test';
import assert from 'node:assert/strict';
import { publicRepairControlEnvironment } from '../src/runner/worker-environment.mjs';

test('HTTP edge exposes only the explicit repair-control environment allowlist', () => {
  const env = {
    OPERATOR_API_TOKEN: 'operator-token',
    RUNNER_CREDENTIALS_JSON: '{}',
    VERIFIER_CREDENTIALS_JSON: '{}',
    REPAIR_COORDINATOR: {},
    NYANINJA_EXECUTION: {},
    NYANINJA_REPAIR_SANDBOX: {},
    CHAT_RUN_HOST: {},
    GAME_ASSETS: {},
    GAME_ASSET_MAX_OPERATIONS_PER_RUN: '8',
    GAME_ASSET_MAX_FAILED_OPERATIONS_PER_RUN: '3',
    CF_VERSION_METADATA: {},
    XAI_API_KEY: 'xai-key',
    XAI_MANAGEMENT_KEY: 'management-key',
    XAI_TEAM_ID: 'team-id',
    GITHUB_APP_CLIENT_ID: 'client-id',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    RUNNER_RECEIPT_SIGNING_KEY: 'A'.repeat(43) + '=',
    DATABASE: { secret: true },
    UNRELATED_SECRET: 'must-not-cross-the-boundary'
  };

  const exposed = publicRepairControlEnvironment(env);
  assert.equal(Object.isFrozen(exposed), true);
  assert.deepEqual(Object.keys(exposed).sort(), [
    'CHAT_RUN_HOST', 'CF_VERSION_METADATA', 'GAME_ASSETS', 'GAME_ASSET_MAX_FAILED_OPERATIONS_PER_RUN',
    'GAME_ASSET_MAX_OPERATIONS_PER_RUN', 'GITHUB_APP_CLIENT_ID',
    'GITHUB_APP_CLIENT_SECRET', 'NYANINJA_EXECUTION', 'NYANINJA_REPAIR_SANDBOX',
    'OPERATOR_API_TOKEN', 'RECEIPT_SIGNING_KEY_CONFIGURED', 'REPAIR_COORDINATOR',
    'RUNNER_CREDENTIALS_JSON', 'VERIFIER_CREDENTIALS_JSON', 'XAI_API_KEY',
    'XAI_MANAGEMENT_KEY', 'XAI_TEAM_ID'
  ].sort());
  assert.equal(exposed.GAME_ASSET_MAX_OPERATIONS_PER_RUN, '8');
  assert.equal(exposed.GAME_ASSET_MAX_FAILED_OPERATIONS_PER_RUN, '3');
  assert.equal(exposed.RECEIPT_SIGNING_KEY_CONFIGURED, true);
  assert.equal('RUNNER_RECEIPT_SIGNING_KEY' in exposed, false);
  assert.equal('DATABASE' in exposed, false);
  assert.equal('UNRELATED_SECRET' in exposed, false);
});

test('receipt signing key configuration is false for malformed or missing secrets', () => {
  assert.equal(publicRepairControlEnvironment({ RUNNER_RECEIPT_SIGNING_KEY: 'short' }).RECEIPT_SIGNING_KEY_CONFIGURED, false);
  assert.equal(publicRepairControlEnvironment({ RUNNER_RECEIPT_SIGNING_KEY: 'A'.repeat(44) }).RECEIPT_SIGNING_KEY_CONFIGURED, false);
  assert.equal(publicRepairControlEnvironment({}).RECEIPT_SIGNING_KEY_CONFIGURED, false);
});
