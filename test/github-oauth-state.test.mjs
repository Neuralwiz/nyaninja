import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubOAuthStateStore } from '../src/runner/github-oauth-state.mjs';

function storageAdapter() {
  const values = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return structuredClone(values.get(key) ?? null); },
      put(key, value) { values.set(key, structuredClone(value)); },
      delete(key) { return values.delete(key); }
    },
    values
  };
}
const projectId = 'a'.repeat(32);
const nonce = 'b'.repeat(43);

test('GitHub OAuth state is project-bound and single-use', () => {
  let now = 1000;
  const storage = storageAdapter();
  const states = createGitHubOAuthStateStore({ storage, now: () => now });
  assert.deepEqual(states.create({ projectId, nonce, expiresAt: 5000 }), { created: true, expiresAt: 5000 });
  assert.equal(states.consume({ projectId, nonce }).valid, true);
  assert.deepEqual(states.consume({ projectId, nonce }), {
    valid: false, reason: 'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN'
  });
});

test('GitHub OAuth state expires and cannot be consumed for another project', () => {
  let now = 1000;
  const states = createGitHubOAuthStateStore({ storage: storageAdapter(), now: () => now });
  states.create({ projectId, nonce, expiresAt: 5000 });
  assert.equal(states.consume({ projectId: 'c'.repeat(32), nonce }).valid, false);
  now = 5000;
  assert.equal(states.consume({ projectId, nonce }).valid, false);
});

test('GitHub OAuth state rejects malformed or overlong lifetimes', () => {
  const states = createGitHubOAuthStateStore({ storage: storageAdapter(), now: () => 1000 });
  assert.throws(() => states.create({ projectId: '../project', nonce, expiresAt: 5000 }), /GITHUB_OAUTH_STATE_INPUT_INVALID/);
  assert.throws(() => states.create({ projectId, nonce, expiresAt: 700_001 }), /GITHUB_OAUTH_STATE_INPUT_INVALID/);
});
