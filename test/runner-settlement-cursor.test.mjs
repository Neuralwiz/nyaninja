import test from 'node:test';
import assert from 'node:assert/strict';
import { persistRunnerSettlementCursor } from '../src/runner/runner-settlement-cursor.mjs';

function makeStorage(initial = null) {
  let value = initial;
  const writes = [];
  return {
    writes,
    async get(key) { return value; },
    async put(key, next) { value = next; writes.push(['put', key, next]); },
    async delete(key) { value = null; writes.push(['delete', key]); },
    current() { return value; }
  };
}

test('pending Mission settlement holds the page cursor for retry', async () => {
  const storage = makeStorage('job-before-page');
  const result = await persistRunnerSettlementCursor(storage, {
    cursorKey: 'settlement-cursor',
    afterJobId: 'job-before-page',
    nextCursor: 'job-at-end-of-page',
    pending: 1
  });
  assert.deepEqual(result, { status: 'held_for_retry', cursor: 'job-before-page' });
  assert.equal(storage.current(), 'job-before-page');
  assert.deepEqual(storage.writes, []);
});

test('fully reconciled page advances its durable cursor', async () => {
  const storage = makeStorage('job-before-page');
  const result = await persistRunnerSettlementCursor(storage, {
    cursorKey: 'settlement-cursor',
    afterJobId: 'job-before-page',
    nextCursor: 'job-at-end-of-page',
    pending: 0
  });
  assert.deepEqual(result, { status: 'advanced', cursor: 'job-at-end-of-page' });
  assert.equal(storage.current(), 'job-at-end-of-page');
  assert.deepEqual(storage.writes, [['put', 'settlement-cursor', 'job-at-end-of-page']]);
});

test('fully reconciled final page clears its durable cursor', async () => {
  const storage = makeStorage('job-before-page');
  const result = await persistRunnerSettlementCursor(storage, {
    cursorKey: 'settlement-cursor',
    afterJobId: 'job-before-page',
    nextCursor: null,
    pending: 0
  });
  assert.deepEqual(result, { status: 'reset', cursor: null });
  assert.equal(storage.current(), null);
  assert.deepEqual(storage.writes, [['delete', 'settlement-cursor']]);
});

test('pending first page remains the first page without writing a synthetic cursor', async () => {
  const storage = makeStorage();
  const result = await persistRunnerSettlementCursor(storage, {
    cursorKey: 'settlement-cursor', afterJobId: null,
    nextCursor: 'first-page-last-job', pending: 2
  });
  assert.deepEqual(result, { status: 'held_for_retry', cursor: null });
  assert.equal(storage.current(), null);
  assert.deepEqual(storage.writes, []);
});

test('invalid cursor state fails closed', async () => {
  await assert.rejects(() => persistRunnerSettlementCursor({}, {
    cursorKey: 'settlement-cursor', pending: 0
  }), /RUNNER_SETTLEMENT_CURSOR_INPUT_INVALID/);
  await assert.rejects(() => persistRunnerSettlementCursor(makeStorage(), {
    cursorKey: 'settlement-cursor', pending: -1
  }), /RUNNER_SETTLEMENT_CURSOR_INPUT_INVALID/);
});
