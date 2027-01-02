import test from 'node:test';
import assert from 'node:assert/strict';
import { createContainerSnapshotScheduler } from '../src/runner/container-snapshot-scheduler.mjs';

test('consecutive mutations reuse a fresh snapshot and flush after debounce', async () => {
  let snapshots = 0;
  const persisted = [];
  const timers = [];
  const scheduler = createContainerSnapshotScheduler({
    takeSnapshot: async () => ({ id: 'snap-' + (++snapshots), size: 12 }),
    persistSnapshot: async snapshot => { persisted.push(snapshot.id); },
    debounceMs: 20,
    maxDirtyMs: 10_000,
    schedule: (fn, ms) => {
      const id = { fn, ms };
      timers.push(id);
      return id;
    },
    cancel: id => {
      const index = timers.indexOf(id);
      if (index >= 0) timers.splice(index, 1);
    }
  });

  const first = await scheduler.afterMutation();
  assert.equal(first.workspacePersistence, 'durable');
  assert.equal(snapshots, 1);

  const second = await scheduler.afterMutation();
  assert.equal(second.workspacePersistence, 'deferred');
  assert.equal(snapshots, 1);
  assert.equal(scheduler.isDirty(), true);
  assert.equal(timers.length, 1);

  const flushed = await scheduler.flushIfDirty();
  assert.equal(flushed.workspacePersistence, 'durable');
  assert.equal(snapshots, 2);
  assert.equal(scheduler.isDirty(), false);
  assert.deepEqual(persisted, ['snap-1', 'snap-2']);
});

test('a failed snapshot stays dirty and the next mutation retries immediately', async () => {
  let attempts = 0;
  const scheduler = createContainerSnapshotScheduler({
    takeSnapshot: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('SNAPSHOT_DOWN');
      return { id: 'snap-ok', size: 4 };
    },
    persistSnapshot: async () => {},
    debounceMs: 20,
    maxDirtyMs: 10_000
  });
  const failed = await scheduler.afterMutation();
  assert.equal(failed.workspacePersistence, 'snapshot_failed');
  const retried = await scheduler.afterMutation();
  assert.equal(retried.workspacePersistence, 'durable');
  assert.equal(attempts, 2);
});

test('a mutation during an in-flight snapshot stays dirty and is snapshotted afterwards', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let snapshots = 0;
  const persisted = [];
  const scheduler = createContainerSnapshotScheduler({
    takeSnapshot: async () => {
      snapshots += 1;
      const id = 'snap-' + snapshots;
      if (snapshots === 1) await gate;
      return { id, size: 1 };
    },
    persistSnapshot: async snapshot => { persisted.push(snapshot.id); },
    debounceMs: 50,
    maxDirtyMs: 10_000
  });

  const first = scheduler.afterMutation();
  await new Promise(resolve => setTimeout(resolve, 20));
  scheduler.markDirty();
  release();
  const firstResult = await first;
  assert.equal(firstResult.workspacePersistence, 'durable');
  assert.equal(scheduler.isDirty(), true);
  const flushed = await scheduler.flushIfDirty();
  assert.equal(flushed.workspacePersistence, 'durable');
  assert.equal(scheduler.isDirty(), false);
  assert.equal(snapshots, 2);
  assert.deepEqual(persisted, ['snap-1', 'snap-2']);
});

test('max dirty age forces a snapshot even inside the debounce window', async () => {
  let now = 1_000;
  let snapshots = 0;
  const scheduler = createContainerSnapshotScheduler({
    takeSnapshot: async () => ({ id: 'snap-' + (++snapshots), size: 1 }),
    persistSnapshot: async () => {},
    now: () => now,
    debounceMs: 5_000,
    maxDirtyMs: 50,
    schedule: () => 1,
    cancel: () => {}
  });
  assert.equal((await scheduler.afterMutation()).workspacePersistence, 'durable');
  now += 10;
  assert.equal((await scheduler.afterMutation()).workspacePersistence, 'deferred');
  now += 50;
  assert.equal((await scheduler.afterMutation()).workspacePersistence, 'durable');
  assert.equal(snapshots, 2);
});

test('superseded waitUntil promises settle and an invalid snapshot never overwrites a good one', async () => {
  const waits = [], persisted = [];
  let id = 'good';
  const scheduler = createContainerSnapshotScheduler({
    takeSnapshot: async () => ({ id }),
    persistSnapshot: async snapshot => persisted.push(snapshot.id),
    waitUntil: promise => waits.push(promise),
    schedule: fn => fn, cancel: () => {}
  });
  await scheduler.afterMutation();
  await scheduler.afterMutation();
  await scheduler.afterMutation();
  assert.equal((await waits[0]).status, 'superseded');
  id = '';
  assert.equal((await scheduler.flushIfDirty()).status, 'snapshot_failed');
  assert.equal((await waits[1]).status, 'superseded');
  assert.deepEqual(persisted, ['good']);
  id = 'retry';
  assert.equal((await scheduler.afterMutation()).status, 'durable');
  assert.deepEqual(persisted, ['good', 'retry']);
});
