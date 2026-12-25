import test from 'node:test';
import assert from 'node:assert/strict';
import {
  armRunnerReconciliationAlarm,
  RUNNER_RECONCILIATION_DELAY_MS
} from '../src/runner/runner-lifecycle-alarm.mjs';

function storage(initialAlarm = null) {
  let alarm = initialAlarm;
  const writes = [];
  return {
    writes,
    async getAlarm() { return alarm; },
    async setAlarm(value) { alarm = value; writes.push(value); },
    current() { return alarm; }
  };
}

test('first Runner mutation arms one durable reconciliation wakeup', async () => {
  const state = storage();
  const result = await armRunnerReconciliationAlarm(state, { now: () => 10_000 });
  assert.deepEqual(result, { status: 'armed', alarmAt: 10_000 + RUNNER_RECONCILIATION_DELAY_MS });
  assert.deepEqual(state.writes, [15_000]);
});

test('frequent heartbeats do not postpone an already armed reconciliation', async () => {
  const state = storage(15_000);
  const result = await armRunnerReconciliationAlarm(state, { now: () => 12_000 });
  assert.deepEqual(result, { status: 'already_armed', alarmAt: 15_000 });
  assert.deepEqual(state.writes, []);
});

test('a new outbox write pulls a distant lease alarm forward', async () => {
  const state = storage(120_000);
  const result = await armRunnerReconciliationAlarm(state, { now: () => 10_000 });
  assert.deepEqual(result, { status: 'rescheduled_earlier', alarmAt: 15_000 });
  assert.deepEqual(state.writes, [15_000]);
});

test('an overdue alarm timestamp is re-armed instead of treated as a live wakeup', async () => {
  const state = storage(9_000);
  const result = await armRunnerReconciliationAlarm(state, { now: () => 10_000 });
  assert.deepEqual(result, { status: 'armed', alarmAt: 10_000 + RUNNER_RECONCILIATION_DELAY_MS });
  assert.deepEqual(state.writes, [15_000]);
  assert.equal(state.current(), 15_000);
});

test('an alarm scheduled for the current instant is re-armed', async () => {
  const state = storage(10_000);
  const result = await armRunnerReconciliationAlarm(state, { now: () => 10_000 });
  assert.deepEqual(result, { status: 'armed', alarmAt: 15_000 });
  assert.deepEqual(state.writes, [15_000]);
});

test('storage adapters without getAlarm still receive a durable wakeup', async () => {
  const writes = [];
  const state = { async setAlarm(value) { writes.push(value); } };
  const result = await armRunnerReconciliationAlarm(state, { now: () => 20_000 });
  assert.deepEqual(result, { status: 'armed', alarmAt: 25_000 });
  assert.deepEqual(writes, [25_000]);
});

test('invalid alarm storage and scheduling options fail closed', async () => {
  await assert.rejects(() => armRunnerReconciliationAlarm({}, { now: () => 1_000 }));
  await assert.rejects(() => armRunnerReconciliationAlarm(storage(), { now: () => 1_000, delayMs: 100 }));
  await assert.rejects(() => armRunnerReconciliationAlarm(storage(), { now: () => Number.NaN }));
});
