import test from 'node:test';
import assert from 'node:assert/strict';
import { createCostReservation } from '../src/core/cost-reservation.mjs';

test('cost reservations reconcile the exact outstanding reservation and persist as journal receipts', async () => {
  const journal = [], emitted = [];
  const budget = createCostReservation({
    missionId: 'mission-1', ceilingMicroUsd: 300_000,
    journal: { async append(event) { journal.push(event); } },
    onEvent: event => emitted.push(event.kind)
  });
  const first = await budget.reserveOrAbort(100_000);
  const second = await budget.reserveOrAbort(150_000);
  await budget.reconcile(40_000, first.reservationId);
  assert.deepEqual(budget.state, { reserved: 190_000, spent: 40_000, remaining: 110_000, pendingReservations: 1 });
  await budget.reconcile(160_000, second.reservationId);
  assert.deepEqual(budget.state, { reserved: 200_000, spent: 200_000, remaining: 100_000, pendingReservations: 0 });
  assert.equal(journal.length, 4);
  assert.ok(journal.every(event => event.kind === 'cost' && event.name && event.output?.sha256));
  assert.deepEqual(emitted, ['reserved', 'reserved', 'reconciled', 'reconciled']);
});

test('cost ceiling rejects before a provider call and keeps an unknown reservation charged', async () => {
  const budget = createCostReservation({ missionId: 'mission-2', ceilingMicroUsd: 500_000 });
  await budget.reserveOrAbort();
  await assert.rejects(budget.reserveOrAbort(), error => error.code === 'COST_CEILING_EXCEEDED');
  assert.equal(budget.state.reserved, 500_000);
  assert.equal(budget.abortReceipt().status, 'aborted');
});

test('cost reservation fails closed when durable journal persistence fails', async () => {
  const budget = createCostReservation({
    missionId: 'mission-3',
    journal: { async append() { throw new Error('storage unavailable'); } }
  });
  await assert.rejects(budget.reserveOrAbort(), /storage unavailable/);
  assert.equal(budget.state.reserved, 150_000);
  assert.equal(budget.state.pendingReservations, 1);
});


test('cost reservations restore spent and pending amounts from the same run journal after a Worker restart', async () => {
  const entries = [];
  const journal = { async append(entry) { entries.push(entry); } };
  const firstAttempt = createCostReservation({ missionId: 'mission-resume', ceilingMicroUsd: 300_000, journal });
  await firstAttempt.reserveOrAbort(150_000);
  await firstAttempt.reconcile(40_000, firstAttempt.events[0].detail.reservationId);
  await firstAttempt.reserveOrAbort(100_000);
  const resumedAttempt = createCostReservation({ missionId: 'mission-resume', ceilingMicroUsd: 300_000, journal });
  await resumedAttempt.hydrate(entries);
  assert.deepEqual(resumedAttempt.state, { reserved: 140_000, spent: 40_000, remaining: 160_000, pendingReservations: 1 });
  await assert.rejects(resumedAttempt.reserveOrAbort(170_000), error => error.code === 'COST_CEILING_EXCEEDED');
});
