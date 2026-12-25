import test from 'node:test';
import assert from 'node:assert/strict';
import { WRITE_POLICY_SCHEMA } from '../src/policy/write-scope.mjs';
import {
  authorizeStewardWrite, parseStewardshipPolicy, stewardMayAdmitMissions, stewardMayMutate
} from '../src/policy/stewardship-policy.mjs';

const policy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src', 'docs', '.github', 'wrangler.jsonc'] };

test('stewardship defaults to read-only observation', () => {
  const resolved = parseStewardshipPolicy({});
  assert.equal(resolved.stage, 'observation');
  assert.equal(stewardMayAdmitMissions(resolved), false);
  assert.equal(stewardMayMutate(resolved), false);
  assert.equal(resolved.allowMerge, false);
  assert.equal(resolved.allowProductionDeploy, false);
});

test('the steward cannot rewrite its own authority, verification, budget or deployment controls', () => {
  for (const path of [
    '.github/workflows/ci.yml',
    'src/policy/write-scope.mjs',
    'src/policy/stewardship-policy.mjs',
    'wrangler.jsonc',
    'src/core/durable-object-mission-cost-budget-store.mjs',
    'src/runner/github-webhook-http.mjs',
    'SECURITY.md'
  ]) {
    const decision = authorizeStewardWrite(path, policy);
    assert.equal(decision.allowed, false, path);
  }
  assert.equal(authorizeStewardWrite('src/core/journal.mjs', policy).allowed, false);
  assert.equal(authorizeStewardWrite('src/app-feature.mjs', {
    schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src']
  }).allowed, true);
});
