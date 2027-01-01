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
    CF_VERSION_METADATA: {},
    MODEL_PROVIDER: 'ollama',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    OLLAMA_MODEL: 'qwen3.5:4b',
    XAI_API_KEY: 'xai-key',
    XAI_MANAGEMENT_KEY: 'management-key',
    XAI_TEAM_ID: 'team-id',
    GITHUB_APP_CLIENT_ID: 'client-id',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    ACCESS_TEAM_DOMAIN: 'blue-paper-daba.cloudflareaccess.com',
    ACCESS_AUD: 'a'.repeat(64),
    CONNECTION_VAULT_ENCRYPTION_KEY: 'A'.repeat(43) + '=',
    RUNNER_RECEIPT_SIGNING_KEY: 'A'.repeat(43) + '=',
    DATABASE: { secret: true },
    UNRELATED_SECRET: 'must-not-cross-the-boundary'
  };

  const exposed = publicRepairControlEnvironment(env);
  assert.equal(Object.isFrozen(exposed), true);
  assert.deepEqual(Object.keys(exposed).sort(), [
    'ACCESS_AUD', 'ACCESS_TEAM_DOMAIN', 'ARTIFACT_PUBLIC_ORIGIN', 'STUDIO_PUBLIC_ORIGIN', 'CHAT_RUN_HOST', 'CF_VERSION_METADATA', 'GAME_ASSETS', 'GITHUB_APP_CLIENT_ID', 'MODEL_PROVIDER',
    'GITHUB_APP_CLIENT_SECRET', 'GITHUB_WEBHOOK_SECRET', 'GITHUB_STEWARDSHIP_BINDINGS_JSON',
    'GITHUB_STEWARDSHIP_STAGE', 'GITHUB_STEWARDSHIP_POLICY_JSON',
    'GITHUB_TOKEN', 'GITHUB_READ_TOKEN', 'CF_API_TOKEN', 'CLOUDFLARE_API_TOKEN',
    'CF_ACCOUNT_ID', 'CLOUDFLARE_ACCOUNT_ID',
    'NYANINJA_EXECUTION', 'NYANINJA_REPAIR_SANDBOX', 'OLLAMA_BASE_URL', 'OLLAMA_MODEL',
    'MISSION_BOT_PROFILES_JSON', 'MISSION_CAPABILITY_PROFILES_JSON', 'MISSION_RUNNER_CAPABILITY_BINDINGS_JSON',
    'MISSION_TASK_VERIFIER_BINDINGS_JSON', 'MISSION_TOOL_BINDINGS_JSON',
    'OPERATOR_API_TOKEN', 'RECEIPT_SIGNING_KEY_CONFIGURED', 'REPAIR_COORDINATOR',
    'RUNNER_CREDENTIALS_JSON', 'VERIFIER_CREDENTIALS_JSON', 'XAI_API_KEY',
    'FAL_KEY', 'VOYAGER_API_KEY',
    'XAI_MANAGEMENT_KEY', 'XAI_TEAM_ID'
  ].sort());
  assert.equal(exposed.ACCESS_TEAM_DOMAIN, 'blue-paper-daba.cloudflareaccess.com');
  assert.equal(exposed.ACCESS_AUD, 'a'.repeat(64));
  assert.equal(exposed.RECEIPT_SIGNING_KEY_CONFIGURED, true);
  assert.equal(exposed.ARTIFACT_PUBLIC_ORIGIN, undefined);
  assert.equal(exposed.STUDIO_PUBLIC_ORIGIN, undefined);
  const configured = publicRepairControlEnvironment({
    ...env,
    ARTIFACT_PUBLIC_ORIGIN: 'https://artifacts.example'
  });
  assert.equal(configured.ARTIFACT_PUBLIC_ORIGIN, 'https://artifacts.example');
  assert.equal(new URL(configured.ARTIFACT_PUBLIC_ORIGIN).origin, 'https://artifacts.example');
  assert.equal(/secret|token|key|password/i.test(configured.ARTIFACT_PUBLIC_ORIGIN), false);
  assert.equal('RUNNER_RECEIPT_SIGNING_KEY' in exposed, false);
  assert.equal('CONNECTION_VAULT_ENCRYPTION_KEY' in exposed, false);
  assert.equal('DATABASE' in exposed, false);
  assert.equal('UNRELATED_SECRET' in exposed, false);
});

test('receipt signing key configuration is false for malformed or missing secrets', () => {
  assert.equal(publicRepairControlEnvironment({ RUNNER_RECEIPT_SIGNING_KEY: 'short' }).RECEIPT_SIGNING_KEY_CONFIGURED, false);
  assert.equal(publicRepairControlEnvironment({ RUNNER_RECEIPT_SIGNING_KEY: 'A'.repeat(44) }).RECEIPT_SIGNING_KEY_CONFIGURED, false);
  assert.equal(publicRepairControlEnvironment({}).RECEIPT_SIGNING_KEY_CONFIGURED, false);
});
