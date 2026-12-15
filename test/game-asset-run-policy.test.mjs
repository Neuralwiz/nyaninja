import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameAssetRunPolicy, resolveGameAssetRunPolicy, reconcileGameAssetOperationFailure } from '../src/core/game-asset-run-policy.mjs';

test('asset run policy uses bounded defaults for the shared generate/edit operation budget', () => {
  assert.deepEqual(createGameAssetRunPolicy(), {
    maxOperationsPerRun: 12,
    maxFailedOperationsPerRun: 6,
    generationReservationUsd: 0.08,
    editReservationUsd: 0.09
  });
});

test('operator configuration may tighten but never raise the hard operation ceilings', () => {
  assert.deepEqual(createGameAssetRunPolicy({
    maxOperationsPerRun: '4',
    maxFailedOperationsPerRun: 2,
    generationReservationUsd: '0.12',
    editReservationUsd: 0.15
  }), {
    maxOperationsPerRun: 4,
    maxFailedOperationsPerRun: 2,
    generationReservationUsd: 0.12,
    editReservationUsd: 0.15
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
    maxFailedOperationsPerRun: 6,
    generationReservationUsd: 0.08,
    editReservationUsd: 0.09
  });
  assert.equal(resolveGameAssetRunPolicy({ maxOperationsPerRun: '8' }).status, 'ready');
});

test('preflight and reservation failures release the operation slot without charging a provider failure', () => {
  assert.deepEqual(reconcileGameAssetOperationFailure({
    operationCalls: 1, failedOperationCalls: 2,
    providerRequestStarted: false, providerReturnedAsset: false
  }), { operationCalls: 0, failedOperationCalls: 2 });
});

test('a failed provider attempt releases its slot and increments only the failure counter', () => {
  assert.deepEqual(reconcileGameAssetOperationFailure({
    operationCalls: 3, failedOperationCalls: 1,
    providerRequestStarted: true, providerReturnedAsset: false
  }), { operationCalls: 2, failedOperationCalls: 2 });
});

test('a returned asset consumes its operation slot even if later persistence fails', () => {
  assert.deepEqual(reconcileGameAssetOperationFailure({
    operationCalls: 3, failedOperationCalls: 1,
    providerRequestStarted: true, providerReturnedAsset: true
  }), { operationCalls: 3, failedOperationCalls: 1 });
});

test('ambiguous provider delivery retains the operation slot and counts the failed attempt', () => {
  assert.deepEqual(reconcileGameAssetOperationFailure({
    operationCalls: 4, failedOperationCalls: 1,
    providerRequestStarted: true, providerReturnedAsset: false, providerOutcomeUnknown: true
  }), { operationCalls: 4, failedOperationCalls: 2 });
});

test('operator can raise provider cost reservations but cannot lower defaults or exceed the hard ceiling', () => {
  assert.deepEqual(createGameAssetRunPolicy({
    generationReservationUsd: '0.125',
    editReservationUsd: 0.2
  }), {
    maxOperationsPerRun: 12,
    maxFailedOperationsPerRun: 6,
    generationReservationUsd: 0.125,
    editReservationUsd: 0.2
  });
  for (const value of ['0.079', 0.079, '2.0001', 'auto', Number.NaN]) {
    assert.throws(() => createGameAssetRunPolicy({ generationReservationUsd: value }), /GAME_ASSET_RUN_POLICY_INVALID/);
  }
  assert.equal(resolveGameAssetRunPolicy({ editReservationUsd: '2.5' }).status, 'invalid');
});

test('invalid optional reservation config disables paid assets without weakening the spend ceiling', () => {
  assert.deepEqual(resolveGameAssetRunPolicy({ generationReservationUsd: 'not-a-price' }), {
    status: 'invalid',
    reason: 'GAME_ASSET_RUN_POLICY_INVALID',
    maxOperationsPerRun: 12,
    maxFailedOperationsPerRun: 6,
    generationReservationUsd: 0.08,
    editReservationUsd: 0.09
  });
});
