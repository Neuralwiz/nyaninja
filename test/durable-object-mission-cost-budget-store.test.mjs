import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionCostBudgetStore } from '../src/core/durable-object-mission-cost-budget-store.mjs';

function storage() {
  const rows = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); }
    }
  };
}
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;

test('mission model spend reservations are atomic, isolated and idempotent', () => {
  const db = storage();
  const first = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 300_000, reservationMicroUsd: 150_000 });
  const second = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 300_000, reservationMicroUsd: 150_000 });
  assert.equal(first.reserve({ missionId: 'mission-a', reservationId: id(1) }).reserved, true);
  assert.equal(second.reserve({ missionId: 'mission-a', reservationId: id(1) }).duplicate, true);
  assert.equal(second.reserve({ missionId: 'mission-a', reservationId: id(2) }).reserved, true);
  assert.equal(first.reserve({ missionId: 'mission-a', reservationId: id(3) }).reason, 'MISSION_COST_CEILING_EXCEEDED');
  assert.equal(first.get({ missionId: 'mission-b' }).reservedMicroUsd, 0);
});

test('settlement reconciles actual provider spend and cannot be applied twice', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 500_000, reservationMicroUsd: 150_000 });
  store.reserve({ missionId: 'mission-a', reservationId: id(4) });
  const settled = store.settle({ missionId: 'mission-a', reservationId: id(4), actualMicroUsd: 42_000, costSource: 'provider' });
  assert.equal(settled.settled, true);
  assert.equal(settled.budget.spentMicroUsd, 42_000);
  assert.equal(settled.budget.reservedMicroUsd, 0);
  assert.equal(store.settle({ missionId: 'mission-a', reservationId: id(4), actualMicroUsd: 42_000 }).duplicate, true);
  assert.equal(store.get({ missionId: 'mission-a' }).spentMicroUsd, 42_000);
});

test('unknown crashed calls expire as conservative spend and cannot later be refunded', () => {
  let now = 1_000;
  const store = createDurableObjectMissionCostBudgetStore({
    storage: storage(), budgetMicroUsd: 300_000, reservationMicroUsd: 150_000,
    reservationTtlMs: 30_000, now: () => now
  });
  store.reserve({ missionId: 'mission-a', reservationId: id(5) });
  now += 30_001;
  const budget = store.get({ missionId: 'mission-a' });
  assert.equal(budget.spentMicroUsd, 150_000);
  assert.equal(budget.reservedMicroUsd, 0);
  assert.equal(store.settle({ missionId: 'mission-a', reservationId: id(5), actualMicroUsd: 0 }).duplicate, true);
});

test('late settlement after reservation expiry is rejected and concurrent missions cannot cross-spend', () => {
  let now = 10_000;
  const db = storage();
  const store = createDurableObjectMissionCostBudgetStore({
    storage: db, budgetMicroUsd: 150_000, reservationMicroUsd: 150_000,
    reservationTtlMs: 30_000, now: () => now
  });
  store.reserve({ missionId: 'mission-a', reservationId: id(6) });
  now += 30_001;
  const result = store.settle({ missionId: 'mission-a', reservationId: id(6), actualMicroUsd: 1 });
  assert.equal(result.settled, false);
  assert.equal(result.reason, 'MISSION_COST_RESERVATION_EXPIRED');
  assert.equal(result.budget.spentMicroUsd, 150_000);
  assert.equal(store.reserve({ missionId: 'mission-a', reservationId: id(7) }).reserved, false);
});


test('per-bot model reservations share the Mission ceiling and enforce each immutable bot budget', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 900_000, reservationMicroUsd: 100_000 });
  const bot = { workerId: 'researcher', workerVersion: '1.0.0', workerBudgetMicroUsd: 250_000 };
  assert.equal(store.reserve({ missionId: 'mission-a', reservationId: id(10), amountMicroUsd: 150_000, ...bot }).reserved, true);
  assert.equal(store.reserve({ missionId: 'mission-a', reservationId: id(11), amountMicroUsd: 150_000, ...bot }).reason, 'MISSION_COST_BOT_CEILING_EXCEEDED');
  assert.equal(store.reserve({ missionId: 'mission-a', reservationId: id(12), amountMicroUsd: 150_000,
    workerId: 'architect', workerVersion: '1.0.0', workerBudgetMicroUsd: 250_000 }).reserved, true);
  const settled = store.settle({ missionId: 'mission-a', reservationId: id(10), actualMicroUsd: 120_000, ...bot });
  assert.equal(settled.settled, true);
  const budget = store.get({ missionId: 'mission-a', ...bot });
  assert.equal(budget.selectedBotBudget.spentMicroUsd, 120_000);
  assert.equal(budget.selectedBotBudget.remainingMicroUsd, 130_000);
  assert.equal(budget.botBudgets['architect@1.0.0'].reservedMicroUsd, 150_000);
  assert.throws(() => store.settle({ missionId: 'mission-a', reservationId: id(12), actualMicroUsd: 10_000, ...bot }), /MISSION_COST_RESERVATION_WORKER_MISMATCH/);
});

test('expired bot reservations conservatively consume that bot budget after a crash', () => {
  let now = 1_000;
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 500_000, reservationMicroUsd: 100_000, reservationTtlMs: 30_000, now: () => now });
  const bot = { workerId: 'engineer', workerVersion: '2.0.0', workerBudgetMicroUsd: 180_000 };
  store.reserve({ missionId: 'mission-a', reservationId: id(13), amountMicroUsd: 150_000, ...bot });
  now += 30_001;
  const budget = store.get({ missionId: 'mission-a', ...bot });
  assert.equal(budget.selectedBotBudget.spentMicroUsd, 150_000);
  assert.equal(budget.selectedBotBudget.remainingMicroUsd, 30_000);
  assert.equal(budget.selectedBotBudget.exceeded, false);
});
