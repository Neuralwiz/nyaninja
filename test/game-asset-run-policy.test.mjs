import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameAssetRunPolicy, resolveGameAssetRunPolicy } from '../src/core/game-asset-run-policy.mjs';

test('asset run policy uses bounded defaults for the shared generate/edit operation budget', () => {
  assert.deepEqual(createGameAssetRunPolicy(), {
    maxOperationsPerRun: 12,
    maxFailedOperationsPerRun: 6
  });
});

test('operator configuration may tighten but never raise the hard operation ceilings', () => {
  assert.deepEqual(createGameAssetRunPolicy({
    maxOperationsPerRun: '4',
    maxFailedOperationsPerRun: 2
  }), {
    maxOperationsPerRun: 4,
    maxFailedOperationsPerRun: 2
  });
});

test('asset run policy rejects malformed, fractional, zero and above-ceiling values', () => {
  for (const value of ['1.5', '-1', '12x', ' 4', 0, 13, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => createGameAssetRunPolicy({ maxOperationsPerRun: value }),
      /GAME_ASSET_RUN_POLICY_INVALID/);
  }
  for (const value of ['NaN', '7', 7, 0]) {
    assert.throws(() => createGameAssetRunPolicy({ maxFailedOperationsPerRun: value }),
      /GAME_ASSET_RUN_POLICY_INVALID/);
  }
});

test('invalid optional configuration disables paid assets without taking down the chat policy', () => {
  assert.deepEqual(resolveGameAssetRunPolicy({ maxOperationsPerRun: 'unbounded' }), {
    status: 'invalid',
    reason: 'GAME_ASSET_RUN_POLICY_INVALID',
    maxOperationsPerRun: 12,
    maxFailedOperationsPerRun: 6
  });
  assert.equal(resolveGameAssetRunPolicy({ maxOperationsPerRun: '8' }).status, 'ready');
});
