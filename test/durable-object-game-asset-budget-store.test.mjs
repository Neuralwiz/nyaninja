import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectGameAssetBudgetStore } from '../src/core/durable-object-game-asset-budget-store.mjs';

function memoryStorage() {
  const values = new Map();
  return {
    kv: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, structuredClone(value))
    },
    transactionSync: callback => callback()
  };
}

test('reserves spend atomically and blocks concurrent overspend', () => {
  const store = createDurableObjectGameAssetBudgetStore({ storage: memoryStorage(), budgetUsd: 0.15 });
  const a = store.reserve({ reservationId: '00000000-0000-4000-8000-000000000001', amountUsd: 0.09 });
  const b = store.reserve({ reservationId: '00000000-0000-4000-8000-000000000002', amountUsd: 0.09 });
  assert.equal(a.reserved, true);
  assert.equal(b.reserved, false);
  assert.equal(b.reason, 'GAME_ASSET_BUDGET_EXHAUSTED');
  assert.equal(store.get().reservedUsd, 0.09);
});

test('duplicate in-flight asset reservations cannot authorize a second paid image call', () => {
  const store = createDurableObjectGameAssetBudgetStore({ storage: memoryStorage(), budgetUsd: 1 });
  const reservationId = '00000000-0000-4000-8000-000000000099';
  assert.equal(store.reserve({ reservationId, amountUsd: 0.09 }).reserved, true);
  const replayed = store.reserve({ reservationId, amountUsd: 0.09 });
  assert.equal(replayed.duplicate, true);
  assert.equal(replayed.reserved, false);
  assert.equal(replayed.reason, 'GAME_ASSET_BUDGET_RESERVATION_DUPLICATE');
  assert.equal(store.get().reservedUsd, 0.09);
});

test('settles actual provider usage once and releases reservation', () => {
  const store = createDurableObjectGameAssetBudgetStore({ storage: memoryStorage(), budgetUsd: 1 });
  const reservationId = '00000000-0000-4000-8000-000000000003';
  store.reserve({ reservationId, amountUsd: 0.09 });
  const settled = store.settle({ reservationId, actualCostUsd: 0.07, costSource: 'provider' });
  assert.equal(settled.settled, true);
  assert.equal(settled.budget.spentUsd, 0.07);
  assert.equal(settled.budget.reservedUsd, 0);
  assert.equal(store.settle({ reservationId, actualCostUsd: 0.07 }).duplicate, true);
});

test('uses conservative settlement for failed or unreported provider usage', () => {
  const store = createDurableObjectGameAssetBudgetStore({ storage: memoryStorage(), budgetUsd: 1 });
  const reservationId = '00000000-0000-4000-8000-000000000004';
  store.reserve({ reservationId, amountUsd: 0.09 });
  const settled = store.settle({
    reservationId, actualCostUsd: 0.09, costSource: 'conservative_estimate', outcome: 'failed'
  });
  assert.equal(settled.budget.spentUsd, 0.09);
  assert.equal(settled.budget.reservedUsd, 0);
});

test('rejects invalid reservation and settlement values', () => {
  const store = createDurableObjectGameAssetBudgetStore({ storage: memoryStorage() });
  assert.throws(() => store.reserve({ reservationId: 'bad', amountUsd: 1 }), /RESERVATION_INVALID/);
  assert.throws(() => store.settle({ reservationId: 'bad', actualCostUsd: -1 }), /SETTLEMENT_INVALID/);
});

test('zero-dollar budget disables all paid asset calls', () => {
  const store = createDurableObjectGameAssetBudgetStore({ storage: memoryStorage(), budgetUsd: 0 });
  const result = store.reserve({ reservationId: '00000000-0000-4000-8000-000000000005', amountUsd: 0.08 });
  assert.equal(result.reserved, false);
  assert.equal(result.reason, 'GAME_ASSET_BUDGET_EXHAUSTED');
  assert.equal(store.get().remainingUsd, 0);
});


test('reconciles an interrupted reservation conservatively after its lease expires', () => {
  let timestamp = 1_000;
  const storage = memoryStorage();
  const store = createDurableObjectGameAssetBudgetStore({
    storage, budgetUsd: 1, now: () => timestamp, reservationTtlMs: 90_000
  });
  const reservationId = '00000000-0000-4000-8000-000000000006';
  store.reserve({ reservationId, amountUsd: 0.09 });
  assert.equal(store.get().reservedUsd, 0.09);

  // Simulate a Worker restart after the provider may have completed but before settlement.
  timestamp += 90_001;
  const recovered = store.get();
  assert.equal(recovered.reservedUsd, 0);
  assert.equal(recovered.spentUsd, 0.09);
  assert.equal(storage.kv.get('nyaninja:game-asset-budget:v1').reservations[reservationId].outcome, 'unknown');
  assert.equal(storage.kv.get('nyaninja:game-asset-budget:v1').reservations[reservationId].settlementReason,
    'RESERVATION_EXPIRED_OUTCOME_UNKNOWN');

  // A late settlement must not charge the same reservation a second time.
  const late = store.settle({ reservationId, actualCostUsd: 0.09, costSource: 'provider' });
  assert.equal(late.duplicate, true);
  assert.equal(store.get().spentUsd, 0.09);
});

test('reconciles legacy reservations that only contain an ISO creation timestamp', () => {
  let timestamp = Date.parse('2026-12-01T00:00:00.000Z');
  const storage = memoryStorage();
  const reservationId = '00000000-0000-4000-8000-000000000007';
  storage.kv.put('nyaninja:game-asset-budget:v1', {
    schema: 'nyaninja/game-asset-budget/v1', budgetUsd: 1, spentUsd: 0,
    reservedUsd: 0.08,
    reservations: {
      [reservationId]: { amountUsd: 0.08, status: 'reserved', createdAt: new Date(timestamp - 100_000).toISOString() }
    }
  });
  const store = createDurableObjectGameAssetBudgetStore({
    storage, budgetUsd: 1, now: () => timestamp, reservationTtlMs: 90_000
  });
  assert.equal(store.get().spentUsd, 0.08);
  assert.equal(store.get().reservedUsd, 0);
});
